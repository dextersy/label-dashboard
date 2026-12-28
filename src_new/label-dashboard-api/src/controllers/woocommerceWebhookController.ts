/**
 * woocommerceWebhookController.ts
 *
 * Handles WooCommerce webhook registration and inbound order webhooks.
 *
 * Registration (admin):
 *   POST /api/woocommerce-sync/webhooks/register
 *   Creates (or replaces) a webhook on the brand's WooCommerce store that
 *   fires on order.updated events. Stores the generated secret for later
 *   signature verification.
 *
 * Receiver (public):
 *   POST /api/webhooks/woocommerce/:brandId
 *   Receives order events from WooCommerce. Verifies HMAC-SHA256 signature,
 *   then decrements dashboard inventory for each line item. After updating
 *   the dashboard, pushes the new counts to any other configured channels
 *   (currently none, but designed for future expansion like Loyverse).
 */

import { Request, Response } from 'express';
import crypto from 'crypto';
import https from 'https';
import http from 'http';
import { URL } from 'url';
import { Op } from 'sequelize';
import {
  sequelize,
  Brand,
  Product,
  ProductVariant,
  ProductInventory,
  InventoryTransaction,
  Location,
} from '../models/index';
import { pushInventoryToChannels } from '../utils/inventorySync';
import { sendOutOfStockNotification, sendWebhookErrorNotification } from '../utils/emailService';
import { resolveVariantLabel } from '../utils/merchUtils';

interface AuthRequest extends Request {
  user: { id: number; brand_id: number; is_admin: boolean };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function wcRequest(
  urlStr: string,
  key: string,
  secret: string,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  body?: object,
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    // Over plain HTTP, the Authorization header is often stripped by nginx/Apache
    // before reaching PHP. Use query-string auth instead, which always works.
    const isHttp = urlStr.startsWith('http://');
    let resolvedUrl = urlStr;
    const extraHeaders: Record<string, string> = {};
    if (isHttp) {
      const sep = urlStr.includes('?') ? '&' : '?';
      resolvedUrl = `${urlStr}${sep}consumer_key=${encodeURIComponent(key)}&consumer_secret=${encodeURIComponent(secret)}`;
    } else {
      extraHeaders['Authorization'] = `Basic ${Buffer.from(`${key}:${secret}`).toString('base64')}`;
    }

    const parsed = new URL(resolvedUrl);
    const bodyStr = body ? JSON.stringify(body) : undefined;
    const isHttps = parsed.protocol === 'https:';
    const transport = isHttps ? https : http;
    const isLocalDev = parsed.hostname === 'localhost'
      || /^127\./.test(parsed.hostname)
      || parsed.hostname.endsWith('.local');
    const options: any = {
      hostname: parsed.hostname,
      port: parsed.port || (isHttps ? 443 : 80),
      path: parsed.pathname + parsed.search,
      method,
      headers: {
        ...extraHeaders,
        Accept: 'application/json',
        'Content-Type': 'application/json',
        ...(bodyStr ? { 'Content-Length': Buffer.byteLength(bodyStr) } : {}),
      },
      timeout: 15000,
      ...(isHttps && isLocalDev ? { rejectUnauthorized: false } : {}),
    };

    const req = transport.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        let parsed: any = {};
        try { parsed = JSON.parse(data); } catch { parsed = {}; }
        resolve({ status: res.statusCode ?? 0, body: parsed });
      });
    });

    req.on('timeout', () => { req.destroy(); reject(new Error('WC request timed out')); });
    req.on('error', reject);
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

/** Find or create a ProductInventory row; return it locked for update. */
async function getOrCreateInventoryLocked(
  productId: number,
  locationId: number,
  variantId: number | null,
  t: any,
): Promise<InstanceType<typeof ProductInventory>> {
  let row = await (ProductInventory as any).findOne({
    where: { product_id: productId, location_id: locationId, variant_id: variantId ?? null },
    transaction: t,
    lock: t.LOCK.UPDATE,
  });
  if (!row) {
    row = await (ProductInventory as any).create(
      { product_id: productId, location_id: locationId, variant_id: variantId ?? null, quantity: 0 },
      { transaction: t },
    );
  }
  return row;
}

// ---------------------------------------------------------------------------
// Shared webhook registration logic
// ---------------------------------------------------------------------------

/**
 * Registers (or replaces) the WooCommerce order webhook for a brand.
 * Returns the new webhook ID and delivery URL on success, or throws on failure.
 */
export async function registerWebhookForBrand(brand: any): Promise<{ webhookId: number; deliveryUrl: string }> {
  const wcUrl: string = brand.woocommerce_url;
  const wcKey: string = brand.woocommerce_consumer_key;
  const wcSecret: string = brand.woocommerce_consumer_secret;

  const deliveryUrl = process.env.WOOCOMMERCE_WEBHOOK_DELIVERY_URL
    || (() => {
      const base = process.env.SERVER_URL;
      if (!base) throw new Error('SERVER_URL environment variable is not set');
      return `${base}/api/public/webhook/woocommerce/${brand.id}`;
    })();

  // Delete previous webhook if one exists
  if (brand.woocommerce_webhook_id) {
    await wcRequest(
      `${wcUrl}/wp-json/wc/v3/webhooks/${brand.woocommerce_webhook_id}?force=true`,
      wcKey, wcSecret, 'DELETE',
    ).catch(() => {
      console.warn(`[woocommerceWebhook] Could not delete old webhook ${brand.woocommerce_webhook_id} from WC`);
    });
  }

  const webhookSecret = crypto.randomBytes(32).toString('hex');
  const createResult = await wcRequest(
    `${wcUrl}/wp-json/wc/v3/webhooks`,
    wcKey, wcSecret, 'POST',
    {
      name: 'Dashboard Inventory Sync',
      topic: 'order.updated',
      delivery_url: deliveryUrl,
      secret: webhookSecret,
      status: 'active',
    },
  );

  if (createResult.status < 200 || createResult.status >= 300) {
    throw Object.assign(new Error('WooCommerce webhook creation failed'), { wcBody: createResult.body });
  }

  const wcWebhookId: number = createResult.body.id;
  await brand.update({
    woocommerce_webhook_secret: webhookSecret,
    woocommerce_webhook_id: wcWebhookId,
  });

  return { webhookId: wcWebhookId, deliveryUrl };
}

// ---------------------------------------------------------------------------
// POST /api/woocommerce-sync/webhooks/register
// ---------------------------------------------------------------------------

/**
 * Registers a WooCommerce order webhook pointing at this API server.
 * Requires API_PUBLIC_URL env var so WooCommerce knows where to send events.
 *
 * If a webhook was previously registered (brand.woocommerce_webhook_id is set),
 * the old webhook is deleted from WooCommerce before creating a new one.
 */
export const registerWooCommerceWebhook = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;

    const brand = await Brand.findByPk(brandId);
    if (!brand) return res.status(404).json({ error: 'Brand not found' });

    if (!(brand as any).woocommerce_enabled || !(brand as any).woocommerce_url || !(brand as any).woocommerce_consumer_key || !(brand as any).woocommerce_consumer_secret) {
      return res.status(400).json({ error: 'WooCommerce is not configured for this brand' });
    }

    const { webhookId, deliveryUrl } = await registerWebhookForBrand(brand);
    res.json({ message: 'Webhook registered successfully', webhook_id: webhookId, delivery_url: deliveryUrl });
  } catch (error: any) {
    console.error('Register WooCommerce webhook error:', error);
    if (error.wcBody) return res.status(502).json({ error: 'WooCommerce webhook creation failed', details: error.wcBody });
    res.status(500).json({ error: 'Internal server error' });
  }
};

// ---------------------------------------------------------------------------
// DELETE /api/woocommerce-sync/webhooks (unregister)
// ---------------------------------------------------------------------------

export const unregisterWooCommerceWebhook = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;

    const brand = await Brand.findByPk(brandId);
    if (!brand) return res.status(404).json({ error: 'Brand not found' });

    const existingWebhookId = (brand as any).woocommerce_webhook_id;
    if (!existingWebhookId) {
      return res.status(400).json({ error: 'No webhook is currently registered for this brand' });
    }

    const wcUrl: string | undefined = (brand as any).woocommerce_url;
    const wcKey: string | undefined = (brand as any).woocommerce_consumer_key;
    const wcSecret: string | undefined = (brand as any).woocommerce_consumer_secret;

    if (wcUrl && wcKey && wcSecret) {
      await wcRequest(
        `${wcUrl}/wp-json/wc/v3/webhooks/${existingWebhookId}?force=true`,
        wcKey,
        wcSecret,
        'DELETE',
      ).catch(() => {
        console.warn(`[woocommerceWebhook] Could not delete webhook ${existingWebhookId} from WC`);
      });
    }

    await (brand as any).update({
      woocommerce_webhook_secret: null,
      woocommerce_webhook_id: null,
    });

    res.json({ message: 'Webhook unregistered' });
  } catch (error) {
    console.error('Unregister WooCommerce webhook error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// ---------------------------------------------------------------------------
// GET /api/woocommerce-sync/webhooks/status
// ---------------------------------------------------------------------------

export const getWooCommerceWebhookStatus = async (req: AuthRequest, res: Response) => {
  try {
    const brand = await Brand.findByPk(req.user.brand_id);
    if (!brand) return res.status(404).json({ error: 'Brand not found' });

    const webhookId = (brand as any).woocommerce_webhook_id;
    res.json({
      registered: !!webhookId,
      webhook_id: webhookId ?? null,
    });
  } catch (error) {
    console.error('Get WooCommerce webhook status error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// ---------------------------------------------------------------------------
// POST /api/webhooks/woocommerce/:brandId  (public — no auth middleware)
// ---------------------------------------------------------------------------

/**
 * Receives order.updated events from WooCommerce.
 *
 * Security:
 *   - Verifies HMAC-SHA256 signature (X-WC-Webhook-Signature header).
 *   - Only processes orders whose status is 'processing' or 'completed'
 *     (i.e., payment confirmed).
 *   - Uses source_reference = `wc_order_{orderId}` to deduplicate: an order
 *     is only applied once even if WC sends multiple updates for it.
 *
 * Inventory logic:
 *   - For each order line item, finds the matching dashboard product by
 *     woocommerce_id (and variant by woocommerce_id if present).
 *   - If the product has sync_inventory=true and woocommerce_inventory_location_id
 *     is set, decrements that location's inventory by the ordered quantity.
 *   - After all DB changes, pushes new quantities to other channels
 *     (skipWooCommerce=true to avoid loops).
 */
export const handleWooCommerceOrderWebhook = async (req: Request, res: Response) => {
  try {
    const brandId = parseInt(req.params.brandId as string, 10);
    if (isNaN(brandId)) return res.status(400).json({ error: 'Invalid brandId' });

    const brand = await Brand.findByPk(brandId);
    if (!brand) return res.status(404).json({ error: 'Brand not found' });

    const webhookSecret: string | null | undefined = (brand as any).woocommerce_webhook_secret;
    if (!webhookSecret) {
      // Webhook not configured; return 200 to prevent WC from retrying
      return res.status(200).json({ message: 'Webhook not configured' });
    }

    // Verify HMAC-SHA256 signature.
    // In non-production environments (e.g. local dev via smee.io) signature
    // verification is skipped because smee re-serializes the JSON body in
    // transit, breaking the HMAC computed over the original raw bytes.
    if (process.env.NODE_ENV === 'production') {
      const rawBody: string | undefined = (req as any).rawBody;
      if (!rawBody) {
        return res.status(400).json({ error: 'Raw body not available' });
      }

      const receivedSig = req.headers['x-wc-webhook-signature'] as string | undefined;
      if (!receivedSig) {
        return res.status(401).json({ error: 'Missing webhook signature' });
      }

      const expectedSig = crypto
        .createHmac('sha256', webhookSecret)
        .update(rawBody, 'utf8')
        .digest('base64');

      if (!crypto.timingSafeEqual(Buffer.from(receivedSig), Buffer.from(expectedSig))) {
        return res.status(401).json({ error: 'Invalid webhook signature' });
      }
    }

    // Parse order
    const order = req.body;
    const topic = req.headers['x-wc-webhook-topic'] as string | undefined;

    console.log(`[woocommerceWebhook] brandId=${brandId} topic=${topic} orderId=${order?.id} status=${order?.status} lineItems=${order?.line_items?.length ?? 0}`);

    // Only process order.updated (and order.created as fallback)
    if (topic && !topic.startsWith('order.')) {
      return res.status(200).json({ message: 'Topic ignored' });
    }

    const orderId: number = order.id;
    if (!orderId) return res.status(400).json({ error: 'Missing order ID' });

    const isCancellation = order.status === 'cancelled';
    // WooCommerce reduces stock on 'on-hold' (pending payment) as well as 'processing'/'completed'
    const isProcessable = ['processing', 'completed', 'on-hold'].includes(order.status);

    if (!isProcessable && !isCancellation) {
      return res.status(200).json({ message: `Order status '${order.status}' ignored` });
    }

    // Collect post-change quantities to push to other channels after all DB work
    const channelPushQueue: Array<{ productId: number; locationId: number; variantId: number | null; newQty: number; brandId?: number; productName?: string; locationName?: string }> = [];

    if (isCancellation) {
      // Reverse the deduction from the original sale, if we processed it.
      // Both the idempotency check and the reversal writes happen inside the
      // same transaction so concurrent webhook deliveries cannot both pass the
      // check before either has written the cancellation row.
      const cancelRef = `wc_order_${orderId}_cancelled`;

      await sequelize.transaction(async (t) => {
        const alreadyReversed = await InventoryTransaction.findOne({
          where: { source_reference: cancelRef } as any,
          transaction: t,
          lock: t.LOCK.UPDATE,
        });
        if (alreadyReversed) return; // idempotent — another delivery already handled this

        const saleTransactions = await InventoryTransaction.findAll({
          where: { source_reference: `wc_order_${orderId}`, source: 'woocommerce_order' } as any,
          transaction: t,
        });
        if (saleTransactions.length === 0) return; // no sale to reverse

        // A deleted (archived) product holds no stock. Restoring it would leave stock nobody can move.
        // The lock makes a concurrent delete wait, so it also clears what is restored here.
        const soldProducts = await Product.findAll({
          where: { id: { [Op.in]: saleTransactions.map((tx: any) => tx.product_id) } },
          attributes: ['id', 'status'],
          transaction: t,
          lock: t.LOCK.SHARE,
        });
        const archivedIds = new Set(soldProducts.filter((p) => p.status === 'archived').map((p) => p.id));

        for (const saleTx of saleTransactions) {
          if (archivedIds.has((saleTx as any).product_id)) continue;
          const restoreQty = Math.abs((saleTx as any).quantity_change);
          if (restoreQty <= 0) continue;

          const inventory = await getOrCreateInventoryLocked(
            (saleTx as any).product_id, (saleTx as any).location_id, (saleTx as any).variant_id, t,
          );
          const newQty = (inventory as any).quantity + restoreQty;
          (inventory as any).quantity = newQty;
          await (inventory as any).save({ transaction: t });

          await InventoryTransaction.create({
            product_id: (saleTx as any).product_id,
            location_id: (saleTx as any).location_id,
            variant_id: (saleTx as any).variant_id,
            type: 'return',
            quantity_change: restoreQty,
            quantity_after: newQty,
            notes: `WooCommerce order #${orderId} cancelled`,
            source: 'woocommerce_order',
            source_reference: cancelRef,
          } as any, { transaction: t });

          channelPushQueue.push({
            productId: (saleTx as any).product_id,
            locationId: (saleTx as any).location_id,
            variantId: (saleTx as any).variant_id,
            newQty,
          });
        }
      });
    } else {
      // Normal sale — deduct stock.
      // The idempotency check happens inside the transaction so concurrent
      // deliveries of the same order cannot both pass the check before either
      // has written the sale row.
      const sourceRef = `wc_order_${orderId}`;

      const lineItems: any[] = order.line_items ?? [];
      if (lineItems.length === 0) {
        return res.status(200).json({ message: 'No line items' });
      }

      await sequelize.transaction(async (t) => {
        // Re-check idempotency inside the transaction with a lock so that a
        // concurrent delivery for the same order blocks here until the first
        // one commits, at which point it will find the existing row and bail.
        const existing = await InventoryTransaction.findOne({
          where: { source_reference: sourceRef } as any,
          transaction: t,
          lock: t.LOCK.UPDATE,
        });
        if (existing) return; // already processed — idempotent exit

        for (const item of lineItems) {
          const wcProductId: number = item.product_id;
          const wcVariationId: number | null = item.variation_id || null;
          const quantity: number = item.quantity ?? 0;
          if (quantity <= 0) continue;

          const product = await Product.findOne({
            where: { woocommerce_id: wcProductId, brand_id: brandId } as any,
            transaction: t,
          });
          if (!product) {
            console.log(`[woocommerceWebhook] order ${orderId}: no dashboard product matched wcProductId=${wcProductId}`);
            continue;
          }
          if (!(product as any).track_inventory) {
            console.log(`[woocommerceWebhook] order ${orderId}: product ${(product as any).id} track_inventory=false, skipping`);
            continue;
          }
          if (!(product as any).sync_to_woocommerce) {
            console.log(`[woocommerceWebhook] order ${orderId}: product ${(product as any).id} sync_to_woocommerce=false, skipping`);
            continue;
          }

          let locationId: number | null | undefined = (product as any).woocommerce_inventory_location_id;
          if (!locationId) {
            const defaultLocation = await Location.findOne({
              where: { brand_id: brandId, is_default: true },
              transaction: t,
            });
            if (!defaultLocation) {
              console.log(`[woocommerceWebhook] order ${orderId}: product ${(product as any).id} has no woocommerce_inventory_location_id and brand has no default location, skipping`);
              continue;
            }
            locationId = (defaultLocation as any).id;
            console.log(`[woocommerceWebhook] order ${orderId}: product ${(product as any).id} using default location ${locationId}`);
          }

          let variantId: number | null = null;
          if (wcVariationId) {
            const variant = await ProductVariant.findOne({
              where: { woocommerce_id: wcVariationId, product_id: (product as any).id } as any,
              transaction: t,
            });
            if (!variant) {
              console.log(`[woocommerceWebhook] order ${orderId}: no variant matched wcVariationId=${wcVariationId} for product ${(product as any).id}, skipping item`);
              continue;
            }
            variantId = (variant as any).id;
          }

          const inventory = await getOrCreateInventoryLocked((product as any).id, locationId, variantId, t);
          const currentQty: number = (inventory as any).quantity;
          const newQty = Math.max(0, currentQty - quantity);

          (inventory as any).quantity = newQty;
          await (inventory as any).save({ transaction: t });

          await InventoryTransaction.create({
            product_id: (product as any).id,
            location_id: locationId,
            variant_id: variantId,
            type: 'sale',
            quantity_change: -(currentQty - newQty),
            quantity_after: newQty,
            notes: `WooCommerce order #${orderId}`,
            source: 'woocommerce_order',
            source_reference: sourceRef,
          } as any, { transaction: t });

          channelPushQueue.push({ productId: (product as any).id, locationId, variantId, newQty, brandId, productName: (product as any).name });
        }
      });
    }

    // Push to other channels (skip WooCommerce to avoid loops)
    for (const item of channelPushQueue) {
      pushInventoryToChannels(item.productId, item.locationId, item.variantId, item.newQty, {
        skipWooCommerce: true,
      });
    }

    // Notify brand admins for any item that just hit zero stock
    for (const item of channelPushQueue) {
      if (item.newQty === 0 && item.brandId && item.productName) {
        Promise.all([
          item.locationName
            ? Promise.resolve(item.locationName)
            : Location.findByPk(item.locationId, { attributes: ['name'] }).then(l => (l as any)?.name ?? `Location #${item.locationId}`),
          resolveVariantLabel(item.variantId),
        ]).then(([locationName, variantLabel]) => {
          sendOutOfStockNotification({
            brandId: item.brandId!,
            productId: item.productId,
            productName: item.productName!,
            locationName,
            variantLabel,
          });
        });
      }
    }

    res.status(200).json({ message: 'Webhook processed', items_processed: channelPushQueue.length });
  } catch (error) {
    console.error('WooCommerce order webhook error:', error);
    const brandId = parseInt(req.params.brandId as string, 10);
    if (!isNaN(brandId)) {
      const topic = req.headers['x-wc-webhook-topic'] as string | undefined;
      sendWebhookErrorNotification({
        brandId,
        source: 'WooCommerce Webhook',
        error,
        topic,
        payload: req.body,
      }).catch(() => {});
    }
    // Return 200 to prevent WC from flooding retries on server errors
    res.status(200).json({ error: 'Internal server error (logged)' });
  }
};
