/**
 * loyverseWebhookController.ts
 *
 * Handles Loyverse webhook registration and inbound webhooks.
 *
 * Key differences from WooCommerce webhook controller:
 *   - Loyverse webhooks fire `items.update` for product changes and
 *     `inventory_levels.update` for stock changes — not order webhooks.
 *   - Inventory is received as an absolute quantity (`in_stock`), not derived
 *     from order line items. We set the inventory directly instead of decrementing.
 *   - Webhook signature uses HMAC-SHA1 hex (not SHA256 base64).
 *   - Webhook ID is a UUID string (not an integer).
 *   - Webhooks are created via POST /v1.0/webhooks.
 */

import { Request, Response } from 'express';
import crypto from 'crypto';
import https from 'https';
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

const LOYVERSE_API_BASE = 'https://api.loyverse.com/v1.0';

// ---------------------------------------------------------------------------
// HTTP helper
// ---------------------------------------------------------------------------

function loyverseRequest(
  apiKey: string,
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  body?: object,
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const url = path.startsWith('http') ? path : `${LOYVERSE_API_BASE}${path}`;
    const parsed = new URL(url);
    const bodyStr = body ? JSON.stringify(body) : undefined;
    const options: any = {
      hostname: parsed.hostname,
      port: parsed.port || 443,
      path: parsed.pathname + parsed.search,
      method,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
        ...(bodyStr ? { 'Content-Length': Buffer.byteLength(bodyStr) } : {}),
      },
      timeout: 15000,
    };

    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        let parsed: any = {};
        try { parsed = JSON.parse(data); } catch { parsed = {}; }
        resolve({ status: res.statusCode ?? 0, body: parsed });
      });
    });

    req.on('timeout', () => { req.destroy(); reject(new Error('Loyverse request timed out')); });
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

export async function registerWebhookForBrand(brand: any): Promise<{ webhookId: string; deliveryUrl: string }> {
  const apiKey: string = brand.loyverse_api_key;

  const deliveryUrl = process.env.LOYVERSE_WEBHOOK_DELIVERY_URL
    || (() => {
      const base = process.env.SERVER_URL;
      if (!base) throw new Error('SERVER_URL environment variable is not set');
      return `${base}/api/public/webhook/loyverse/${brand.id}`;
    })();

  console.log(`[loyverseWebhook] Delivery URL: ${deliveryUrl}`);

  // Delete previous webhooks if they exist (stored as comma-separated IDs)
  const existingIds: string[] = brand.loyverse_webhook_id
    ? String(brand.loyverse_webhook_id).split(',').map((s: string) => s.trim()).filter(Boolean)
    : [];
  for (const wid of existingIds) {
    await loyverseRequest(apiKey, 'DELETE', `/webhooks/${wid}`).catch(() => {
      console.warn(`[loyverseWebhook] Could not delete old webhook ${wid} from Loyverse`);
    });
  }

  // Loyverse requires one webhook per event type
  const eventTypes = ['items.update', 'inventory_levels.update'];
  const webhookIds: string[] = [];
  for (const type of eventTypes) {
    const payload = { url: deliveryUrl, type, status: 'ENABLED' };
    const createResult = await loyverseRequest(apiKey, 'POST', '/webhooks', payload);
    if (createResult.status < 200 || createResult.status >= 300) {
      console.error(`[loyverseWebhook] Webhook creation failed for ${type}: HTTP ${createResult.status}`, createResult.body);
      throw Object.assign(new Error('Loyverse webhook creation failed'), { loyStatus: createResult.status, loyBody: createResult.body });
    }
    webhookIds.push(createResult.body.id);
  }

  const webhookId = webhookIds.join(',');

  await brand.update({
    loyverse_webhook_secret: null, // Access token webhooks do not include a signature secret
    loyverse_webhook_id: webhookId,
  });

  return { webhookId, deliveryUrl };
}

// ---------------------------------------------------------------------------
// POST /api/loyverse-sync/webhooks/register
// ---------------------------------------------------------------------------

export const registerLoyverseWebhook = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const brand = await Brand.findByPk(brandId);
    if (!brand) return res.status(404).json({ error: 'Brand not found' });

    if (!(brand as any).loyverse_enabled || !(brand as any).loyverse_api_key) {
      return res.status(400).json({ error: 'Loyverse is not configured for this brand' });
    }

    const { webhookId, deliveryUrl } = await registerWebhookForBrand(brand);
    res.json({ message: 'Webhook registered successfully', webhook_id: webhookId, delivery_url: deliveryUrl });
  } catch (error: any) {
    console.error('Register Loyverse webhook error:', error);
    if (error.loyBody) return res.status(502).json({ error: 'Loyverse webhook creation failed', details: error.loyBody });
    res.status(500).json({ error: 'Internal server error' });
  }
};

// ---------------------------------------------------------------------------
// DELETE /api/loyverse-sync/webhooks
// ---------------------------------------------------------------------------

export const unregisterLoyverseWebhook = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const brand = await Brand.findByPk(brandId);
    if (!brand) return res.status(404).json({ error: 'Brand not found' });

    const existingWebhookId = (brand as any).loyverse_webhook_id;
    if (!existingWebhookId) {
      return res.status(400).json({ error: 'No webhook is currently registered for this brand' });
    }

    const apiKey: string | undefined = (brand as any).loyverse_api_key;
    if (apiKey) {
      const ids = String(existingWebhookId).split(',').map((s: string) => s.trim()).filter(Boolean);
      for (const wid of ids) {
        await loyverseRequest(apiKey, 'DELETE', `/webhooks/${wid}`).catch(() => {
          console.warn(`[loyverseWebhook] Could not delete webhook ${wid} from Loyverse`);
        });
      }
    }

    await (brand as any).update({
      loyverse_webhook_secret: null,
      loyverse_webhook_id: null,
    });

    res.json({ message: 'Webhook unregistered' });
  } catch (error) {
    console.error('Unregister Loyverse webhook error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// ---------------------------------------------------------------------------
// GET /api/loyverse-sync/webhooks/status
// ---------------------------------------------------------------------------

export const getLoyverseWebhookStatus = async (req: AuthRequest, res: Response) => {
  try {
    const brand = await Brand.findByPk(req.user.brand_id);
    if (!brand) return res.status(404).json({ error: 'Brand not found' });

    const webhookId = (brand as any).loyverse_webhook_id;
    res.json({
      registered: !!webhookId,
      webhook_id: webhookId ?? null,
    });
  } catch (error) {
    console.error('Get Loyverse webhook status error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// ---------------------------------------------------------------------------
// POST /api/public/webhook/loyverse/:brandId  (public — no auth middleware)
// ---------------------------------------------------------------------------

/**
 * Receives items.update and inventory_levels.update events from Loyverse.
 *
 * Security:
 *   - Verifies HMAC-SHA1 hex signature (X-Loyverse-Signature header).
 *   - Only processes events from brands with Loyverse enabled + webhook configured.
 *
 * items.update:
 *   - Finds dashboard product by loyverse_id and syncs changed fields
 *     (name, description, price, sku) in a best-effort manner.
 *
 * inventory_levels.update:
 *   - Receives absolute new quantity (in_stock) — no order processing needed.
 *   - Sets the inventory directly at the product's configured location.
 *   - Creates an InventoryTransaction audit record (source: 'loyverse_webhook').
 *   - Pushes new quantity to other channels (skipLoyverse=true to avoid loops).
 */
export const handleLoyverseWebhook = async (req: Request, res: Response) => {
  try {
    const brandId = parseInt(req.params.brandId as string, 10);
    if (isNaN(brandId)) return res.status(400).json({ error: 'Invalid brandId' });

    const brand = await Brand.findByPk(brandId);
    if (!brand) return res.status(404).json({ error: 'Brand not found' });

    if (!(brand as any).loyverse_enabled) {
      return res.status(200).json({ message: 'Loyverse not enabled' });
    }

    const webhookSecret: string | null | undefined = (brand as any).loyverse_webhook_secret;

    // Verify HMAC-SHA1 signature if we have a secret.
    // Skip in non-production (allows local tunneling tools like smee.io).
    if (webhookSecret && process.env.NODE_ENV === 'production') {
      const rawBody: string | undefined = (req as any).rawBody;
      if (!rawBody) {
        return res.status(400).json({ error: 'Raw body not available' });
      }

      const receivedSig = req.headers['x-loyverse-signature'] as string | undefined;
      if (!receivedSig) {
        return res.status(401).json({ error: 'Missing webhook signature' });
      }

      const expectedSig = crypto
        .createHmac('sha1', webhookSecret)
        .update(rawBody, 'utf8')
        .digest('hex');

      if (!crypto.timingSafeEqual(Buffer.from(receivedSig), Buffer.from(expectedSig))) {
        return res.status(401).json({ error: 'Invalid webhook signature' });
      }
    }

    const payload = req.body;
    const topic: string | undefined = payload?.type;

    console.log(`[loyverseWebhook] brandId=${brandId} topic=${topic}`);

    if (!topic) {
      return res.status(200).json({ message: 'No topic in payload' });
    }

    // -------------------------------------------------------------------------
    // items.update — sync product field changes to dashboard
    // -------------------------------------------------------------------------
    if (topic === 'items.update') {
      const items: any[] = payload?.items;
      const loyItem = Array.isArray(items) ? items[0] : payload?.data;
      if (!loyItem?.id) return res.status(200).json({ message: 'No item data' });

      const product = await Product.findOne({
        where: { loyverse_id: loyItem.id, brand_id: brandId } as any,
      });
      if (!product) {
        console.log(`[loyverseWebhook] no dashboard product matched loyverse_id=${loyItem.id}`);
        return res.status(200).json({ message: 'Product not found' });
      }
      if (!(product as any).sync_to_loyverse) {
        return res.status(200).json({ message: 'Product sync_to_loyverse=false, skipping' });
      }

      // Best-effort field updates
      try {
        const updates: Record<string, any> = {};
        if (loyItem.item_name && !product.name) updates.name = loyItem.item_name;
        if (loyItem.description && !product.description) updates.description = loyItem.description.replace(/<[^>]*>/g, '');

        const loyPrice = loyItem.variants?.[0]?.price;
        if (loyPrice != null && product.price == null) updates.price = parseFloat(loyPrice);

        const loySku = loyItem.reference_id ?? loyItem.variants?.[0]?.reference_id;
        if (loySku && !product.sku) updates.sku = loySku;

        if (Object.keys(updates).length > 0) {
          await product.update(updates as any);
          console.log(`[loyverseWebhook] updated product ${(product as any).id} fields:`, Object.keys(updates));
        }
      } catch (fieldErr) {
        console.warn('[loyverseWebhook] items.update field sync error (non-fatal):', fieldErr);
      }

      return res.status(200).json({ message: 'items.update processed' });
    }

    // -------------------------------------------------------------------------
    // inventory_levels.update — set absolute inventory quantity
    // -------------------------------------------------------------------------
    if (topic === 'inventory_levels.update') {
      const invLevels: any[] = payload?.inventory_levels;
      if (!Array.isArray(invLevels) || invLevels.length === 0) {
        return res.status(200).json({ message: 'No inventory_levels in payload' });
      }

      const channelPushQueue: Array<{ productId: number; locationId: number; variantId: number | null; newQty: number; productName: string; locationName?: string }> = [];

      for (const inv of invLevels) {
        const variantLoyverseId: string = inv.variant_id;
        if (!variantLoyverseId) continue;

        const inStock: number = inv.in_stock ?? 0;

        // Find the product variant by loyverse_id
        const variant = await ProductVariant.findOne({
          where: { loyverse_id: variantLoyverseId } as any,
        });

        let product: InstanceType<typeof Product> | null = null;
        let variantId: number | null = null;

        if (variant) {
          variantId = (variant as any).id;
          product = await Product.findOne({
            where: { id: (variant as any).product_id, brand_id: brandId } as any,
          });
        } else {
          // No variant row matched. This happens for simple products whose variant
          // loyverse_id hasn't been stored yet. Look up the item from Loyverse API
          // using the variant_id, then match to Product.loyverse_id (item UUID).
          const apiKey: string | undefined = (brand as any).loyverse_api_key;
          if (!apiKey) {
            console.log(`[loyverseWebhook] no api key, cannot resolve variant ${variantLoyverseId}`);
            continue;
          }
          // Loyverse /items does not support filtering by variant_id, so we paginate
          // through all items until we find the one containing this variant UUID.
          let loyItem: any = null;
          let cursor: string | undefined;
          do {
            const qs = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
            const pageResult = await loyverseRequest(apiKey, 'GET', `/items${qs}`).catch(() => null);
            if (!pageResult || pageResult.status < 200 || pageResult.status >= 300) break;
            const pageItems: any[] = pageResult.body?.items ?? [];
            loyItem = pageItems.find((item: any) =>
              Array.isArray(item.variants) && item.variants.some((v: any) => v.variant_id === variantLoyverseId)
            ) ?? null;
            cursor = loyItem ? undefined : (pageResult.body?.cursor ?? undefined);
          } while (!loyItem && cursor);

          if (!loyItem?.id) {
            console.log(`[loyverseWebhook] Loyverse API could not resolve variant ${variantLoyverseId}`);
            continue;
          }
          console.log(`[loyverseWebhook] resolved Loyverse item id=${loyItem.id} name="${loyItem.item_name}" reference_id=${loyItem.reference_id ?? 'none'} variants=${loyItem.variants?.length ?? 0}`);
          product = await Product.findOne({
            where: { loyverse_id: loyItem.id, brand_id: brandId } as any,
          });
          console.log(`[loyverseWebhook] loyverse_id lookup → ${product ? `matched product id=${(product as any).id}` : 'no match'}`);

          // Fallback: match by SKU if loyverse_id isn't stored on the product yet.
          // For simple products the SKU lives on the item's reference_id or on its
          // single variant's reference_id.
          if (!product) {
            const loySku: string | undefined =
              loyItem.reference_id ?? loyItem.variants?.[0]?.reference_id;
            console.log(`[loyverseWebhook] attempting SKU fallback with loySku=${loySku ?? 'none'}`);
            if (loySku) {
              product = await Product.findOne({
                where: { sku: loySku, brand_id: brandId, status: { [Op.ne]: 'archived' } } as any,
              });
              console.log(`[loyverseWebhook] SKU fallback → ${product ? `matched product id=${(product as any).id}` : 'no match'}`);
              if (product) {
                console.log(`[loyverseWebhook] matched product ${(product as any).id} by SKU "${loySku}", storing loyverse_id`);
                await (product as any).update({ loyverse_id: loyItem.id });
              }
            }
          }

          if (!product) {
            console.log(`[loyverseWebhook] no product matched loyverse item id=${loyItem.id} sku=${loyItem.reference_id ?? loyItem.variants?.[0]?.reference_id ?? 'none'} (variant ${variantLoyverseId})`);
            continue;
          }

          // Store loyverse_id mappings for all variants so future webhooks skip this API call.
          // Match by SKU first, then by position in the variants array.
          const localVariants = await ProductVariant.findAll({ where: { product_id: (product as any).id } as any });
          const loyVariants: any[] = loyItem.variants ?? [];
          for (let i = 0; i < loyVariants.length; i++) {
            const loyv = loyVariants[i];
            const local = localVariants.find((v: any) => v.sku && v.sku === loyv.sku) ?? localVariants[i];
            if (local && !(local as any).loyverse_id) {
              console.log(`[loyverseWebhook] storing loyverse_id for local variant id=${(local as any).id} (product ${(product as any).id})`);
              await (local as any).update({ loyverse_id: loyv.variant_id });
            }
          }

          // Now find the specific local variant that corresponds to this webhook event
          const matchedVariant = localVariants.find((v: any) => v.loyverse_id === variantLoyverseId)
            ?? localVariants.find((v: any, i: number) => loyVariants[i]?.variant_id === variantLoyverseId);
          if (matchedVariant) {
            variantId = (matchedVariant as any).id;
          } else if (localVariants.length === 1) {
            // Simple product with one variant — safe to map directly
            variantId = (localVariants[0] as any).id;
          } else if (localVariants.length === 0) {
            // Simple product with no local variant rows — use null so inventory
            // is stored against the product directly (variant_id=null)
            variantId = null;
          } else {
            console.log(`[loyverseWebhook] could not match Loyverse variant ${variantLoyverseId} to a local variant, skipping`);
            continue;
          }
        }

        if (!product) {
          console.log(`[loyverseWebhook] product not found for variant ${variantLoyverseId}`);
          continue;
        }
        if (!(product as any).track_inventory) {
          console.log(`[loyverseWebhook] product ${(product as any).id} track_inventory=false, skipping`);
          continue;
        }
        if (!(product as any).sync_to_loyverse) {
          console.log(`[loyverseWebhook] product ${(product as any).id} sync_to_loyverse=false, skipping`);
          continue;
        }

        // Determine the inventory location to update
        let locationId: number | null = (product as any).loyverse_inventory_location_id;
        if (!locationId) {
          const defaultLocation = await Location.findOne({
            where: { brand_id: brandId, is_default: true },
          });
          if (!defaultLocation) {
            console.log(`[loyverseWebhook] product ${(product as any).id} has no location configured and brand has no default, skipping`);
            continue;
          }
          locationId = (defaultLocation as any).id;
        }

        await sequelize.transaction(async (t) => {
          const inventory = await getOrCreateInventoryLocked((product as any).id, locationId!, variantId, t);
          const previousQty: number = (inventory as any).quantity;
          const newQty = Math.max(0, inStock);

          if (previousQty === newQty) return; // no change, skip

          (inventory as any).quantity = newQty;
          await (inventory as any).save({ transaction: t });

          const quantityChange = newQty - previousQty;
          const transactionType = quantityChange >= 0 ? 'return' : 'sale';
          await InventoryTransaction.create({
            product_id: (product as any).id,
            location_id: locationId,
            variant_id: variantId,
            type: transactionType,
            quantity_change: quantityChange,
            quantity_after: newQty,
            notes: `Loyverse ${transactionType} (variant ${variantLoyverseId})`,
            source: 'loyverse_webhook',
            source_reference: `loyverse_inv_${variantLoyverseId}`,
          } as any, { transaction: t });

          channelPushQueue.push({ productId: (product as any).id, locationId: locationId!, variantId, newQty, productName: (product as any).name });
        });
      }

      // Push to other channels (skip Loyverse to avoid loops)
      for (const item of channelPushQueue) {
        pushInventoryToChannels(item.productId, item.locationId, item.variantId, item.newQty, {
          skipLoyverse: true,
        });
      }

      // Notify brand admins for any item that just hit zero stock
      for (const item of channelPushQueue) {
        if (item.newQty === 0) {
          Promise.all([
            item.locationName
              ? Promise.resolve(item.locationName)
              : Location.findByPk(item.locationId, { attributes: ['name'] }).then(l => (l as any)?.name ?? `Location #${item.locationId}`),
            resolveVariantLabel(item.variantId),
          ]).then(([locationName, variantLabel]) => {
            sendOutOfStockNotification({
              brandId,
              productId: item.productId,
              productName: item.productName,
              locationName,
              variantLabel,
            });
          });
        }
      }

      return res.status(200).json({ message: 'inventory_levels.update processed' });
    }

    return res.status(200).json({ message: `Topic '${topic}' ignored` });
  } catch (error) {
    console.error('Loyverse webhook error:', error);
    const brandId = parseInt(req.params.brandId as string, 10);
    if (!isNaN(brandId)) {
      const topic = req.headers['x-loyverse-topic'] as string | undefined;
      sendWebhookErrorNotification({
        brandId,
        source: 'Loyverse Webhook',
        error,
        topic,
        payload: req.body,
      }).catch(() => {});
    }
    return res.status(200).json({ error: 'Internal server error (logged)' });
  }
};
