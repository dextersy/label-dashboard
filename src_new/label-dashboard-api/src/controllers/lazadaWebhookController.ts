/**
 * lazadaWebhookController.ts
 *
 * Receives Lazada push messages. Unlike WooCommerce/Loyverse there is no API to register
 * a webhook: the seller pastes the callback URL into the Lazada app console and enables
 * "Trade order" messages there. lazada_webhook_last_received_at shows it is working.
 */

import { Request, Response } from 'express';
import { Transaction } from 'sequelize';
import {
  sequelize,
  Brand,
  InventoryTransaction,
  Location,
  Product,
  ProductInventory,
  ProductVariant,
} from '../models/index';
import { isLazadaConnected, lazadaRequest, verifyLazadaPushSignature } from '../utils/lazadaClient';
import { resolveLazadaLocationId } from '../utils/lazadaSync';
import { pushInventoryToChannels } from '../utils/inventorySync';
import { sendOutOfStockNotification, sendWebhookErrorNotification } from '../utils/emailService';
import { resolveVariantLabel } from '../utils/merchUtils';

interface AuthRequest extends Request {
  user: { id: number; brand_id: number; is_admin: boolean };
}

const MESSAGE_TYPE_TRADE_ORDER = 0;
const LAST_RECEIVED_WRITE_INTERVAL_MS = 5 * 60 * 1000;

/** Order item statuses that mean the unit is sold (paid or COD-confirmed). */
const SOLD_STATUSES = new Set([
  'pending', 'topack', 'packed', 'repacked', 'toship', 'ready_to_ship', 'ready_to_ship_pending',
  'shipped', 'delivered', 'confirmed',
]);
const CANCELLED_STATUSES = new Set(['canceled', 'cancelled']);

/** GET /api/lazada-sync/webhooks/status */
export const getLazadaWebhookStatus = async (req: AuthRequest, res: Response) => {
  try {
    const brand = await Brand.findByPk(req.user.brand_id);
    if (!brand) return res.status(404).json({ error: 'Brand not found' });
    const serverUrl = process.env.SERVER_URL;
    return res.json({
      callback_url: serverUrl ? `${serverUrl}/api/public/webhook/lazada/${brand.id}` : null,
      last_received_at: brand.lazada_webhook_last_received_at ?? null,
    });
  } catch (err) {
    console.error('[lazadaWebhook] status error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

interface StockChange { productId: number; productName: string; locationId: number; variantId: number | null; newQty: number }

async function findOrderedProduct(
  brandId: number,
  orderItem: any,
  transaction: Transaction,
): Promise<{ product: any; variantId: number | null } | null> {
  const skuId = orderItem.sku_id ? String(orderItem.sku_id) : null;
  const itemId = orderItem.product_id ? String(orderItem.product_id) : null;

  if (skuId) {
    const variant: any = await ProductVariant.findOne({
      where: { lazada_sku_id: skuId },
      include: [{ model: Product, as: 'product', where: { brand_id: brandId }, required: true }],
      transaction,
    });
    if (variant?.product?.has_variants) return { product: variant.product, variantId: variant.id };

    const product = await Product.findOne({
      where: { lazada_sku_id: skuId, brand_id: brandId, has_variants: false }, transaction,
    });
    if (product) return { product, variantId: null };
  }
  if (itemId) {
    // Never fall back for variant products: stock lives on the variants, not the product.
    const product = await Product.findOne({
      where: { lazada_id: itemId, brand_id: brandId, has_variants: false }, transaction,
    });
    if (product) return { product, variantId: null };
  }
  return null;
}

async function changeStock(
  target: { product_id: number; location_id: number; variant_id: number | null },
  delta: number,
  entry: { type: 'sale' | 'return'; notes: string; source_reference: string },
  transaction: Transaction,
): Promise<number> {
  const inventory: any = await ProductInventory.findOne({
    where: target as any, transaction, lock: transaction.LOCK.UPDATE,
  }) ?? await ProductInventory.create({ ...target, quantity: 0 } as any, { transaction });

  const newQty = Math.max(0, inventory.quantity + delta);
  await InventoryTransaction.create({
    ...target,
    ...entry,
    quantity_change: newQty - inventory.quantity,
    quantity_after: newQty,
    source: 'lazada_order',
  }, { transaction });
  await inventory.update({ quantity: newQty }, { transaction });
  return newQty;
}

/**
 * Bring stock in line with an order's current state on Lazada.
 *
 * Works from the order as it is now rather than the pushed status, so late, repeated or
 * out-of-order messages are harmless. Lazada returns one row per unit; each is recorded
 * once as sold and once as cancelled, keyed by its order_item_id.
 */
export async function reconcileLazadaOrder(brandId: number, orderId: string, orderItems: any[]): Promise<StockChange[]> {
  return sequelize.transaction(async (transaction) => {
    // Serialize messages for the same order: with no row to lock yet, two simultaneous
    // deliveries would otherwise both see "not recorded" and deduct twice.
    await sequelize.query('SELECT pg_advisory_xact_lock(hashtext(:key))', {
      replacements: { key: `lazada_order_${brandId}_${orderId}` },
      transaction,
    });

    const changes = new Map<string, StockChange>();
    const recordChange = (change: StockChange) =>
      changes.set(`${change.productId}:${change.locationId}:${change.variantId}`, change);

    for (const orderItem of orderItems) {
      const status = String(orderItem.status ?? '').toLowerCase();
      const isSold = SOLD_STATUSES.has(status);
      if (!isSold && !CANCELLED_STATUSES.has(status)) continue;

      const saleRef = `lazada_order_${orderId}_item_${orderItem.order_item_id}`;
      const cancelRef = `${saleRef}_cancelled`;
      const sale: any = await InventoryTransaction.findOne({ where: { source: 'lazada_order', source_reference: saleRef }, transaction });

      if (isSold) {
        if (sale) continue;
        const found = await findOrderedProduct(brandId, orderItem, transaction);
        if (!found || !found.product.track_inventory || !found.product.sync_to_lazada) {
          console.log(`[lazadaWebhook] order ${orderId}: sku_id=${orderItem.sku_id} is not a synced, tracked product, skipping`);
          continue;
        }
        const { product, variantId } = found;
        const locationId = await resolveLazadaLocationId(product);
        if (locationId == null) {
          console.warn(`[lazadaWebhook] order ${orderId}: product ${product.id} has no inventory location, skipping`);
          continue;
        }
        const newQty = await changeStock(
          { product_id: product.id, location_id: locationId, variant_id: variantId }, -1,
          { type: 'sale', notes: `Lazada order ${orderId}`, source_reference: saleRef }, transaction,
        );
        recordChange({ productId: product.id, productName: product.name, locationId, variantId, newQty });
      } else {
        if (!sale) continue;
        const reversed = await InventoryTransaction.findOne({ where: { source: 'lazada_order', source_reference: cancelRef }, transaction });
        if (reversed) continue;
        const product = await Product.findByPk(sale.product_id, { transaction });
        // A deleted (archived) product holds no stock. Restoring it would leave stock nobody can move.
        if (product?.status === 'archived') continue;
        const newQty = await changeStock(
          { product_id: sale.product_id, location_id: sale.location_id, variant_id: sale.variant_id ?? null },
          Math.abs(sale.quantity_change),
          { type: 'return', notes: `Lazada order ${orderId} cancelled`, source_reference: cancelRef }, transaction,
        );
        recordChange({
          productId: sale.product_id, productName: product?.name ?? '', locationId: sale.location_id,
          variantId: sale.variant_id ?? null, newQty,
        });
      }
    }
    return [...changes.values()];
  });
}

async function notifyOutOfStock(brandId: number, change: StockChange): Promise<void> {
  const [location, variantLabel] = await Promise.all([
    Location.findByPk(change.locationId, { attributes: ['name'] }),
    resolveVariantLabel(change.variantId),
  ]);
  await sendOutOfStockNotification({
    brandId,
    productId: change.productId,
    productName: change.productName,
    locationName: (location as any)?.name ?? `Location #${change.locationId}`,
    variantLabel,
  });
}

/**
 * POST /api/public/webhook/lazada/:brandId (public)
 *
 * The signature is checked in every environment. Processing failures return 500 so that
 * Lazada redelivers; reconciliation is idempotent, so redelivery is safe.
 */
export const handleLazadaWebhook = async (req: Request, res: Response) => {
  const brandId = parseInt(req.params.brandId as string, 10);
  try {
    const brand = Number.isNaN(brandId) ? null : await Brand.findByPk(brandId);
    const rawBody: string | undefined = (req as any).rawBody;
    if (
      !brand?.lazada_app_key || !brand.lazada_app_secret || !rawBody
      || !verifyLazadaPushSignature(brand.lazada_app_key, brand.lazada_app_secret, rawBody, req.headers.authorization)
    ) {
      return res.status(401).json({ error: 'Invalid signature' });
    }

    const lastReceived = brand.lazada_webhook_last_received_at;
    if (!lastReceived || Date.now() - new Date(lastReceived).getTime() > LAST_RECEIVED_WRITE_INTERVAL_MS) {
      await brand.update({ lazada_webhook_last_received_at: new Date() });
    }

    // One Lazada app can serve several sellers; only this brand's shop is relevant.
    const { message_type, seller_id, data } = req.body ?? {};
    const orderId = data?.trade_order_id != null ? String(data.trade_order_id) : '';
    if (
      Number(message_type) !== MESSAGE_TYPE_TRADE_ORDER || !/^\d+$/.test(orderId)
      || String(seller_id) !== brand.lazada_seller_id || !isLazadaConnected(brand)
    ) {
      return res.status(200).json({ message: 'Ignored' });
    }

    const body = await lazadaRequest(brandId, 'GET', '/order/items/get', { order_id: orderId });
    const changes = await reconcileLazadaOrder(brandId, orderId, body.data ?? []);

    for (const change of changes) {
      pushInventoryToChannels(change.productId, change.locationId, change.variantId, change.newQty, { skipLazada: true });
      if (change.newQty === 0) {
        notifyOutOfStock(brandId, change).catch((err) => console.warn('[lazadaWebhook] out-of-stock notice failed:', err?.message));
      }
    }
    return res.status(200).json({ message: 'Processed', items_processed: changes.length });
  } catch (error: any) {
    console.error('[lazadaWebhook] error:', error?.message);
    sendWebhookErrorNotification({ brandId, source: 'Lazada Webhook', error, payload: req.body }).catch(() => {});
    return res.status(500).json({ error: 'Processing failed' });
  }
};
