/**
 * shopeeWebhookController.ts
 *
 * Handles Shopee push webhook registration and inbound webhook events.
 *
 * Registration (admin):
 *   POST /api/shopee-sync/webhooks/register
 *   Calls set_shop_push_config to register a callback URL for ORDER and ITEM events.
 *
 * Receiver (public):
 *   POST /api/public/webhook/shopee/:brandId
 *   Receives push events from Shopee. Verifies HMAC-SHA256 Authorization header,
 *   then processes ORDER_STATUS (inventory deduction/restore) and ITEM (product status).
 */

import { Request, Response } from 'express';
import crypto from 'crypto';
import https from 'https';
import { URL } from 'url';
import {
  sequelize,
  Brand,
  Product,
  ProductInventory,
  InventoryTransaction,
  Location,
} from '../models/index';
import { pushInventoryToChannels } from '../utils/inventorySync';
import { sendOutOfStockNotification, sendWebhookErrorNotification } from '../utils/emailService';
import { resolveVariantLabel } from '../utils/merchUtils';
import { isProductLocked } from '../utils/productUtils';

interface AuthRequest extends Request {
  user: { id: number; brand_id: number; is_admin: boolean };
}

const SHOPEE_API_BASE = 'https://partner.shopeemobile.com';

// push_opt bitmask: ORDER=1, ITEM=4 → 5
const SHOPEE_PUSH_OPT = 5;

// ---------------------------------------------------------------------------
// HMAC signing helpers (self-contained, mirrors shopeeSyncController.ts)
// ---------------------------------------------------------------------------

function buildShopeeSign(
  partnerId: number,
  apiPath: string,
  timestamp: number,
  accessToken: string,
  shopId: number,
  partnerKey: string,
): string {
  const baseString = `${partnerId}${apiPath}${timestamp}${accessToken}${shopId}`;
  return crypto.createHmac('sha256', partnerKey).update(baseString).digest('hex');
}

function buildShopeeAuthSign(
  partnerId: number,
  apiPath: string,
  timestamp: number,
  partnerKey: string,
): string {
  const baseString = `${partnerId}${apiPath}${timestamp}`;
  return crypto.createHmac('sha256', partnerKey).update(baseString).digest('hex');
}

// ---------------------------------------------------------------------------
// Token refresh (self-contained)
// ---------------------------------------------------------------------------

async function refreshShopeeAccessToken(brand: InstanceType<typeof Brand>): Promise<boolean> {
  const partnerId = (brand as any).shopee_partner_id as number;
  const partnerKey = (brand as any).shopee_partner_key as string;
  const shopId = (brand as any).shopee_shop_id as number;
  const refreshToken = (brand as any).shopee_refresh_token as string;

  if (!partnerId || !partnerKey || !shopId || !refreshToken) return false;

  const apiPath = '/api/v2/auth/access_token/get';
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = buildShopeeAuthSign(partnerId, apiPath, timestamp, partnerKey);

  const qs = new URLSearchParams({
    partner_id: String(partnerId),
    timestamp: String(timestamp),
    sign,
  });

  const bodyObj = { shop_id: shopId, refresh_token: refreshToken, partner_id: partnerId };
  const bodyStr = JSON.stringify(bodyObj);

  const result = await new Promise<{ status: number; body: any }>((resolve, reject) => {
    const parsed = new URL(`${SHOPEE_API_BASE}${apiPath}?${qs.toString()}`);
    const req = https.request({
      hostname: parsed.hostname,
      port: 443,
      path: parsed.pathname + parsed.search,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(bodyStr),
      },
      timeout: 15000,
    }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        let parsed: any = {};
        try { parsed = JSON.parse(data); } catch { parsed = {}; }
        resolve({ status: res.statusCode ?? 0, body: parsed });
      });
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('Shopee token refresh timed out')); });
    req.on('error', reject);
    req.write(bodyStr);
    req.end();
  });

  if (result.status !== 200 || !result.body.access_token) {
    console.warn('[shopeeWebhook] token refresh failed:', result.body);
    return false;
  }

  await (brand as any).update({
    shopee_access_token: result.body.access_token,
    shopee_refresh_token: result.body.refresh_token || refreshToken,
    shopee_access_token_expires_at: result.body.expire_in
      ? Math.floor(Date.now() / 1000) + result.body.expire_in
      : null,
    shopee_refresh_token_expires_at: result.body.refresh_token_expire_in
      ? Math.floor(Date.now() / 1000) + result.body.refresh_token_expire_in
      : (brand as any).shopee_refresh_token_expires_at,
  });

  return true;
}

// ---------------------------------------------------------------------------
// Generic Shopee API request helper (self-contained)
// ---------------------------------------------------------------------------

async function shopeeRequest(
  brand: InstanceType<typeof Brand>,
  method: 'GET' | 'POST',
  apiPath: string,
  body?: object,
  extraQueryParams?: Record<string, string>,
): Promise<{ status: number; body: any }> {
  const partnerId = (brand as any).shopee_partner_id as number;
  const partnerKey = (brand as any).shopee_partner_key as string;
  const shopId = (brand as any).shopee_shop_id as number;
  let accessToken = ((brand as any).shopee_access_token as string) || '';

  if (!partnerId || !partnerKey || !shopId) {
    throw new Error('Shopee credentials not configured');
  }

  // Refresh token if expired or close to expiry (within 5 minutes)
  const expiresAt = (brand as any).shopee_access_token_expires_at as number | null;
  if (expiresAt && Math.floor(Date.now() / 1000) > expiresAt - 300) {
    const refreshed = await refreshShopeeAccessToken(brand);
    if (refreshed) {
      await brand.reload();
      accessToken = ((brand as any).shopee_access_token as string) || '';
    }
  }

  const timestamp = Math.floor(Date.now() / 1000);
  const sign = buildShopeeSign(partnerId, apiPath, timestamp, accessToken, shopId, partnerKey);

  const qs = new URLSearchParams({
    partner_id: String(partnerId),
    timestamp: String(timestamp),
    sign,
    access_token: accessToken,
    shop_id: String(shopId),
    ...(extraQueryParams || {}),
  });

  const bodyStr = body ? JSON.stringify(body) : undefined;
  const fullUrl = `${SHOPEE_API_BASE}${apiPath}?${qs.toString()}`;

  return new Promise((resolve, reject) => {
    const parsed = new URL(fullUrl);
    const req = https.request({
      hostname: parsed.hostname,
      port: 443,
      path: parsed.pathname + parsed.search,
      method,
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        ...(bodyStr ? { 'Content-Length': Buffer.byteLength(bodyStr) } : {}),
      },
      timeout: 20000,
    }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        let parsed: any = {};
        try { parsed = JSON.parse(data); } catch { parsed = {}; }
        resolve({ status: res.statusCode ?? 0, body: parsed });
      });
    });
    req.on('timeout', () => { req.destroy(); reject(new Error(`Shopee ${method} ${apiPath} timed out`)); });
    req.on('error', reject);
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

// ---------------------------------------------------------------------------
// Fetch order detail to get item_list
// ---------------------------------------------------------------------------

async function fetchShopeeOrderDetail(brand: InstanceType<typeof Brand>, orderSn: string): Promise<any[] | null> {
  try {
    const result = await shopeeRequest(
      brand,
      'GET',
      '/api/v2/order/get_order_detail',
      undefined,
      {
        order_sn_list: orderSn,
        response_optional_fields: 'item_list',
      },
    );

    if (result.status !== 200 || result.body.error) {
      console.warn(`[shopeeWebhook] get_order_detail failed for ${orderSn}:`, result.body);
      return null;
    }

    const orderList: any[] = result.body.response?.order_list ?? [];
    if (orderList.length === 0) return null;

    return orderList[0]?.item_list ?? null;
  } catch (err) {
    console.warn(`[shopeeWebhook] fetchShopeeOrderDetail error for ${orderSn}:`, err);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Inventory helper (same pattern as woocommerceWebhookController)
// ---------------------------------------------------------------------------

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
// POST /api/shopee-sync/webhooks/register
// ---------------------------------------------------------------------------

export const registerShopeeWebhook = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;

    const brand = await Brand.findByPk(brandId);
    if (!brand) return res.status(404).json({ error: 'Brand not found' });

    if (!(brand as any).shopee_enabled) {
      return res.status(400).json({ error: 'Shopee is not enabled for this brand.' });
    }
    if (!(brand as any).shopee_shop_id) {
      return res.status(400).json({ error: 'Shopee OAuth not completed. Please connect via OAuth first.' });
    }

    const serverUrl = process.env.SERVER_URL;
    if (!serverUrl) {
      return res.status(500).json({ error: 'SERVER_URL environment variable is not set' });
    }

    const callbackUrl = `${serverUrl}/api/public/webhook/shopee/${brandId}`;

    const result = await shopeeRequest(brand, 'POST', '/api/v2/push/set_shop_push_config', {
      callback_url: callbackUrl,
      push_opt: SHOPEE_PUSH_OPT,
    });

    if (result.status !== 200 || result.body.error) {
      console.error('[shopeeWebhook] set_shop_push_config failed:', result.body);
      return res.status(502).json({ error: 'Shopee webhook registration failed', details: result.body });
    }

    await (brand as any).update({ shopee_push_registered: true });

    return res.json({
      message: 'Shopee webhook registered successfully',
      callback_url: callbackUrl,
      push_opt: SHOPEE_PUSH_OPT,
    });
  } catch (err: any) {
    console.error('[shopeeWebhook] registerShopeeWebhook error:', err);
    return res.status(500).json({ error: err?.message || 'Internal server error' });
  }
};

// ---------------------------------------------------------------------------
// DELETE /api/shopee-sync/webhooks
// ---------------------------------------------------------------------------

export const unregisterShopeeWebhook = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;

    const brand = await Brand.findByPk(brandId);
    if (!brand) return res.status(404).json({ error: 'Brand not found' });

    if ((brand as any).shopee_shop_id) {
      try {
        await shopeeRequest(brand, 'POST', '/api/v2/push/set_shop_push_config', {
          callback_url: '',
          push_opt: 0,
        });
      } catch (shopeeErr) {
        console.warn('[shopeeWebhook] Could not clear push config on Shopee (non-fatal):', shopeeErr);
      }
    }

    await (brand as any).update({ shopee_push_registered: false });

    return res.json({ message: 'Shopee webhook unregistered' });
  } catch (err: any) {
    console.error('[shopeeWebhook] unregisterShopeeWebhook error:', err);
    return res.status(500).json({ error: err?.message || 'Internal server error' });
  }
};

// ---------------------------------------------------------------------------
// GET /api/shopee-sync/webhooks/status
// ---------------------------------------------------------------------------

export const getShopeeWebhookStatus = async (req: AuthRequest, res: Response) => {
  try {
    const brand = await Brand.findByPk(req.user.brand_id);
    if (!brand) return res.status(404).json({ error: 'Brand not found' });

    const b = brand as any;
    if (!b.shopee_enabled || !b.shopee_access_token || !b.shopee_shop_id) {
      return res.json({ registered: false });
    }

    // Live check against Shopee's push config endpoint so our flag stays in sync
    // even if the shop was disconnected/reconnected externally.
    let registered = false;
    try {
      const result = await shopeeRequest(brand, 'GET', '/api/v2/push/get_shop_push_config', {});
      const pushOpt: number = result?.body?.response?.push_opt ?? 0;
      registered = (pushOpt & SHOPEE_PUSH_OPT) === SHOPEE_PUSH_OPT;
    } catch {
      // Fall back to stored flag if Shopee API is unreachable
      registered = !!b.shopee_push_registered;
    }

    // Keep stored flag in sync
    if (registered !== !!b.shopee_push_registered) {
      await (brand as any).update({ shopee_push_registered: registered });
    }

    return res.json({ registered });
  } catch (err: any) {
    console.error('[shopeeWebhook] getShopeeWebhookStatus error:', err);
    return res.status(500).json({ error: err?.message || 'Internal server error' });
  }
};

// ---------------------------------------------------------------------------
// POST /api/public/webhook/shopee/:brandId  (public — no auth middleware)
// ---------------------------------------------------------------------------

/**
 * Receives push events from Shopee.
 *
 * Security:
 *   - Verifies Authorization header: `sha256={HMAC-SHA256(partner_key, raw_body)}` (hex)
 *   - Verification is skipped in non-production (like WooCommerce pattern).
 *
 * Events:
 *   - code 3 (ORDER_STATUS): deduct inventory on READY_TO_SHIP/SHIPPED/COMPLETED,
 *     restore on CANCELLED. Idempotent via source_reference.
 *   - code 4 (ITEM): sync product active/inactive status.
 *
 * Always returns 200 — Shopee retries on non-200.
 */
export const handleShopeeWebhook = async (req: Request, res: Response) => {
  try {
    const brandId = parseInt(req.params.brandId as string, 10);
    if (isNaN(brandId)) return res.status(200).json({ error: 'Invalid brandId' });

    const brand = await Brand.findByPk(brandId);
    if (!brand) return res.status(200).json({ error: 'Brand not found' });

    const partnerKey = (brand as any).shopee_partner_key as string | null | undefined;

    // Verify signature in production
    if (process.env.NODE_ENV === 'production') {
      const rawBody: string | undefined = (req as any).rawBody;
      if (!rawBody) {
        return res.status(200).json({ error: 'Raw body not available' });
      }

      if (!partnerKey) {
        return res.status(200).json({ error: 'Shopee partner key not configured' });
      }

      const authHeader = req.headers['authorization'] as string | undefined;
      if (!authHeader) {
        return res.status(200).json({ error: 'Missing Authorization header' });
      }

      // Expected format: "sha256={hex_hmac}"
      const expectedPrefix = 'sha256=';
      if (!authHeader.startsWith(expectedPrefix)) {
        return res.status(200).json({ error: 'Invalid Authorization header format' });
      }
      const receivedHex = authHeader.slice(expectedPrefix.length);

      const expectedHex = crypto
        .createHmac('sha256', partnerKey)
        .update(rawBody, 'utf8')
        .digest('hex');

      if (!crypto.timingSafeEqual(Buffer.from(receivedHex, 'hex'), Buffer.from(expectedHex, 'hex'))) {
        return res.status(200).json({ error: 'Invalid webhook signature' });
      }
    }

    const payload = req.body;
    const eventCode: number = payload?.code;

    console.log(`[shopeeWebhook] brandId=${brandId} code=${eventCode} shopId=${payload?.shop_id}`);

    // -------------------------------------------------------------------------
    // code 3: ORDER_STATUS
    // -------------------------------------------------------------------------
    if (eventCode === 3) {
      const orderSn: string = payload?.data?.ordersn;
      const status: string = payload?.data?.status;

      if (!orderSn) {
        return res.status(200).json({ message: 'Missing ordersn' });
      }

      console.log(`[shopeeWebhook] ORDER_STATUS ordersn=${orderSn} status=${status}`);

      const PAID_STATUSES = ['READY_TO_SHIP', 'SHIPPED', 'COMPLETED'];
      const isCancellation = status === 'CANCELLED';
      const isPaid = PAID_STATUSES.includes(status);

      if (!isPaid && !isCancellation) {
        return res.status(200).json({ message: `Order status '${status}' ignored` });
      }

      const channelPushQueue: Array<{
        productId: number;
        locationId: number;
        variantId: number | null;
        newQty: number;
        brandId?: number;
        productName?: string;
      }> = [];

      if (isCancellation) {
        const cancelRef = `shopee_order_${orderSn}_cancelled`;

        await sequelize.transaction(async (t) => {
          const alreadyReversed = await InventoryTransaction.findOne({
            where: { source_reference: cancelRef } as any,
            transaction: t,
            lock: t.LOCK.UPDATE,
          });
          if (alreadyReversed) return;

          const saleTransactions = await InventoryTransaction.findAll({
            where: { source_reference: `shopee_order_${orderSn}`, source: 'shopee_order' } as any,
            transaction: t,
          });
          if (saleTransactions.length === 0) return;

          // A deleted (archived) product holds no stock. Restoring it would leave stock nobody can move.
          const archived = await Product.findAll({
            where: { id: saleTransactions.map((s: any) => s.product_id), status: 'archived' } as any,
            attributes: ['id'],
            transaction: t,
          });
          const archivedIds = new Set(archived.map((p: any) => p.id));

          for (const saleTx of saleTransactions) {
            if (archivedIds.has((saleTx as any).product_id)) continue;
            const restoreQty = Math.abs((saleTx as any).quantity_change);
            if (restoreQty <= 0) continue;

            const inventory = await getOrCreateInventoryLocked(
              (saleTx as any).product_id,
              (saleTx as any).location_id,
              (saleTx as any).variant_id,
              t,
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
              notes: `Shopee order ${orderSn} cancelled`,
              source: 'shopee_order',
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
        // Paid — deduct inventory
        const sourceRef = `shopee_order_${orderSn}`;

        const itemList = await fetchShopeeOrderDetail(brand, orderSn);
        if (!itemList || itemList.length === 0) {
          console.log(`[shopeeWebhook] No item_list for ordersn=${orderSn}, skipping inventory deduction`);
          return res.status(200).json({ message: 'No item list returned from Shopee' });
        }

        await sequelize.transaction(async (t) => {
          const existing = await InventoryTransaction.findOne({
            where: { source_reference: sourceRef } as any,
            transaction: t,
            lock: t.LOCK.UPDATE,
          });
          if (existing) return; // idempotent exit

          for (const item of itemList) {
            const shopeeItemId: number = item.item_id;
            const quantity: number = item.model_quantity_purchased ?? 0;
            if (quantity <= 0) continue;

            const product = await Product.findOne({
              where: { shopee_id: shopeeItemId, brand_id: brandId } as any,
              transaction: t,
            });
            if (!product) {
              console.log(`[shopeeWebhook] order ${orderSn}: no dashboard product matched shopee_id=${shopeeItemId}`);
              continue;
            }
            if (!(product as any).track_inventory) {
              console.log(`[shopeeWebhook] order ${orderSn}: product ${(product as any).id} track_inventory=false, skipping`);
              continue;
            }
            if (!(product as any).sync_to_shopee) {
              console.log(`[shopeeWebhook] order ${orderSn}: product ${(product as any).id} sync_to_shopee=false, skipping`);
              continue;
            }

            let locationId: number | null | undefined = (product as any).shopee_inventory_location_id;
            if (!locationId) {
              const defaultLocation = await Location.findOne({
                where: { brand_id: brandId, is_default: true },
                transaction: t,
              });
              if (!defaultLocation) {
                console.log(`[shopeeWebhook] order ${orderSn}: product ${(product as any).id} has no shopee_inventory_location_id and brand has no default location, skipping`);
                continue;
              }
              locationId = (defaultLocation as any).id;
            }

            const inventory = await getOrCreateInventoryLocked((product as any).id, locationId, null, t);
            const currentQty: number = (inventory as any).quantity;
            const newQty = Math.max(0, currentQty - quantity);

            (inventory as any).quantity = newQty;
            await (inventory as any).save({ transaction: t });

            await InventoryTransaction.create({
              product_id: (product as any).id,
              location_id: locationId,
              variant_id: null,
              type: 'sale',
              quantity_change: -(currentQty - newQty),
              quantity_after: newQty,
              notes: `Shopee order ${orderSn}`,
              source: 'shopee_order',
              source_reference: sourceRef,
            } as any, { transaction: t });

            channelPushQueue.push({
              productId: (product as any).id,
              locationId,
              variantId: null,
              newQty,
              brandId,
              productName: (product as any).name,
            });
          }
        });
      }

      // Push to other channels (skip Shopee to avoid loops)
      for (const item of channelPushQueue) {
        pushInventoryToChannels(item.productId, item.locationId, item.variantId, item.newQty, {
          skipShopee: true,
        });
      }

      // Notify brand admins for items that just hit zero stock
      for (const item of channelPushQueue) {
        if (item.newQty === 0 && item.brandId && item.productName) {
          Location.findByPk(item.locationId, { attributes: ['name'] }).then((l) => {
            const locationName = (l as any)?.name ?? `Location #${item.locationId}`;
            resolveVariantLabel(item.variantId).then((variantLabel) => {
              sendOutOfStockNotification({
                brandId: item.brandId!,
                productId: item.productId,
                productName: item.productName!,
                locationName,
                variantLabel,
              });
            });
          });
        }
      }

      return res.status(200).json({ message: 'Order webhook processed', items_processed: channelPushQueue.length });
    }

    // -------------------------------------------------------------------------
    // code 4: ITEM
    // -------------------------------------------------------------------------
    if (eventCode === 4) {
      const itemId: number = payload?.data?.item_id;
      const itemStatus: string = payload?.data?.status;

      if (!itemId) {
        return res.status(200).json({ message: 'Missing item_id' });
      }

      console.log(`[shopeeWebhook] ITEM item_id=${itemId} status=${itemStatus}`);

      try {
        const product = await Product.findOne({
          where: { shopee_id: itemId, brand_id: brandId } as any,
        });

        if (product && await isProductLocked((product as any).id, brandId)) {
          console.log(`[shopeeWebhook] ITEM item_id=${itemId}: product ${(product as any).id} is locked, status not changed`);
        } else if (product) {
          if (itemStatus === 'BANNED' || itemStatus === 'DELETED') {
            await (product as any).update({ status: 'inactive' });
            console.log(`[shopeeWebhook] ITEM item_id=${itemId}: set product ${(product as any).id} to inactive`);
          } else if (itemStatus === 'NORMAL') {
            await (product as any).update({ status: 'active' });
            console.log(`[shopeeWebhook] ITEM item_id=${itemId}: set product ${(product as any).id} to active`);
          }
        } else {
          console.log(`[shopeeWebhook] ITEM item_id=${itemId}: no matching dashboard product`);
        }
      } catch (itemErr) {
        console.warn('[shopeeWebhook] ITEM event processing error (non-fatal):', itemErr);
      }

      return res.status(200).json({ message: 'Item webhook processed' });
    }

    // Unknown event code — acknowledge and ignore
    return res.status(200).json({ message: `Event code ${eventCode} ignored` });
  } catch (error) {
    console.error('[shopeeWebhook] handleShopeeWebhook unhandled error:', error);
    const brandId = parseInt(req.params.brandId as string, 10);
    if (!isNaN(brandId)) {
      sendWebhookErrorNotification({
        brandId,
        source: 'Shopee Webhook',
        error,
        payload: req.body,
      }).catch(() => {});
    }
    // Always return 200 — Shopee retries on non-200, causing duplicate processing
    return res.status(200).json({ error: 'Internal server error (logged)' });
  }
};
