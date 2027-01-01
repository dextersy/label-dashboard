/**
 * inventorySync.ts
 *
 * Pushes inventory counts to all configured external channels for a product.
 * Currently supports WooCommerce; designed to be extended for future channels
 * (Loyverse, Shopify, etc.) without touching callers.
 */
import https from 'https';
import http from 'http';
import { URL } from 'url';
import Product from '../models/Product';
import ProductVariant from '../models/ProductVariant';
import ProductImage from '../models/ProductImage';
import ProductCategory from '../models/ProductCategory';
import ProductProductCategory from '../models/ProductProductCategory';
import ProductAttributeValue from '../models/ProductAttributeValue';
import ProductAttribute from '../models/ProductAttribute';
import ProductVariantAttribute from '../models/ProductVariantAttribute';
import { isProductLocked } from './productUtils';
import Brand from '../models/Brand';
import Location from '../models/Location';
import ProductInventory from '../models/ProductInventory';
import { pushInventoryToLazada } from './lazadaSync';

// ---------------------------------------------------------------------------
// Internal WC REST helper (intentionally minimal — no imports from the sync
// controller to keep this utility self-contained and testable in isolation)
// ---------------------------------------------------------------------------

function wcRequest(
  urlStr: string, key: string, secret: string,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE', body?: object,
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
    const bodyStr = body ? JSON.stringify(body) : '';
    const isHttps = parsed.protocol === 'https:';
    const transport = isHttps ? https : http;
    const isLocalDev = parsed.hostname === 'localhost'
      || /^127\./.test(parsed.hostname)
      || parsed.hostname.endsWith('.local');
    const headers: Record<string, string | number> = {
      ...extraHeaders,
      Accept: 'application/json',
    };
    if (body) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(bodyStr);
    }
    const options: any = {
      hostname: parsed.hostname,
      port: parsed.port || (isHttps ? 443 : 80),
      path: parsed.pathname + parsed.search,
      method,
      headers,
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

    req.on('timeout', () => { req.destroy(); reject(new Error(`WC ${method} timed out`)); });
    req.on('error', reject);
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

/** Backwards-compat alias. */
function wcPut(urlStr: string, key: string, secret: string, body: object): Promise<{ status: number; body: any }> {
  return wcRequest(urlStr, key, secret, 'PUT', body);
}


// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Returns true when WooCommerce responds with a 404/invalid-ID error, meaning
 *  the product or variation no longer exists on the remote store. */
function isInvalidIdResponse(result: { status: number; body: any }): boolean {
  if (result.status === 404) return true;
  const code: string = result.body?.code ?? '';
  return code.includes('invalid_id');
}

// ---------------------------------------------------------------------------
// Channel push helpers
// ---------------------------------------------------------------------------

/**
 * Push the new quantity for a product (or variant) to WooCommerce.
 * No-op if the brand has WooCommerce disabled or the product is not synced.
 * Returns false only when the push failed and is worth retrying.
 */
async function pushToWooCommerce(
  product: InstanceType<typeof Product>,
  variantId: number | null,
  quantity: number,
): Promise<boolean> {
  const wcProductId = (product as any).woocommerce_id;
  if (!wcProductId) {
    console.log(`[inventorySync] product ${(product as any).id} has no woocommerce_id, skipping WC push`);
    return true;
  }

  const brand = await Brand.findByPk((product as any).brand_id);
  if (!brand) {
    console.warn(`[inventorySync] brand ${(product as any).brand_id} not found, skipping WC push`);
    return true;
  }
  if (!(brand as any).woocommerce_enabled) {
    console.log(`[inventorySync] brand ${(brand as any).id} woocommerce_enabled=false, skipping WC push`);
    return true;
  }

  const wcUrl: string | undefined = (brand as any).woocommerce_url;
  const wcKey: string | undefined = (brand as any).woocommerce_consumer_key;
  const wcSecret: string | undefined = (brand as any).woocommerce_consumer_secret;
  if (!wcUrl || !wcKey || !wcSecret) {
    console.warn(`[inventorySync] brand ${(brand as any).id} missing WC credentials (url=${!!wcUrl} key=${!!wcKey} secret=${!!wcSecret}), skipping`);
    return true;
  }

  if (variantId !== null) {
    // Push to the specific variation
    const variant = await ProductVariant.findOne({
      where: { id: variantId, product_id: (product as any).id },
    });
    const wcVariantId = variant ? (variant as any).woocommerce_id : null;
    if (!wcVariantId) {
      console.warn(`[inventorySync] variant ${variantId} has no woocommerce_id, skipping WC push`);
      return true;
    }

    const variationUrl = `${wcUrl}/wp-json/wc/v3/products/${wcProductId}/variations/${wcVariantId}`;
    console.log(`[inventorySync] PUT variation ${variationUrl} qty=${quantity}`);
    const variationResult = await wcPut(variationUrl, wcKey, wcSecret, { stock_quantity: quantity, manage_stock: true });
    if (variationResult.status < 200 || variationResult.status >= 300) {
      console.warn(`[inventorySync] WC variation PUT failed (${variationResult.status}):`, variationResult.body);
      if (isInvalidIdResponse(variationResult) && variant) {
        console.warn(`[inventorySync] clearing stale woocommerce_id from variant ${variantId}`);
        (variant as any).woocommerce_id = null;
        await variant.save();
        return true;
      }
      return false;
    } else {
      console.log(`[inventorySync] WC variation PUT ok (${variationResult.status})`);
      // For variable products, the parent product must have manage_stock=false —
      // WooCommerce manages stock at the variation level, not the parent level.
      const parentUrl = `${wcUrl}/wp-json/wc/v3/products/${wcProductId}`;
      console.log(`[inventorySync] PUT parent product ${parentUrl} manage_stock=false (variable product)`);
      const parentResult = await wcPut(parentUrl, wcKey, wcSecret, { manage_stock: false });
      if (parentResult.status < 200 || parentResult.status >= 300) {
        console.warn(`[inventorySync] WC parent product manage_stock=false PUT failed (${parentResult.status}):`, parentResult.body);
      }
    }
  } else {
    // Push to the main product (simple product — no variants)
    const url = `${wcUrl}/wp-json/wc/v3/products/${wcProductId}`;
    console.log(`[inventorySync] PUT product ${url} qty=${quantity}`);
    const result = await wcPut(url, wcKey, wcSecret, { stock_quantity: quantity, manage_stock: true });
    if (result.status < 200 || result.status >= 300) {
      console.warn(`[inventorySync] WC product PUT failed (${result.status}):`, result.body);
      if (isInvalidIdResponse(result)) {
        console.warn(`[inventorySync] clearing stale woocommerce_id from product ${(product as any).id}`);
        (product as any).woocommerce_id = null;
        await product.save();
        return true;
      }
      return false;
    } else {
      console.log(`[inventorySync] WC product PUT ok (${result.status})`);
    }
  }
  return true;
}

// ---------------------------------------------------------------------------
// Loyverse inventory push helper
// ---------------------------------------------------------------------------

function loyverseGet(apiKey: string, path: string): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const { URL: NodeURL } = require('url');
    const parsed = new NodeURL(`https://api.loyverse.com/v1.0${path}`);
    const options: any = {
      hostname: parsed.hostname,
      port: 443,
      path: parsed.pathname + parsed.search,
      method: 'GET',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json',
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

    req.on('timeout', () => { req.destroy(); reject(new Error('Loyverse GET timed out')); });
    req.on('error', reject);
    req.end();
  });
}

function loyversePost(apiKey: string, path: string, body: object): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const { URL: NodeURL } = require('url');
    const parsed = new NodeURL(`https://api.loyverse.com/v1.0${path}`);
    const bodyStr = JSON.stringify(body);
    const options: any = {
      hostname: parsed.hostname,
      port: 443,
      path: parsed.pathname + parsed.search,
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(bodyStr),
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

    req.on('timeout', () => { req.destroy(); reject(new Error('Loyverse POST timed out')); });
    req.on('error', reject);
    req.write(bodyStr);
    req.end();
  });
}

/**
 * Push the new quantity for a product (or variant) to Loyverse.
 * No-op if the brand has Loyverse disabled or the product is not synced.
 * Store IDs and variant IDs are resolved from the Loyverse item when not
 * available locally, so a stale/missing brand.loyverse_store_id is tolerated.
 * Returns false only when the push failed and is worth retrying.
 */
async function pushToLoyverse(
  product: InstanceType<typeof Product>,
  variantId: number | null,
  quantity: number,
): Promise<boolean> {
  const loyProductId = (product as any).loyverse_id;
  if (!loyProductId) {
    console.log(`[inventorySync] product ${(product as any).id} has no loyverse_id, skipping Loyverse push`);
    return true;
  }

  const brand = await Brand.findByPk((product as any).brand_id);
  if (!brand) return true;
  if (!(brand as any).loyverse_enabled) {
    console.log(`[inventorySync] brand ${(brand as any).id} loyverse_enabled=false, skipping Loyverse push`);
    return true;
  }

  const apiKey: string | undefined = (brand as any).loyverse_api_key;
  if (!apiKey) {
    console.warn(`[inventorySync] brand ${(brand as any).id} missing Loyverse API key, skipping`);
    return true;
  }

  // Resolve the Loyverse variant_id to push inventory for
  let loyVariantId: string | null = null;
  if (variantId !== null) {
    const variant = await ProductVariant.findOne({
      where: { id: variantId, product_id: (product as any).id },
    });
    loyVariantId = variant ? (variant as any).loyverse_id ?? null : null;
    if (!loyVariantId) {
      console.warn(`[inventorySync] variant ${variantId} has no loyverse_id, skipping Loyverse push`);
      return true;
    }
  } else {
    // Simple product: use the first variant's loyverse_id
    const firstVariant = await ProductVariant.findOne({
      where: { product_id: (product as any).id },
      order: [['id', 'ASC']],
    });
    loyVariantId = firstVariant ? (firstVariant as any).loyverse_id ?? null : null;
  }

  // Fetch the Loyverse item to get store IDs (and variant ID if still unresolved)
  const itemResult = await loyverseGet(apiKey, `/items/${loyProductId}`);
  if (itemResult.status !== 200 || !itemResult.body?.variants?.length) {
    console.warn(`[inventorySync] could not fetch Loyverse item ${loyProductId} (${itemResult.status}), skipping`);
    // A missing item will not come back; anything else can be retried
    return itemResult.status === 200 || itemResult.status === 404;
  }
  const loyItem = itemResult.body;

  // If Loyverse has track_stock=false but the dashboard has track_inventory=true,
  // enable it first — otherwise the inventory POST will be rejected with INVALID_VALUE.
  if (!loyItem.track_stock) {
    console.log(`[inventorySync] Loyverse item ${loyProductId} has track_stock=false, enabling before inventory push`);
    const enableResult = await loyversePost(apiKey, '/items', {
      id: loyProductId,
      item_name: loyItem.item_name,
      track_stock: true,
      variants: loyItem.variants,
    });
    if (enableResult.status < 200 || enableResult.status >= 300) {
      console.warn(`[inventorySync] failed to enable track_stock on Loyverse item ${loyProductId} (${enableResult.status}), skipping inventory push`);
      return false;
    }
  }

  if (!loyVariantId) {
    if (variantId !== null) {
      // Multi-variant product but this variant has no loyverse_id — try to match by SKU
      const variant = await ProductVariant.findOne({ where: { id: variantId, product_id: (product as any).id } });
      const sku = variant ? (variant as any).sku : null;
      const matched = sku
        ? loyItem.variants.find((v: any) => v.sku && v.sku === sku)
        : null;
      if (matched) {
        loyVariantId = matched.variant_id;
        // Store it so future pushes take the fast path
        await (variant as any).update({ loyverse_id: loyVariantId });
        console.log(`[inventorySync] resolved loyverse_id for variant ${variantId} by SKU match: ${loyVariantId}`);
      } else {
        console.warn(`[inventorySync] variant ${variantId} has no loyverse_id and no SKU match against Loyverse item, skipping`);
        return true;
      }
    } else {
      // Simple product: safe to use the first (and only) Loyverse variant
      loyVariantId = loyItem.variants[0]?.variant_id ?? null;
      if (!loyVariantId) {
        console.warn(`[inventorySync] product ${(product as any).id} Loyverse item has no variants, skipping`);
        return true;
      }
    }
  }

  // Collect all store IDs from the item (more reliable than brand.loyverse_store_id)
  const storeIds: string[] = [];
  for (const v of loyItem.variants) {
    for (const s of (v.stores ?? [])) {
      if (s.store_id && !storeIds.includes(s.store_id)) storeIds.push(s.store_id);
    }
  }
  if (storeIds.length === 0) {
    console.warn(`[inventorySync] Loyverse item ${loyProductId} has no stores, skipping`);
    return true;
  }

  // POST /v1.0/inventory — sets absolute inventory for a variant at each store
  const inventoryLevels = storeIds.map((sid) => ({
    variant_id: loyVariantId,
    store_id: sid,
    stock_after: quantity,
  }));

  console.log(`[inventorySync] POST Loyverse inventory variantId=${loyVariantId} stores=${storeIds.join(',')} qty=${quantity}`);
  const result = await loyversePost(apiKey, '/inventory', { inventory_levels: inventoryLevels });
  if (result.status < 200 || result.status >= 300) {
    console.warn(`[inventorySync] Loyverse inventory POST failed (${result.status}):`, result.body);
    return false;
  }
  console.log(`[inventorySync] Loyverse inventory POST ok (${result.status})`);
  return true;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export interface PushOptions {
  /** When true, skip WooCommerce push (use when change originated from WC to avoid loops) */
  skipWooCommerce?: boolean;
  /** When true, skip Loyverse push (use when change originated from Loyverse to avoid loops) */
  skipLoyverse?: boolean;
  /** When true, skip Lazada push (use when change originated from Lazada to avoid loops) */
  skipLazada?: boolean;
}

/**
 * Push the new inventory quantity for a product+location+variant to all
 * configured external channels (WooCommerce, Loyverse, …).
 *
 * Each channel is only pushed if:
 *   - `product.track_inventory` is true
 *   - The product's `*_inventory_location_id` (or brand default) matches `locationId`
 *   - The channel-specific sync flag is true (sync_to_woocommerce / sync_to_loyverse / sync_to_lazada)
 *
 * Never throws. Returns false when a channel push failed and is worth retrying.
 */
export async function pushInventoryToChannels(
  productId: number,
  locationId: number,
  variantId: number | null,
  newQuantity: number,
  opts: PushOptions = {},
): Promise<boolean> {
  let delivered = true;
  try {
    console.log(`[inventorySync] push triggered — productId=${productId} locationId=${locationId} variantId=${variantId} qty=${newQuantity}`);

    const product = await Product.findByPk(productId);
    if (!product) {
      console.warn(`[inventorySync] product ${productId} not found, skipping`);
      return true;
    }

    if (!(product as any).track_inventory) {
      console.log(`[inventorySync] product ${productId} track_inventory=false, skipping`);
      return true;
    }

    if (await isProductLocked(productId, (product as any).brand_id)) {
      console.log(`[inventorySync] product ${productId} is locked (plan limit exceeded), skipping inventory push`);
      // Remembered so pushMissedStock can send the stock once the product is unlocked
      await product.update({ stock_push_pending: true });
      return true;
    }

    // Helper: resolve the effective sync location for a given channel location field
    const resolveSyncLocation = async (channelLocationId: number | null | undefined): Promise<number | null> => {
      if (channelLocationId != null) return channelLocationId;
      const defaultLocation = await Location.findOne({
        where: { brand_id: (product as any).brand_id, is_default: true },
      });
      return defaultLocation ? (defaultLocation as any).id : null;
    };

    // --- WooCommerce ---
    if (!opts.skipWooCommerce && (product as any).sync_to_woocommerce) {
      try {
        const syncLocId = await resolveSyncLocation((product as any).woocommerce_inventory_location_id);
        if (syncLocId == null) {
          console.warn(`[inventorySync] product ${productId} WC: no sync location, skipping WC push`);
        } else if (syncLocId !== locationId) {
          console.log(`[inventorySync] product ${productId} WC: location mismatch (syncLoc=${syncLocId} vs ${locationId}), skipping WC push`);
        } else {
          delivered = await pushToWooCommerce(product, variantId, newQuantity) && delivered;
        }
      } catch (wcErr) {
        console.warn(`[inventorySync] WooCommerce push failed (non-fatal):`, wcErr);
        delivered = false;
      }
    }

    // --- Loyverse ---
    if (!opts.skipLoyverse && (product as any).sync_to_loyverse) {
      try {
      const syncLocId = await resolveSyncLocation((product as any).loyverse_inventory_location_id);
      if (syncLocId == null) {
        console.warn(`[inventorySync] product ${productId} Loyverse: no sync location, skipping Loyverse push`);
      } else if (syncLocId !== locationId) {
        console.log(`[inventorySync] product ${productId} Loyverse: location mismatch (syncLoc=${syncLocId} vs ${locationId}), skipping Loyverse push`);
      } else {
        delivered = await pushToLoyverse(product, variantId, newQuantity) && delivered;
      }
      } catch (loyErr) {
        console.warn(`[inventorySync] Loyverse push failed (non-fatal):`, loyErr);
        delivered = false;
      }
    }

    // --- Lazada ---
    if (!opts.skipLazada && (product as any).sync_to_lazada) {
      try {
        const syncLocId = await resolveSyncLocation((product as any).lazada_inventory_location_id);
        if (syncLocId == null) {
          console.warn(`[inventorySync] product ${productId} Lazada: no sync location, skipping Lazada push`);
        } else if (syncLocId !== locationId) {
          console.log(`[inventorySync] product ${productId} Lazada: location mismatch (syncLoc=${syncLocId} vs ${locationId}), skipping Lazada push`);
        } else {
          await pushInventoryToLazada(product, variantId, newQuantity);
        }
      } catch (lazadaErr: any) {
        console.warn(`[inventorySync] Lazada push failed (non-fatal):`, lazadaErr?.message);
        delivered = false;
      }
    }
  } catch (err) {
    // Channel pushes are best-effort — log but do not propagate errors to callers
    console.error('[inventorySync] pushInventoryToChannels error:', err);
    delivered = false;
  }
  return delivered;
}

// ---------------------------------------------------------------------------
// Product field sync
// ---------------------------------------------------------------------------

export interface ProductFieldChanges {
  name?: string;
  description?: string | null;
  sku?: string | null;
  barcode?: string | null;
  price?: number | null;
  status?: string;
}

/**
 * Push changed product fields to WooCommerce (best-effort, non-blocking).
 * Only sends the fields present in `changes` — does not touch other WC fields.
 * No-op if the product is not linked to WooCommerce or sync is disabled.
 */
export async function pushProductChangesToWooCommerce(
  productId: number,
  changes: ProductFieldChanges,
): Promise<void> {
  try {
    if (Object.keys(changes).length === 0) return;

    const product = await Product.findByPk(productId);
    if (!product) return;
    if (!(product as any).sync_to_woocommerce) return;
    if (await isProductLocked(productId, (product as any).brand_id)) return;

    const wcProductId = (product as any).woocommerce_id;
    if (!wcProductId) return;

    const brand = await Brand.findByPk((product as any).brand_id);
    if (!brand || !(brand as any).woocommerce_enabled) return;

    const wcUrl: string | undefined = (brand as any).woocommerce_url;
    const wcKey: string | undefined = (brand as any).woocommerce_consumer_key;
    const wcSecret: string | undefined = (brand as any).woocommerce_consumer_secret;
    if (!wcUrl || !wcKey || !wcSecret) return;

    // Map dashboard fields to WooCommerce field names (only include what changed)
    const wcPayload: Record<string, any> = {};
    if ('name' in changes) wcPayload.name = changes.name;
    if ('description' in changes) wcPayload.description = changes.description ?? '';
    if ('sku' in changes) wcPayload.sku = changes.sku ?? '';
    if ('price' in changes) wcPayload.regular_price = changes.price != null ? String(changes.price) : '';
    if ('status' in changes) wcPayload.status = changes.status === 'active' ? 'publish' : 'draft';

    const url = `${wcUrl}/wp-json/wc/v3/products/${wcProductId}`;
    console.log(`[inventorySync] pushing product fields to WC product ${wcProductId}:`, Object.keys(wcPayload));
    const result = await wcPut(url, wcKey, wcSecret, wcPayload);
    if (result.status < 200 || result.status >= 300) {
      console.warn(`[inventorySync] WC product field PUT failed (${result.status}):`, result.body);
      if (isInvalidIdResponse(result)) {
        console.warn(`[inventorySync] clearing stale woocommerce_id from product ${productId}`);
        (product as any).woocommerce_id = null;
        await product.save();
      }
    }

    // When the product price changes, also update WC variations that inherit
    // the product price (no price_override set). WC ignores regular_price on
    // variable product parents — only per-variation prices matter.
    if ('price' in changes && (product as any).has_variants) {
      const newPrice = changes.price != null ? String(changes.price) : '';
      const variants = await ProductVariant.findAll({ where: { product_id: productId } });
      for (const v of variants as any[]) {
        if (v.price_override != null) continue; // has its own override — skip
        if (!v.woocommerce_id) continue;
        const varUrl = `${wcUrl}/wp-json/wc/v3/products/${wcProductId}/variations/${v.woocommerce_id}`;
        const varResult = await wcPut(varUrl, wcKey, wcSecret, { regular_price: newPrice });
        if (varResult.status < 200 || varResult.status >= 300) {
          console.warn(`[inventorySync] WC variation ${v.woocommerce_id} price PUT failed (${varResult.status})`);
        }
      }
    }
  } catch (err) {
    console.error('[inventorySync] pushProductChangesToWooCommerce error:', err);
  }
}

/**
 * Push changed product fields to Loyverse (best-effort, non-blocking).
 * Only sends the fields present in `changes` — does not touch other Loyverse fields.
 * No-op if the product is not linked to Loyverse or sync is disabled.
 * Price lives on Loyverse variants, not the item. For non-variant products,
 * the product price is pushed via the product's linked variant records. For
 * products with variants, product-level price is ignored (each variant manages
 * its own price independently via pushVariantChangesToLoyverse).
 */
export async function pushProductChangesToLoyverse(
  productId: number,
  changes: ProductFieldChanges,
): Promise<void> {
  try {
    if (Object.keys(changes).length === 0) return;

    const product = await Product.findByPk(productId);
    if (!product) return;
    if (!(product as any).sync_to_loyverse) return;
    if (await isProductLocked(productId, (product as any).brand_id)) return;

    const loyProductId: string | undefined = (product as any).loyverse_id;
    if (!loyProductId) return;

    const brand = await Brand.findByPk((product as any).brand_id);
    if (!brand || !(brand as any).loyverse_enabled) return;

    const apiKey: string | undefined = (brand as any).loyverse_api_key;
    if (!apiKey) return;

    const payload: Record<string, any> = { id: loyProductId };
    // item_name is always required by Loyverse on POST /items
    payload.item_name = 'name' in changes ? changes.name : product.name;
    if ('description' in changes) payload.description = changes.description ?? '';
    if ('sku' in changes) payload.reference_id = changes.sku ?? '';

    // Always include track_stock and category_id — Loyverse resets them to defaults
    // if omitted from a POST /items update, same as buildLoyverseItemPayload does.
    payload.track_stock = !!(product as any).track_inventory;
    const categoryRows = await ProductProductCategory.findAll({
      where: { product_id: productId },
      include: [{ model: ProductCategory, as: 'category', attributes: ['loyverse_id'] }],
    });
    const firstLoyverseCategory = (categoryRows as any[]).map((r) => r.category).find((c: any) => c?.loyverse_id);
    payload.category_id = firstLoyverseCategory ? firstLoyverseCategory.loyverse_id : null;

    // Loyverse requires variants on every POST /items — omitting them clears them.
    // For non-variant products, always send the single default variant with the current price
    // (using changes.price if price changed, otherwise the stored product price).
    // For variant products, include all variants with their current price_override.
    const allVariants = await ProductVariant.findAll({ where: { product_id: productId } });
    if ((product as any).has_variants) {
      payload.variants = allVariants
        .filter((v: any) => v.loyverse_id)
        .map((v: any) => ({
          variant_id: v.loyverse_id,
          default_pricing_type: 'FIXED',
          default_price: v.price_override ?? (product as any).price ?? 0,
        }));
    } else {
      let firstVariant = allVariants[0] as any;
      // If there's no local variant row with a loyverse_id, fetch the existing Loyverse item
      // to retrieve the variant_id — without it Loyverse creates a new variant on every POST.
      if (!firstVariant?.loyverse_id) {
        const getResult = await loyverseGet(apiKey, `/items/${loyProductId}`);
        if (getResult.status === 200 && getResult.body?.variants?.length > 0) {
          firstVariant = { loyverse_id: getResult.body.variants[0].variant_id };
        }
      }
      const newPrice = 'price' in changes ? (changes.price ?? 0) : ((product as any).price ?? 0);
      const varPayload: any = { default_pricing_type: 'FIXED', default_price: newPrice };
      if (firstVariant?.loyverse_id) varPayload.variant_id = firstVariant.loyverse_id;
      const newBarcode = 'barcode' in changes ? changes.barcode : (product as any).barcode;
      if (newBarcode) varPayload.barcode = newBarcode;
      payload.variants = [varPayload];
    }

    console.log(`[inventorySync] pushing product fields to Loyverse item ${loyProductId}:`, Object.keys(payload).filter(k => k !== 'id'));
    const result = await loyversePost(apiKey, '/items', payload);
    if (result.status === 404) {
      console.warn(`[inventorySync] clearing stale loyverse_id from product ${productId}`);
      (product as any).loyverse_id = null;
      await product.save();
      return;
    }
    if (result.status < 200 || result.status >= 300) {
      console.warn(`[inventorySync] Loyverse item POST failed (${result.status}):`, result.body);
      // Non-fatal: Loyverse may still have processed the update, so continue with inventory re-push
    }

    // Re-push inventory levels via the same public path as a real inventory change,
    // so all guards (location matching, track_inventory, etc.) are applied consistently.
    if ((product as any).track_inventory) {
      const locId: number | null = (product as any).loyverse_inventory_location_id ?? null;
      const syncLocId: number | null = locId != null ? locId : await Location.findOne({
        where: { brand_id: (product as any).brand_id, is_default: true },
      }).then((l: any) => l ? (l as any).id : null);

      if (syncLocId != null) {
        const variants = await ProductVariant.findAll({ where: { product_id: productId } });
        if (variants.length === 0) {
          // Simple product with no local variant rows — push with variantId=null so
          // pushToLoyverse resolves the Loyverse variant from the item directly.
          const inv = await ProductInventory.findOne({
            where: { product_id: productId, location_id: syncLocId, variant_id: null },
          });
          const qty: number = inv ? (inv as any).quantity ?? 0 : 0;
          await pushInventoryToChannels(productId, syncLocId, null, qty, { skipWooCommerce: true });
        } else {
          for (const v of variants) {
            const inv = await ProductInventory.findOne({
              where: { product_id: productId, location_id: syncLocId, variant_id: (v as any).id },
            });
            const qty: number = inv ? (inv as any).quantity ?? 0 : 0;
            await pushInventoryToChannels(productId, syncLocId, (v as any).id, qty, { skipWooCommerce: true });
          }
        }
      }
    }
  } catch (err) {
    console.error('[inventorySync] pushProductChangesToLoyverse error:', err);
  }
}

export interface VariantFieldChanges {
  sku?: string | null;
  price_override?: number | null;
  status?: string;
  image_id?: number | null;
}

/**
 * Build a WooCommerce image payload for a variant image.
 * Returns { id: wcId } if woocommerce_image_id is set, { src: path } for a public URL,
 * or null if no image or the image path is localhost.
 */
function buildVariantImagePayload(image: any): { id: number } | { src: string } | null {
  if (!image) return null;
  if (image.woocommerce_image_id) return { id: image.woocommerce_image_id };
  const path: string = image.path ?? '';
  if (!path || path.includes('localhost') || path.includes('127.0.0.1')) return null;
  return { src: path };
}

/**
 * Push changed variant fields to WooCommerce (best-effort, non-blocking).
 * Only sends the fields present in `changes` — does not touch other WC fields.
 * No-op if the product/variant is not linked to WooCommerce or sync is disabled.
 */
export async function pushVariantChangesToWooCommerce(
  productId: number,
  variantId: number,
  changes: VariantFieldChanges,
): Promise<void> {
  try {
    if (Object.keys(changes).length === 0) return;

    const product = await Product.findByPk(productId);
    if (!product) return;
    if (!(product as any).sync_to_woocommerce) return;
    if (await isProductLocked(productId, (product as any).brand_id)) return;

    const wcProductId = (product as any).woocommerce_id;
    if (!wcProductId) return;

    const variant = await ProductVariant.findOne({ where: { id: variantId, product_id: productId } });
    if (!variant) return;

    const wcVariantId = (variant as any).woocommerce_id;
    if (!wcVariantId) return;

    const brand = await Brand.findByPk((product as any).brand_id);
    if (!brand || !(brand as any).woocommerce_enabled) return;

    const wcUrl: string | undefined = (brand as any).woocommerce_url;
    const wcKey: string | undefined = (brand as any).woocommerce_consumer_key;
    const wcSecret: string | undefined = (brand as any).woocommerce_consumer_secret;
    if (!wcUrl || !wcKey || !wcSecret) return;

    const wcPayload: Record<string, any> = {};
    if ('sku' in changes) wcPayload.sku = changes.sku ?? '';
    if ('price_override' in changes) wcPayload.regular_price = changes.price_override != null ? String(changes.price_override) : '';
    if ('status' in changes) wcPayload.status = changes.status === 'active' ? 'publish' : 'draft';
    if ('image_id' in changes) {
      let img: any = null;
      if (changes.image_id != null) {
        img = await ProductImage.findByPk(changes.image_id);
      }
      const imgPayload = buildVariantImagePayload(img);
      if (imgPayload) wcPayload.image = imgPayload;
      else if (changes.image_id == null) wcPayload.image = {};
    }

    const url = `${wcUrl}/wp-json/wc/v3/products/${wcProductId}/variations/${wcVariantId}`;
    console.log(`[inventorySync] pushing variant fields to WC variation ${wcVariantId}:`, Object.keys(wcPayload));
    const result = await wcPut(url, wcKey, wcSecret, wcPayload);
    if (result.status < 200 || result.status >= 300) {
      console.warn(`[inventorySync] WC variation field PUT failed (${result.status}):`, result.body);
      if (isInvalidIdResponse(result)) {
        console.warn(`[inventorySync] clearing stale woocommerce_id from variant ${variantId}`);
        (variant as any).woocommerce_id = null;
        await variant.save();
      }
    }
  } catch (err) {
    console.error('[inventorySync] pushVariantChangesToWooCommerce error:', err);
  }
}

/**
 * Push changed variant fields to Loyverse (best-effort, non-blocking).
 * Loyverse requires POSTing the full item payload (no partial variant updates),
 * so this re-fetches all variants and rebuilds the item body from current DB state.
 * No-op if the product/variant is not linked to Loyverse or sync is disabled.
 */
export async function pushVariantChangesToLoyverse(
  productId: number,
  variantId: number,
  changes: VariantFieldChanges,
): Promise<void> {
  try {
    if (Object.keys(changes).length === 0) return;

    const product = await Product.findByPk(productId);
    if (!product) return;
    if (!(product as any).sync_to_loyverse) return;
    if (await isProductLocked(productId, (product as any).brand_id)) return;

    const loyProductId: string | undefined = (product as any).loyverse_id;
    if (!loyProductId) return;

    const brand = await Brand.findByPk((product as any).brand_id);
    if (!brand || !(brand as any).loyverse_enabled) return;

    const apiKey: string | undefined = (brand as any).loyverse_api_key;
    if (!apiKey) return;

    // Fetch category for the item payload (Loyverse resets it if omitted)
    const categoryRows = await ProductProductCategory.findAll({
      where: { product_id: productId },
      include: [{ model: ProductCategory, as: 'category', attributes: ['loyverse_id'] }],
    });
    const firstLoyverseCategory = (categoryRows as any[]).map((r) => r.category).find((c: any) => c?.loyverse_id);

    // Fetch the current item from Loyverse — we must POST back its full variants array
    // unchanged (Loyverse rejects payloads that add or remove variants from option-based items).
    const itemResult = await loyverseGet(apiKey, `/items/${loyProductId}`);
    if (itemResult.status !== 200 || !itemResult.body?.variants?.length) {
      console.warn(`[inventorySync] could not fetch Loyverse item ${loyProductId} for variant price update (${itemResult.status}), skipping`);
      return;
    }
    const loyItem = itemResult.body;

    // Build a lookup of loyverse_id -> current DB price from our variant records
    const allVariants = await ProductVariant.findAll({ where: { product_id: productId } });
    const priceByLoyverseId: Record<string, number> = {};
    for (const v of allVariants as any[]) {
      if (v.loyverse_id) {
        priceByLoyverseId[v.loyverse_id] = v.price_override ?? (product as any).price ?? 0;
      }
    }

    // Start from the full Loyverse variants array and only update prices where we have a match.
    // Update both default_price and per-store prices (stores[].price) — store prices take
    // precedence over default_price in the Loyverse POS.
    const updatedVariants = loyItem.variants.map((lv: any) => {
      if (!(lv.variant_id in priceByLoyverseId)) return lv;
      const newPrice = priceByLoyverseId[lv.variant_id];
      const updatedStores = Array.isArray(lv.stores)
        ? lv.stores.map((s: any) => ({ ...s, pricing_type: 'FIXED', price: newPrice }))
        : lv.stores;
      return { ...lv, default_pricing_type: 'FIXED', default_price: newPrice, stores: updatedStores };
    });

    const payload: Record<string, any> = {
      id: loyProductId,
      item_name: loyItem.item_name,
      track_stock: loyItem.track_stock,
      category_id: loyItem.category_id ?? null,
      variants: updatedVariants,
    };
    // Carry over option names — Loyverse requires these when variants have option values
    if (loyItem.option1_name) payload.option1_name = loyItem.option1_name;
    if (loyItem.option2_name) payload.option2_name = loyItem.option2_name;
    if (loyItem.option3_name) payload.option3_name = loyItem.option3_name;

    console.log(`[inventorySync] pushing variant ${variantId} price to Loyverse item ${loyProductId}`);
    const result = await loyversePost(apiKey, '/items', payload);
    if (result.status === 404) {
      console.warn(`[inventorySync] clearing stale loyverse_id from product ${productId}`);
      (product as any).loyverse_id = null;
      await product.save();
      return;
    }
    if (result.status < 200 || result.status >= 300) {
      console.warn(`[inventorySync] Loyverse item POST failed for variant update (${result.status}):`, result.body);
    }
  } catch (err) {
    console.error('[inventorySync] pushVariantChangesToLoyverse error:', err);
  }
}

// ---------------------------------------------------------------------------
// Product image sync
// ---------------------------------------------------------------------------

/**
 * Push the current full image list for a product to WooCommerce (best-effort).
 * WooCommerce images are a full array replacement, so this re-fetches all
 * images and sends the complete list. Private/localhost URLs are excluded.
 * No-op if the product is not linked to WooCommerce or sync is disabled.
 */
/**
 * Push the product's current category list to WooCommerce (best-effort).
 * WooCommerce categories are a full array replacement using woocommerce_id.
 * No-op if the product is not linked to WooCommerce or sync is disabled.
 */
export async function pushProductCategoriesToWooCommerce(productId: number): Promise<void> {
  try {
    const product = await Product.findByPk(productId);
    if (!product) return;
    if (!(product as any).sync_to_woocommerce) return;
    if (await isProductLocked(productId, (product as any).brand_id)) return;

    const wcProductId = (product as any).woocommerce_id;
    if (!wcProductId) return;

    const brand = await Brand.findByPk((product as any).brand_id);
    if (!brand || !(brand as any).woocommerce_enabled) return;

    const wcUrl: string | undefined = (brand as any).woocommerce_url;
    const wcKey: string | undefined = (brand as any).woocommerce_consumer_key;
    const wcSecret: string | undefined = (brand as any).woocommerce_consumer_secret;
    if (!wcUrl || !wcKey || !wcSecret) return;

    const categoryRows = await ProductProductCategory.findAll({
      where: { product_id: productId },
      include: [{ model: ProductCategory, as: 'category', attributes: ['woocommerce_id'] }],
    });
    const wcCategories = (categoryRows as any[])
      .map((r) => r.category)
      .filter((c: any) => c?.woocommerce_id)
      .map((c: any) => ({ id: c.woocommerce_id }));

    const url = `${wcUrl}/wp-json/wc/v3/products/${wcProductId}`;
    console.log(`[inventorySync] pushing ${wcCategories.length} categories to WC product ${wcProductId}`);
    const result = await wcPut(url, wcKey, wcSecret, { categories: wcCategories });
    if (result.status < 200 || result.status >= 300) {
      console.warn(`[inventorySync] WC product categories PUT failed (${result.status}):`, result.body);
      if (isInvalidIdResponse(result)) {
        console.warn(`[inventorySync] clearing stale woocommerce_id from product ${productId}`);
        (product as any).woocommerce_id = null;
        await product.save();
      }
    }
  } catch (err) {
    console.error('[inventorySync] pushProductCategoriesToWooCommerce error:', err);
  }
}

/**
 * Push the product's current category to Loyverse (best-effort).
 * Loyverse supports a single category_id per item. Uses the first linked
 * category that has a loyverse_id, or null to clear.
 * No-op if the product is not linked to Loyverse or sync is disabled.
 */
export async function pushProductCategoriesToLoyverse(productId: number): Promise<void> {
  try {
    const product = await Product.findByPk(productId);
    if (!product) return;
    if (!(product as any).sync_to_loyverse) return;
    if (await isProductLocked(productId, (product as any).brand_id)) return;

    const loyProductId: string | undefined = (product as any).loyverse_id;
    if (!loyProductId) return;

    const brand = await Brand.findByPk((product as any).brand_id);
    if (!brand || !(brand as any).loyverse_enabled) return;

    const apiKey: string | undefined = (brand as any).loyverse_api_key;
    if (!apiKey) return;

    const categoryRows = await ProductProductCategory.findAll({
      where: { product_id: productId },
      include: [{ model: ProductCategory, as: 'category', attributes: ['loyverse_id'] }],
    });
    const firstLoyverseCategory = (categoryRows as any[]).map((r) => r.category).find((c: any) => c?.loyverse_id);

    // Loyverse requires variants on every POST /items — omitting them clears them.
    const variants = await ProductVariant.findAll({ where: { product_id: productId } });
    let loyverseVariants: any[];
    if ((product as any).has_variants) {
      loyverseVariants = variants
        .filter((v: any) => v.loyverse_id)
        .map((v: any) => ({
          variant_id: v.loyverse_id,
          default_pricing_type: 'FIXED',
          default_price: v.price_override ?? (product as any).price ?? 0,
        }));
    } else {
      const firstVariant = variants[0] as any;
      const varPayload: any = {
        default_pricing_type: 'FIXED',
        default_price: (product as any).price ?? 0,
      };
      if (firstVariant?.loyverse_id) varPayload.variant_id = firstVariant.loyverse_id;
      loyverseVariants = [varPayload];
    }

    const payload: Record<string, any> = {
      id: loyProductId,
      item_name: product.name,
      track_stock: !!(product as any).track_inventory,
      category_id: firstLoyverseCategory ? firstLoyverseCategory.loyverse_id : null,
      variants: loyverseVariants,
    };

    console.log(`[inventorySync] pushing category to Loyverse item ${loyProductId}: ${payload.category_id ?? 'none'}`);
    const result = await loyversePost(apiKey, '/items', payload);
    if (result.status < 200 || result.status >= 300) {
      console.warn(`[inventorySync] Loyverse item category POST failed (${result.status}):`, result.body);
      if (result.status === 404) {
        console.warn(`[inventorySync] clearing stale loyverse_id from product ${productId}`);
        (product as any).loyverse_id = null;
        await product.save();
      }
    }
  } catch (err) {
    console.error('[inventorySync] pushProductCategoriesToLoyverse error:', err);
  }
}

/**
 * Push the first product image to Loyverse (best-effort).
 * Loyverse supports a single image per item, uploaded as raw binary to
 * POST /items/:id/image. Fetches the image from the S3 URL (following redirects)
 * and uploads the binary. Private/localhost URLs are excluded.
 * No-op if the product is not linked to Loyverse or sync is disabled.
 */
export async function pushProductImagesToLoyverse(productId: number): Promise<void> {
  try {
    const product = await Product.findByPk(productId);
    if (!product) return;
    if (!(product as any).sync_to_loyverse) return;
    if (await isProductLocked(productId, (product as any).brand_id)) return;

    const loyProductId: string | undefined = (product as any).loyverse_id;
    if (!loyProductId) return;

    const brand = await Brand.findByPk((product as any).brand_id);
    if (!brand || !(brand as any).loyverse_enabled) return;

    const apiKey: string | undefined = (brand as any).loyverse_api_key;
    if (!apiKey) return;

    const images = await ProductImage.findAll({
      where: { product_id: productId },
      order: [['sort_order', 'ASC']],
      attributes: ['path', 'is_primary'],
    });

    const isPublic = (img: any): boolean => {
      if (!img.path?.startsWith('http')) return false;
      try {
        const h = new URL(img.path).hostname.toLowerCase();
        if (h === 'localhost' || /^127\./.test(h) || /^10\./.test(h) ||
            /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
            h.endsWith('.local')) return false;
      } catch { return false; }
      return true;
    };

    // Use the designated primary image; fall back to the first public image
    const primaryImage = images.find((img: any) => img.is_primary && isPublic(img))
      ?? images.find((img: any) => isPublic(img));

    const firstImage = primaryImage;

    if (!firstImage) return;

    const imageUrl: string = (firstImage as any).path;
    console.log(`[inventorySync] pushing image to Loyverse item ${loyProductId}: ${imageUrl}`);

    await new Promise<void>((resolve) => {
      const fetchAndUpload = (url: string, redirects = 0): void => {
        if (redirects > 5) { resolve(); return; }
        let parsed: URL;
        try { parsed = new URL(url); } catch { resolve(); return; }

        const isHttps = parsed.protocol === 'https:';
        const transport = isHttps ? require('https') : require('http');
        const fetchReq = transport.request({
          hostname: parsed.hostname,
          port: parsed.port || (isHttps ? 443 : 80),
          path: parsed.pathname + parsed.search,
          method: 'GET',
          headers: { Accept: 'image/*,*/*' },
          timeout: 20000,
        }, (fetchRes: any) => {
          if ([301, 302, 307, 308].includes(fetchRes.statusCode ?? 0) && fetchRes.headers.location) {
            fetchRes.resume();
            try { fetchAndUpload(new URL(fetchRes.headers.location, url).href, redirects + 1); } catch { resolve(); }
            return;
          }
          if ((fetchRes.statusCode ?? 0) < 200 || (fetchRes.statusCode ?? 0) >= 300) { fetchRes.resume(); resolve(); return; }

          const contentType = fetchRes.headers['content-type']?.split(';')[0]?.trim() || 'image/jpeg';
          const chunks: Buffer[] = [];
          fetchRes.on('data', (chunk: Buffer) => chunks.push(chunk));
          fetchRes.on('end', () => {
            const imageBuffer = Buffer.concat(chunks);
            const uploadParsed = new URL(`https://api.loyverse.com/v1.0/items/${loyProductId}/image`);
            const uploadReq = https.request({
              hostname: uploadParsed.hostname,
              port: 443,
              path: uploadParsed.pathname,
              method: 'POST',
              headers: {
                Authorization: `Bearer ${apiKey}`,
                'Content-Type': contentType,
                'Content-Length': imageBuffer.length,
              },
              timeout: 15000,
            }, (uploadRes: any) => {
              uploadRes.resume();
              if ((uploadRes.statusCode ?? 0) < 200 || (uploadRes.statusCode ?? 0) >= 300) {
                console.warn(`[inventorySync] Loyverse image upload failed (${uploadRes.statusCode}) for item ${loyProductId}`);
                if (uploadRes.statusCode === 404) {
                  console.warn(`[inventorySync] clearing stale loyverse_id from product ${productId}`);
                  (product as any).loyverse_id = null;
                  product.save().catch(() => {});
                }
              }
              resolve();
            });
            uploadReq.on('error', () => resolve());
            uploadReq.on('timeout', () => { uploadReq.destroy(); resolve(); });
            uploadReq.write(imageBuffer);
            uploadReq.end();
          });
          fetchRes.on('error', () => resolve());
        });
        fetchReq.on('error', () => resolve());
        fetchReq.on('timeout', () => { fetchReq.destroy(); resolve(); });
        fetchReq.end();
      };
      fetchAndUpload(imageUrl);
    });
  } catch (err) {
    console.error('[inventorySync] pushProductImagesToLoyverse error:', err);
  }
}

export async function pushProductImagesToWooCommerce(productId: number): Promise<void> {
  try {
    const product = await Product.findByPk(productId);
    if (!product) return;
    if (!(product as any).sync_to_woocommerce) return;
    if (await isProductLocked(productId, (product as any).brand_id)) return;

    const wcProductId = (product as any).woocommerce_id;
    if (!wcProductId) return;

    const brand = await Brand.findByPk((product as any).brand_id);
    if (!brand || !(brand as any).woocommerce_enabled) return;

    const wcUrl: string | undefined = (brand as any).woocommerce_url;
    const wcKey: string | undefined = (brand as any).woocommerce_consumer_key;
    const wcSecret: string | undefined = (brand as any).woocommerce_consumer_secret;
    if (!wcUrl || !wcKey || !wcSecret) return;

    const images = await ProductImage.findAll({
      where: { product_id: productId },
      order: [['sort_order', 'ASC']],
      attributes: ['id', 'path', 'woocommerce_image_id', 'is_primary'],
    });

    // Sort so primary image is first; keep sort_order ordering within non-primary
    const sortedImages = [...(images as any[])].sort((a, b) => {
      if (a.is_primary && !b.is_primary) return -1;
      if (!a.is_primary && b.is_primary) return 1;
      return 0;
    });

    // Use stored WC image IDs when available to avoid re-sideloading;
    // fall back to { src } for new images that haven't been pushed yet.
    const wcImages: Array<{ id?: number; src?: string }> = [];
    for (const img of sortedImages) {
      if (img.woocommerce_image_id) {
        wcImages.push({ id: img.woocommerce_image_id });
      } else if (img.path?.startsWith('http')) {
        try {
          const h = new URL(img.path).hostname.toLowerCase();
          if (h === 'localhost' || /^127\./.test(h) || /^10\./.test(h) ||
              /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
              h.endsWith('.local')) continue;
        } catch { continue; }
        wcImages.push({ src: img.path });
      }
    }

    const url = `${wcUrl}/wp-json/wc/v3/products/${wcProductId}`;
    console.log(`[inventorySync] pushing ${wcImages.length} images to WC product ${wcProductId}`);
    const result = await wcPut(url, wcKey, wcSecret, { images: wcImages });
    // Save returned WC image IDs back to ProductImage rows
    if (result.status >= 200 && result.status < 300 && Array.isArray(result.body?.images)) {
      const dbImages = sortedImages;
      const resImages: any[] = result.body.images;
      for (let i = 0; i < dbImages.length && i < resImages.length; i++) {
        if (dbImages[i].id && resImages[i].id && dbImages[i].woocommerce_image_id !== resImages[i].id) {
          await ProductImage.update({ woocommerce_image_id: resImages[i].id }, { where: { id: dbImages[i].id } });
        }
      }
    }
    if (result.status < 200 || result.status >= 300) {
      console.warn(`[inventorySync] WC product images PUT failed (${result.status}):`, result.body);
      if (isInvalidIdResponse(result)) {
        console.warn(`[inventorySync] clearing stale woocommerce_id from product ${productId}`);
        (product as any).woocommerce_id = null;
        await product.save();
      }
    }
  } catch (err) {
    console.error('[inventorySync] pushProductImagesToWooCommerce error:', err);
  }
}

// ---------------------------------------------------------------------------
// Full product push — used when variants or attributes change structurally
// (create/delete variant, change attribute values). These push the entire
// product+variants to the channel, since structural changes cannot be
// expressed as a single field update.
// ---------------------------------------------------------------------------

/** Helper: resolve WC credentials and sync flags for a product. Returns null if push should be skipped. */
async function getWcContext(productId: number): Promise<{
  product: any; brand: any; wcUrl: string; wcKey: string; wcSecret: string; wcProductId: number;
} | null> {
  const product = await Product.findByPk(productId);
  if (!product) return null;
  if (!(product as any).sync_to_woocommerce) return null;
  const wcProductId = (product as any).woocommerce_id;
  if (!wcProductId) return null;
  const brand = await Brand.findByPk((product as any).brand_id);
  if (!brand || !(brand as any).woocommerce_enabled) return null;
  const wcUrl: string | undefined = (brand as any).woocommerce_url;
  const wcKey: string | undefined = (brand as any).woocommerce_consumer_key;
  const wcSecret: string | undefined = (brand as any).woocommerce_consumer_secret;
  if (!wcUrl || !wcKey || !wcSecret) return null;
  return { product, brand, wcUrl, wcKey, wcSecret, wcProductId };
}

/** Helper: resolve Loyverse credentials and sync flags for a product. Returns null if push should be skipped. */
async function getLoyContext(productId: number): Promise<{
  product: any; brand: any; apiKey: string; loyProductId: string;
} | null> {
  const product = await Product.findByPk(productId);
  if (!product) return null;
  if (!(product as any).sync_to_loyverse) return null;
  const loyProductId: string | undefined = (product as any).loyverse_id;
  if (!loyProductId) return null;
  const brand = await Brand.findByPk((product as any).brand_id);
  if (!brand || !(brand as any).loyverse_enabled) return null;
  const apiKey: string | undefined = (brand as any).loyverse_api_key;
  if (!apiKey) return null;
  return { product, brand, apiKey, loyProductId };
}

/**
 * Push the full product structure (attributes + all variants) to WooCommerce.
 * Used after creating/deleting variants or changing attribute values, since
 * these structural changes require updating the parent product's attributes
 * list and creating/deleting WC variations.
 */
export async function pushFullProductToWooCommerce(productId: number): Promise<void> {
  try {
    const ctx = await getWcContext(productId);
    if (!ctx) return;
    const { product, wcUrl, wcKey, wcSecret, wcProductId } = ctx;
    if (await isProductLocked(productId, (product as any).brand_id)) return;

    // Load product with variants and attributes
    const fullProduct = await Product.findByPk(productId, {
      include: [
        {
          model: ProductVariant, as: 'variants',
          include: [
            {
              model: ProductVariantAttribute, as: 'variantAttributes',
              include: [{ model: ProductAttributeValue, as: 'attributeValue', include: [{ model: ProductAttribute, as: 'attribute', attributes: ['id', 'name'] }] }],
            },
            { model: ProductImage, as: 'image', attributes: ['id', 'path', 'woocommerce_image_id'], required: false },
          ],
        },
      ],
    });
    if (!fullProduct) return;
    const dp = (fullProduct as any).toJSON();

    const isVariable = dp.has_variants && dp.variants?.length > 0;

    // 1. Update parent product attributes list
    const parentPayload: any = {};
    if (isVariable) {
      parentPayload.type = 'variable';
      const attrMap = new Map<string, Set<string>>();
      for (const v of dp.variants) {
        for (const va of v.variantAttributes ?? []) {
          const name = va.attributeValue?.attribute?.name ?? 'Attribute';
          const val = va.attributeValue?.value ?? '';
          if (!val) continue;
          if (!attrMap.has(name)) attrMap.set(name, new Set());
          attrMap.get(name)!.add(val);
        }
      }
      parentPayload.attributes = Array.from(attrMap.entries()).map(([name, values]) => ({
        name, visible: true, variation: true, options: Array.from(values),
      }));
    }
    if (Object.keys(parentPayload).length > 0) {
      await wcRequest(`${wcUrl}/wp-json/wc/v3/products/${wcProductId}`, wcKey, wcSecret, 'PUT', parentPayload);
    }

    // 2. Sync variations — create/update/delete
    if (isVariable) {
      const pushedWcVarIds = new Set<number>();

      for (const dv of dp.variants) {
        const varImagePayload = buildVariantImagePayload(dv.image);
        const varPayload: any = {
          sku: dv.sku ?? '',
          regular_price: dv.price_override != null ? String(dv.price_override) : (dp.price != null ? String(dp.price) : ''),
          status: (dv.status ?? 'active') === 'active' ? 'publish' : 'draft',
          attributes: (dv.variantAttributes ?? []).map((va: any) => ({
            name: va.attributeValue?.attribute?.name ?? 'Attribute',
            option: va.attributeValue?.value ?? '',
          })),
          ...(varImagePayload ? { image: varImagePayload } : {}),
        };

        if (dv.woocommerce_id) {
          const putResult = await wcRequest(
            `${wcUrl}/wp-json/wc/v3/products/${wcProductId}/variations/${dv.woocommerce_id}`,
            wcKey, wcSecret, 'PUT', varPayload,
          );
          if (putResult.status >= 200 && putResult.status < 300) {
            pushedWcVarIds.add(dv.woocommerce_id);
          } else if (isInvalidIdResponse(putResult)) {
            // Stale ID — create as new
            const postResult = await wcRequest(
              `${wcUrl}/wp-json/wc/v3/products/${wcProductId}/variations`,
              wcKey, wcSecret, 'POST', varPayload,
            );
            if (postResult.status >= 200 && postResult.status < 300) {
              await ProductVariant.update({ woocommerce_id: postResult.body.id }, { where: { id: dv.id } });
              pushedWcVarIds.add(postResult.body.id);
            }
          }
        } else {
          const postResult = await wcRequest(
            `${wcUrl}/wp-json/wc/v3/products/${wcProductId}/variations`,
            wcKey, wcSecret, 'POST', varPayload,
          );
          if (postResult.status >= 200 && postResult.status < 300) {
            await ProductVariant.update({ woocommerce_id: postResult.body.id }, { where: { id: dv.id } });
            pushedWcVarIds.add(postResult.body.id);
          }
        }
      }

      // Delete orphaned WC variations — use DB as source of truth to avoid
      // deleting variations whose push simply failed.
      const dbVariants = await ProductVariant.findAll({
        where: { product_id: productId },
        attributes: ['woocommerce_id'],
      });
      const ownedWcIds = new Set<number>(
        (dbVariants as any[]).filter((v) => v.woocommerce_id).map((v) => v.woocommerce_id),
      );
      const wcVarList = await wcRequest(
        `${wcUrl}/wp-json/wc/v3/products/${wcProductId}/variations?per_page=100`,
        wcKey, wcSecret, 'GET',
      );
      if (wcVarList.status >= 200 && wcVarList.status < 300 && Array.isArray(wcVarList.body)) {
        for (const wcv of wcVarList.body) {
          if (!ownedWcIds.has(wcv.id)) {
            await wcRequest(
              `${wcUrl}/wp-json/wc/v3/products/${wcProductId}/variations/${wcv.id}?force=true`,
              wcKey, wcSecret, 'DELETE',
            );
          }
        }
      }
    }

    console.log(`[inventorySync] pushed full product structure to WC product ${wcProductId}`);
  } catch (err) {
    console.error('[inventorySync] pushFullProductToWooCommerce error:', err);
  }
}

/**
 * Push the full product structure to Loyverse.
 * Loyverse requires POSTing the full item payload (no partial updates for
 * variant structure changes). Rebuilds the item from current DB state.
 */
export async function pushFullProductToLoyverse(productId: number): Promise<void> {
  try {
    const ctx = await getLoyContext(productId);
    if (!ctx) return;
    const { product, apiKey, loyProductId } = ctx;
    if (await isProductLocked(productId, (product as any).brand_id)) return;

    // Load product with variants and attribute values
    const fullProduct = await Product.findByPk(productId, {
      include: [
        { model: ProductCategory, as: 'categories', attributes: ['loyverse_id'], through: { attributes: [] } },
        {
          model: ProductVariant, as: 'variants',
          include: [{ model: ProductAttributeValue, as: 'attributeValues', through: { attributes: [] }, include: [{ model: ProductAttribute, as: 'attribute', attributes: ['name'] }] }],
        },
      ],
    });
    if (!fullProduct) return;
    const dp = (fullProduct as any).toJSON();

    // Fetch current Loyverse item to preserve stores/track_stock
    const itemResult = await loyverseGet(apiKey, `/items/${loyProductId}`);
    if (itemResult.status !== 200) {
      if (itemResult.status === 404) {
        (product as any).loyverse_id = null;
        await product.save();
      }
      return;
    }
    const loyItem = itemResult.body;

    const linkedCategory = (dp.categories ?? []).find((c: any) => c.loyverse_id);

    const payload: any = {
      id: loyProductId,
      item_name: dp.name ?? '',
      description: dp.description ?? '',
      reference_id: dp.sku ?? '',
      track_stock: loyItem.track_stock,
      category_id: linkedCategory?.loyverse_id ?? loyItem.category_id ?? null,
    };

    if (dp.has_variants && dp.variants?.length > 0) {
      // Multi-variant
      const firstAttrs: any[] = dp.variants[0]?.attributeValues ?? [];
      payload.option1_name = firstAttrs[0]?.attribute?.name ?? 'Variant';
      payload.option2_name = firstAttrs[1]?.attribute?.name ?? null;
      payload.option3_name = firstAttrs[2]?.attribute?.name ?? null;

      payload.variants = dp.variants.map((v: any, idx: number) => {
        const vp: any = {
          default_pricing_type: 'FIXED',
          default_price: v.price_override ?? dp.price ?? 0,
        };
        if (v.sku) vp.sku = v.sku;
        if (v.loyverse_id) vp.variant_id = v.loyverse_id;
        const attrVals: any[] = v.attributeValues ?? [];
        vp.option1_value = attrVals[0]?.value ?? v.sku ?? String(idx + 1);
        if (attrVals[1]) vp.option2_value = attrVals[1].value;
        if (attrVals[2]) vp.option3_value = attrVals[2].value;

        // Preserve existing stores data for matched variants
        if (v.loyverse_id) {
          const existingLoyVariant = (loyItem.variants ?? []).find((lv: any) => lv.variant_id === v.loyverse_id);
          if (existingLoyVariant?.stores) vp.stores = existingLoyVariant.stores;
        }
        return vp;
      });
    } else {
      // Simple product
      const vp: any = {
        default_pricing_type: 'FIXED',
        default_price: dp.price ?? 0,
      };
      if (dp.sku) vp.sku = dp.sku;
      if (dp.barcode) vp.barcode = dp.barcode;
      const firstVariant = dp.variants?.[0];
      if (firstVariant?.loyverse_id) {
        vp.variant_id = firstVariant.loyverse_id;
        const existingLoyVariant = (loyItem.variants ?? []).find((lv: any) => lv.variant_id === firstVariant.loyverse_id);
        if (existingLoyVariant?.stores) vp.stores = existingLoyVariant.stores;
      }
      payload.variants = [vp];
    }

    const result = await loyversePost(apiKey, '/items', payload);
    if (result.status >= 200 && result.status < 300) {
      // Map returned variant IDs back to dashboard
      const returnedVariants: any[] = result.body?.variants ?? [];
      for (const rv of returnedVariants) {
        if (!rv.variant_id) continue;
        // Try to match by existing loyverse_id first
        const existingMatch = (dp.variants ?? []).find((v: any) => v.loyverse_id === rv.variant_id);
        if (existingMatch) continue; // already mapped
        // Match by SKU
        if (rv.sku) {
          const skuMatch = (dp.variants ?? []).find((v: any) => v.sku && v.sku === rv.sku && !v.loyverse_id);
          if (skuMatch) {
            await ProductVariant.update({ loyverse_id: rv.variant_id }, { where: { id: skuMatch.id } });
          }
        }
      }
      console.log(`[inventorySync] pushed full product structure to Loyverse item ${loyProductId}`);
    } else {
      console.warn(`[inventorySync] Loyverse full product push failed (${result.status}):`, result.body);
      if (result.status === 404) {
        (product as any).loyverse_id = null;
        await product.save();
      }
    }
  } catch (err) {
    console.error('[inventorySync] pushFullProductToLoyverse error:', err);
  }
}
