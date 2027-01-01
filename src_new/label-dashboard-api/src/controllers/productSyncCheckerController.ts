/**
 * productSyncCheckerController.ts
 *
 * Returns a structured conflict report for all brands that have WooCommerce
 * or Loyverse sync enabled. Email sending is handled by the Lambda job.
 *
 * System endpoint: GET /api/system/product-sync-conflicts
 *
 * Conflict types checked:
 *   - Price: product-level and variant-level price conflicts
 *   - Inventory: stock quantity for simple AND variable products/variants
 *     (checked per variant at the configured sync location)
 *   - Missing: dashboard products/variants missing on external platform (orphaned IDs)
 *
 * Anything that could not be checked is reported in PlatformCheckResult.error, never skipped silently.
 */

import { Request, Response } from 'express';
import http from 'http';
import https from 'https';
import { URL } from 'url';
import crypto from 'crypto';
import { Op } from 'sequelize';
import {
  Brand,
  Location,
  Product,
  ProductVariant,
  ProductInventory,
  User,
} from '../models/index';
import { getBrandFrontendUrl } from '../utils/brandUtils';
import { getLockedProductIds } from '../utils/productUtils';

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

function wcRequest(
  urlStr: string,
  key: string,
  secret: string,
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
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
    const isHttps = parsed.protocol === 'https:';
    const transport = isHttps ? https : http;
    const isLocalDev = parsed.hostname === 'localhost'
      || /^127\./.test(parsed.hostname)
      || parsed.hostname.endsWith('.local');
    const options: any = {
      hostname: parsed.hostname,
      port: parsed.port || (isHttps ? 443 : 80),
      path: parsed.pathname + parsed.search,
      method: 'GET',
      headers: { ...extraHeaders, Accept: 'application/json' },
      timeout: 30000,
      ...(isHttps && isLocalDev ? { rejectUnauthorized: false } : {}),
    };

    const req = transport.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        let body: any = {};
        try { body = JSON.parse(data); } catch { body = {}; }
        resolve({ status: res.statusCode ?? 0, body });
      });
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('WC request timed out')); });
    req.on('error', reject);
    req.end();
  });
}

// Listings are cut off at these sizes. Beyond them, an item we did not see may still exist.
const MAX_WC_ITEMS = 2000;
const MAX_LOYVERSE_ITEMS = 5000;

async function fetchAllWcPages(baseUrl: string, key: string, secret: string): Promise<any[]> {
  const items: any[] = [];
  let page = 1;
  const perPage = 100;
  while (true) {
    const url = `${baseUrl}?per_page=${perPage}&page=${page}`;
    const result = await wcRequest(url, key, secret);
    if (result.status !== 200) {
      throw new Error(`WC API returned HTTP ${result.status}: ${JSON.stringify(result.body).slice(0, 200)}`);
    }
    // e.g. an HTML maintenance page. Treating it as an empty store would report every product as missing.
    if (!Array.isArray(result.body)) throw new Error('WC API returned an unexpected response');
    items.push(...result.body);
    if (result.body.length < perPage || items.length >= MAX_WC_ITEMS) break;
    page++;
  }
  return items;
}

async function fetchWcVariations(baseUrl: string, key: string, secret: string, wcProductId: number): Promise<any[]> {
  return fetchAllWcPages(`${baseUrl}/${wcProductId}/variations`, key, secret);
}

function loyverseRequest(
  apiKey: string,
  path: string,
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const LOYVERSE_API_BASE = 'https://api.loyverse.com/v1.0';
    const url = path.startsWith('http') ? path : `${LOYVERSE_API_BASE}${path}`;
    const parsed = new URL(url);
    const options: any = {
      hostname: parsed.hostname,
      port: parsed.port || 443,
      path: parsed.pathname + parsed.search,
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
      timeout: 15000,
    };

    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        let body: any = {};
        try { body = JSON.parse(data); } catch { body = {}; }
        resolve({ status: res.statusCode ?? 0, body });
      });
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('Loyverse request timed out')); });
    req.on('error', reject);
    req.end();
  });
}

async function fetchAllLoyversePages(apiKey: string, resource: string, key: string, maxItems: number): Promise<any[]> {
  const items: any[] = [];
  let cursor: string | null = null;
  while (true) {
    const path = `/${resource}?limit=250${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const result = await loyverseRequest(apiKey, path);
    if (result.status !== 200) {
      throw new Error(`Loyverse API returned HTTP ${result.status}: ${JSON.stringify(result.body).slice(0, 200)}`);
    }
    if (!Array.isArray(result.body?.[key])) throw new Error('Loyverse API returned an unexpected response');
    items.push(...result.body[key]);
    cursor = result.body.cursor ?? null;
    if (!cursor || items.length >= maxItems) break;
  }
  return items;
}

/** Returns stock by Loyverse variant_id for the brand's store. */
async function fetchLoyverseStock(apiKey: string, brandStoreId: string | null | undefined): Promise<Map<string, number>> {
  // Every item has a level per variant and store, so allow far more of them than items
  const levels = await fetchAllLoyversePages(apiKey, 'inventory', 'inventory_levels', MAX_LOYVERSE_ITEMS * 10);
  const storeIds = new Set(levels.map((l) => l.store_id));
  // loyverse_store_id is only saved by the connection test. Without it, a single store is unambiguous.
  const storeId = brandStoreId ?? (storeIds.size === 1 ? [...storeIds][0] : null);
  if (levels.length > 0 && !storeIds.has(storeId)) {
    throw new Error('could not tell which store to compare. Run the connection test in the Loyverse settings');
  }
  return new Map(
    levels
      .filter((l) => l.store_id === storeId && l.in_stock != null)
      .map((l): [string, number] => [l.variant_id, Math.round(l.in_stock)]),
  );
}

// ---------------------------------------------------------------------------
// Shopee HTTP signing helpers
// ---------------------------------------------------------------------------

function shopeeSign(partnerId: number, partnerKey: string, path: string, timestamp: number, accessToken: string, shopId: number): string {
  const base = `${partnerId}${path}${timestamp}${accessToken}${shopId}`;
  return crypto.createHmac('sha256', partnerKey).update(base).digest('hex');
}

function shopeeRequest(
  partnerId: number,
  partnerKey: string,
  accessToken: string,
  shopId: number,
  path: string,
  queryParams: Record<string, string | number> = {},
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const timestamp = Math.floor(Date.now() / 1000);
    const sign = shopeeSign(partnerId, partnerKey, path, timestamp, accessToken, shopId);
    const params = new URLSearchParams({
      partner_id: String(partnerId),
      timestamp: String(timestamp),
      access_token: accessToken,
      shop_id: String(shopId),
      sign,
      ...Object.fromEntries(Object.entries(queryParams).map(([k, v]) => [k, String(v)])),
    });
    const fullPath = `${path}?${params.toString()}`;
    const options: any = {
      hostname: 'partner.shopeemobile.com',
      port: 443,
      path: fullPath,
      method: 'GET',
      headers: { Accept: 'application/json' },
      timeout: 15000,
    };
    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', (chunk: any) => { data += chunk; });
      res.on('end', () => {
        let body: any = {};
        try { body = JSON.parse(data); } catch { body = {}; }
        resolve({ status: res.statusCode ?? 0, body });
      });
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('Shopee request timed out')); });
    req.on('error', reject);
    req.end();
  });
}

async function fetchAllShopeeItemIds(partnerId: number, partnerKey: string, accessToken: string, shopId: number): Promise<number[]> {
  const ids: number[] = [];
  let offset = 0;
  const pageSize = 100;
  while (true) {
    const result = await shopeeRequest(partnerId, partnerKey, accessToken, shopId, '/api/v2/product/get_item_list', {
      offset,
      page_size: pageSize,
      item_status: 'NORMAL',
    });
    if (result.status !== 200 || !result.body?.response?.item) break;
    const items: any[] = result.body.response.item;
    ids.push(...items.map((i: any) => i.item_id));
    if (!result.body.response.has_next_page || ids.length >= 5000) break;
    offset += pageSize;
  }
  return ids;
}

async function fetchShopeeItemDetails(partnerId: number, partnerKey: string, accessToken: string, shopId: number, itemIds: number[]): Promise<any[]> {
  const items: any[] = [];
  // Shopee allows up to 50 item_id per batch
  for (let i = 0; i < itemIds.length; i += 50) {
    const batch = itemIds.slice(i, i + 50);
    const result = await shopeeRequest(partnerId, partnerKey, accessToken, shopId, '/api/v2/product/get_item_base_info', {
      item_id_list: batch.join(','),
    });
    if (result.status === 200 && Array.isArray(result.body?.response?.item_list)) {
      items.push(...result.body.response.item_list);
    }
  }
  return items;
}

async function fetchShopeeModelList(partnerId: number, partnerKey: string, accessToken: string, shopId: number, itemId: number): Promise<any[]> {
  const result = await shopeeRequest(partnerId, partnerKey, accessToken, shopId, '/api/v2/product/get_model_list', { item_id: itemId });
  if (result.status === 200 && Array.isArray(result.body?.response?.model)) {
    return result.body.response.model;
  }
  return [];
}

// ---------------------------------------------------------------------------
// Field comparison helpers
// ---------------------------------------------------------------------------

function isEmpty(v: any): boolean {
  return v == null || v === '';
}

/** Returns true only when both sides have a non-empty value that differs. */
function fieldConflict(dashVal: any, extVal: any): boolean {
  if (isEmpty(dashVal) || isEmpty(extVal)) return false;
  return String(dashVal).trim() !== String(extVal).trim();
}

/** Products without their own sync location use the brand's default one, as the stock pushes do. */
async function getDefaultLocationId(brandId: number): Promise<number | null> {
  const location = await Location.findOne({ where: { brand_id: brandId, is_default: true }, attributes: ['id'] });
  return location?.id ?? null;
}

function normalizeWcStatus(dashStatus: string): string {
  return dashStatus === 'active' ? 'publish' : 'draft';
}


// ---------------------------------------------------------------------------
// Types — exported so the Lambda can type the API response
// ---------------------------------------------------------------------------

export interface ConflictingField {
  field: string;
  dashboard_value: string | null;
  external_value: string | null;
}

export interface ProductConflict {
  product_id: number;
  product_name: string;
  external_id: string | number;
  conflicting_fields: ConflictingField[];
}

export interface InventoryConflict {
  product_id: number;
  product_name: string;
  variant_id: number | null;
  variant_label: string | null;
  dashboard_qty: number;
  external_qty: number;
}

export interface PlatformCheckResult {
  platform: 'woocommerce' | 'loyverse' | 'shopee';
  total_checked: number;
  error: string | null;
  product_conflicts: ProductConflict[];
  inventory_conflicts: InventoryConflict[];
  /** Out-of-sync conflicts for products that are locked (over plan limit). Detected but not synced. */
  locked_product_conflicts: ProductConflict[];
  locked_inventory_conflicts: InventoryConflict[];
}

export interface BrandConflictReport {
  brand_id: number;
  brand_name: string;
  logo_url: string | null;
  brand_color: string | null;
  dashboard_url: string;
  admin_emails: string[];
  has_conflicts: boolean;
  platforms: PlatformCheckResult[];
}

export interface SyncConflictsResponse {
  checked_at: string;
  duration_ms: number;
  brands: BrandConflictReport[];
}

// ---------------------------------------------------------------------------
// WooCommerce brand check
// ---------------------------------------------------------------------------

async function checkBrandWooCommerce(brand: any): Promise<PlatformCheckResult> {
  const result: PlatformCheckResult = {
    platform: 'woocommerce',
    total_checked: 0,
    error: null,
    product_conflicts: [],
    inventory_conflicts: [],
    locked_product_conflicts: [],
    locked_inventory_conflicts: [],
  };

  const products = await Product.findAll({
    where: {
      brand_id: brand.id,
      sync_to_woocommerce: true,
      woocommerce_id: { [Op.not]: null },
      status: 'active',
    },
    include: [
      {
        model: ProductVariant,
        as: 'variants',
        required: false,
        where: { woocommerce_id: { [Op.not]: null }, status: 'active' },
        attributes: ['id', 'sku', 'price_override', 'woocommerce_id'],
      },
    ],
    attributes: [
      'id', 'name', 'price', 'status',
      'woocommerce_id', 'track_inventory', 'woocommerce_inventory_location_id',
      'has_variants',
      'woocommerce_shipping_class', 'woocommerce_original_price',
    ],
  });

  if (products.length === 0) return result;

  const wcBaseUrl = `${(brand.woocommerce_url as string).replace(/\/$/, '')}/wp-json/wc/v3/products`;
  let wcProducts: any[];
  try {
    wcProducts = await fetchAllWcPages(
      wcBaseUrl,
      brand.woocommerce_consumer_key,
      brand.woocommerce_consumer_secret,
    );
  } catch (err: any) {
    result.error = `Could not reach WooCommerce: ${err.message}`;
    console.error(`[product-sync-checker] WC fetch failed for brand ${brand.id}:`, err.message);
    return result;
  }

  const wcById = new Map<number, any>(wcProducts.map((p) => [p.id, p]));
  const defaultLocationId = await getDefaultLocationId(brand.id);
  const uncheckedVariants: string[] = [];

  for (const dp of products) {
    const wcp = wcById.get(dp.woocommerce_id!);
    if (!wcp) {
      if (wcProducts.length < MAX_WC_ITEMS) {
        result.product_conflicts.push({
          product_id: dp.id,
          product_name: dp.name,
          external_id: dp.woocommerce_id!,
          conflicting_fields: [{ field: 'product', dashboard_value: 'exists', external_value: 'missing on WooCommerce' }],
        });
      }
      continue;
    }

    result.total_checked++;
    const syncLocationId = (dp as any).woocommerce_inventory_location_id ?? defaultLocationId;

    // --- Product-level conflicts (all product types) ---
    const productConflicts: ConflictingField[] = [];

    // Status — draft products are unpurchasable on WC
    const dpStatusWc = normalizeWcStatus(dp.status);
    if (fieldConflict(dpStatusWc, wcp.status)) {
      productConflicts.push({ field: 'status', dashboard_value: dpStatusWc, external_value: wcp.status });
    }

    // Shipping class — affects shipping rate at checkout
    const dpShipping = (dp as any).woocommerce_shipping_class ?? null;
    const wcShipping = wcp.shipping_class || null;
    if (fieldConflict(dpShipping, wcShipping)) {
      productConflicts.push({ field: 'shipping_class', dashboard_value: dpShipping, external_value: wcShipping });
    }

    // Original price (sale pricing) — affects what customer pays
    const dpOriginal = (dp as any).woocommerce_original_price != null
      ? parseFloat(String((dp as any).woocommerce_original_price)).toFixed(2)
      : null;
    const wcSalePrice = wcp.sale_price ? parseFloat(wcp.sale_price).toFixed(2) : null;
    const wcOriginalInSale = wcSalePrice ? (wcp.regular_price ? parseFloat(wcp.regular_price).toFixed(2) : null) : null;
    if (fieldConflict(dpOriginal, wcOriginalInSale)) {
      productConflicts.push({ field: 'original_price', dashboard_value: dpOriginal, external_value: wcOriginalInSale });
    }

    if (productConflicts.length > 0) {
      result.product_conflicts.push({
        product_id: dp.id,
        product_name: dp.name,
        external_id: dp.woocommerce_id!,
        conflicting_fields: productConflicts,
      });
    }

    // --- Price conflict (simple / non-variant products) ---
    if (!dp.has_variants) {
      const dpPrice = dp.price != null ? parseFloat(String(dp.price)).toFixed(2) : null;
      const rawWcPrice = wcp.sale_price || wcp.regular_price || wcp.price;
      const wcPrice = rawWcPrice ? parseFloat(rawWcPrice).toFixed(2) : null;
      if (fieldConflict(dpPrice, wcPrice)) {
        result.product_conflicts.push({
          product_id: dp.id,
          product_name: dp.name,
          external_id: dp.woocommerce_id!,
          conflicting_fields: [{ field: 'price', dashboard_value: dpPrice, external_value: wcPrice }],
        });
      }
    }

    // --- manage_stock conflict (simple products only) ---
    if (!dp.has_variants && wcp.type !== 'variable') {
      const dpManageStock = dp.track_inventory === true;
      const wcManageStock = wcp.manage_stock === true;
      if (dpManageStock !== wcManageStock) {
        result.product_conflicts.push({
          product_id: dp.id,
          product_name: dp.name,
          external_id: dp.woocommerce_id!,
          conflicting_fields: [{ field: 'manage_stock', dashboard_value: String(dpManageStock), external_value: String(wcManageStock) }],
        });
      }
    }

    // --- Variable product: variant price conflicts + variant existence ---
    if (dp.has_variants) {
      const variants: any[] = (dp as any).variants ?? [];
      if (variants.length === 0) continue;

      let wcVariations: any[];
      try {
        wcVariations = await fetchWcVariations(
          wcBaseUrl, brand.woocommerce_consumer_key, brand.woocommerce_consumer_secret, dp.woocommerce_id!,
        );
      } catch (err: any) {
        console.error(`[product-sync-checker] WC variations fetch failed for product ${dp.id}:`, err.message);
        uncheckedVariants.push(dp.name);
        continue;
      }

      const wcVarById = new Map<number, any>(wcVariations.map((v) => [v.id, v]));

      for (const variant of variants) {
        if (!variant.woocommerce_id) continue;
        const wcVar = wcVarById.get(variant.woocommerce_id);

        // Variant missing on WC
        if (!wcVar) {
          result.product_conflicts.push({
            product_id: dp.id,
            product_name: `${dp.name} — ${variant.sku ?? `Variant #${variant.id}`}`,
            external_id: variant.woocommerce_id,
            conflicting_fields: [{ field: 'variant', dashboard_value: 'exists', external_value: 'missing on WooCommerce' }],
          });
          continue;
        }

        // Variant price conflict
        const variantEffectivePrice = variant.price_override != null ? variant.price_override : dp.price;
        const variantDashPrice = variantEffectivePrice != null
          ? parseFloat(String(variantEffectivePrice)).toFixed(2)
          : null;
        const rawWcVarPrice = wcVar.sale_price || wcVar.regular_price || wcVar.price;
        const variantWcPrice = rawWcVarPrice ? parseFloat(rawWcVarPrice).toFixed(2) : null;
        if (fieldConflict(variantDashPrice, variantWcPrice)) {
          result.product_conflicts.push({
            product_id: dp.id,
            product_name: `${dp.name} — ${variant.sku ?? `Variant #${variant.id}`}`,
            external_id: variant.woocommerce_id,
            conflicting_fields: [{ field: 'price', dashboard_value: variantDashPrice, external_value: variantWcPrice }],
          });
        }

        // Variant inventory conflict
        if (!dp.track_inventory || syncLocationId == null) continue;
        if (wcVar.manage_stock !== true || wcVar.stock_quantity == null) continue;

        const invRow = await ProductInventory.findOne({
          where: { product_id: dp.id, location_id: syncLocationId, variant_id: variant.id },
          attributes: ['quantity'],
        });
        const dashQty = invRow?.quantity ?? 0;
        const wcQty = wcVar.stock_quantity as number;
        if (dashQty !== wcQty) {
          result.inventory_conflicts.push({
            product_id: dp.id, product_name: dp.name,
            variant_id: variant.id,
            variant_label: variant.sku ?? `Variant #${variant.id}`,
            dashboard_qty: dashQty, external_qty: wcQty,
          });
        }
      }
      continue; // skip simple-product inventory block below
    }

    // --- Simple product inventory ---
    if (!dp.track_inventory || syncLocationId == null) continue;
    if (wcp.manage_stock === true && wcp.stock_quantity != null) {
      const invRow = await ProductInventory.findOne({
        where: { product_id: dp.id, location_id: syncLocationId, variant_id: null },
        attributes: ['quantity'],
      });
      const dashQty = invRow?.quantity ?? 0;
      const wcQty = wcp.stock_quantity as number;
      if (dashQty !== wcQty) {
        result.inventory_conflicts.push({
          product_id: dp.id, product_name: dp.name,
          variant_id: null, variant_label: null,
          dashboard_qty: dashQty, external_qty: wcQty,
        });
      }
    }
  }

  if (uncheckedVariants.length > 0) {
    result.error = `Could not check the variants of: ${uncheckedVariants.join(', ')}`;
  }

  // Separate locked-product conflicts so callers can display them distinctly
  const lockedIds = await getLockedProductIds(brand.id);
  if (lockedIds.size > 0) {
    const lockedPc: typeof result.product_conflicts = [];
    const activePc: typeof result.product_conflicts = [];
    for (const c of result.product_conflicts) {
      (lockedIds.has(c.product_id) ? lockedPc : activePc).push(c);
    }
    const lockedIc: typeof result.inventory_conflicts = [];
    const activeIc: typeof result.inventory_conflicts = [];
    for (const c of result.inventory_conflicts) {
      (lockedIds.has(c.product_id) ? lockedIc : activeIc).push(c);
    }
    result.product_conflicts = activePc;
    result.inventory_conflicts = activeIc;
    result.locked_product_conflicts = lockedPc;
    result.locked_inventory_conflicts = lockedIc;
  }

  return result;
}

// ---------------------------------------------------------------------------
// Loyverse brand check
// ---------------------------------------------------------------------------

async function checkBrandLoyverse(brand: any): Promise<PlatformCheckResult> {
  const result: PlatformCheckResult = {
    platform: 'loyverse',
    total_checked: 0,
    error: null,
    product_conflicts: [],
    inventory_conflicts: [],
    locked_product_conflicts: [],
    locked_inventory_conflicts: [],
  };

  const products = await Product.findAll({
    where: {
      brand_id: brand.id,
      sync_to_loyverse: true,
      loyverse_id: { [Op.not]: null },
      status: 'active',
    },
    include: [
      {
        model: ProductVariant,
        as: 'variants',
        required: false,
        where: { loyverse_id: { [Op.not]: null }, status: 'active' },
        attributes: ['id', 'sku', 'price_override', 'loyverse_id'],
      },
    ],
    attributes: [
      'id', 'name', 'price', 'barcode',
      'loyverse_id', 'track_inventory', 'loyverse_inventory_location_id',
      'has_variants',
    ],
  });

  if (products.length === 0) return result;

  let loyverseItems: any[];
  try {
    loyverseItems = await fetchAllLoyversePages(brand.loyverse_api_key, 'items', 'items', MAX_LOYVERSE_ITEMS);
  } catch (err: any) {
    result.error = `Could not reach Loyverse: ${err.message}`;
    console.error(`[product-sync-checker] Loyverse fetch failed for brand ${brand.id}:`, err.message);
    return result;
  }

  const loyById = new Map<string, any>(loyverseItems.map((i) => [i.id, i]));
  const defaultLocationId = await getDefaultLocationId(brand.id);

  let loyStock = new Map<string, number>();
  if (products.some((p) => p.track_inventory)) {
    try {
      loyStock = await fetchLoyverseStock(brand.loyverse_api_key, brand.loyverse_store_id);
    } catch (err: any) {
      result.error = `Could not check Loyverse stock: ${err.message}`;
      console.error(`[product-sync-checker] Loyverse stock fetch failed for brand ${brand.id}:`, err.message);
    }
  }

  for (const dp of products) {
    const loy = loyById.get(dp.loyverse_id!);
    if (!loy) {
      if (loyverseItems.length < MAX_LOYVERSE_ITEMS) {
        result.product_conflicts.push({
          product_id: dp.id,
          product_name: dp.name,
          external_id: dp.loyverse_id!,
          conflicting_fields: [{ field: 'product', dashboard_value: 'exists', external_value: 'missing on Loyverse' }],
        });
      }
      continue;
    }

    result.total_checked++;
    const syncLocationId = (dp as any).loyverse_inventory_location_id ?? defaultLocationId;

    // Key by variant_id (the UUID field Loyverse uses) with id as fallback
    const loyVariantsById = new Map<string, any>(
      Array.isArray(loy.variants) ? loy.variants.map((v: any) => [v.variant_id ?? v.id, v]) : [],
    );

    // --- Price conflict (simple / non-variant products) ---
    if (!dp.has_variants) {
      const loyDefaultVariant = Array.isArray(loy.variants) ? loy.variants[0] : null;
      if (loyDefaultVariant) {
        const loyPrice = loyDefaultVariant.default_price != null
          ? parseFloat(String(loyDefaultVariant.default_price)).toFixed(2)
          : null;
        const dpPrice = dp.price != null ? parseFloat(String(dp.price)).toFixed(2) : null;
        if (fieldConflict(dpPrice, loyPrice)) {
          result.product_conflicts.push({
            product_id: dp.id,
            product_name: dp.name,
            external_id: dp.loyverse_id!,
            conflicting_fields: [{ field: 'price', dashboard_value: dpPrice, external_value: loyPrice }],
          });
        }
      }
    }

    // --- Barcode conflict (simple products only) ---
    if (!dp.has_variants) {
      const loyStubVariant = Array.isArray(loy.variants) ? loy.variants.find((v: any) => !v.option1_value) : null;
      if (loyStubVariant) {
        const dpBarcode = (dp as any).barcode ?? null;
        const loyBarcode = loyStubVariant.barcode ?? null;
        if (fieldConflict(dpBarcode, loyBarcode)) {
          result.product_conflicts.push({
            product_id: dp.id,
            product_name: dp.name,
            external_id: dp.loyverse_id!,
            conflicting_fields: [{ field: 'barcode', dashboard_value: dpBarcode, external_value: loyBarcode }],
          });
        }
      }
    }

    // --- Track stock conflict ---
    const dpTrackStock = dp.track_inventory === true;
    const loyTrackStock = loy.track_stock === true;
    if (dpTrackStock !== loyTrackStock) {
      result.product_conflicts.push({
        product_id: dp.id,
        product_name: dp.name,
        external_id: dp.loyverse_id!,
        conflicting_fields: [{ field: 'track_stock', dashboard_value: String(dpTrackStock), external_value: String(loyTrackStock) }],
      });
    }

    // --- Variable product: variant price conflicts + variant existence ---
    if (dp.has_variants) {
      const variants: any[] = (dp as any).variants ?? [];
      for (const variant of variants) {
        if (!variant.loyverse_id) continue;
        const loyVariantObj = loyVariantsById.get(variant.loyverse_id);

        // Variant missing on Loyverse
        if (!loyVariantObj) {
          result.product_conflicts.push({
            product_id: dp.id,
            product_name: `${dp.name} — ${variant.sku ?? `Variant #${variant.id}`}`,
            external_id: variant.loyverse_id,
            conflicting_fields: [{ field: 'variant', dashboard_value: 'exists', external_value: 'missing on Loyverse' }],
          });
          continue;
        }

        // Variant price conflict
        const variantEffectivePrice = variant.price_override != null ? variant.price_override : dp.price;
        const variantDashPrice = variantEffectivePrice != null
          ? parseFloat(String(variantEffectivePrice)).toFixed(2)
          : null;
        const loyVariantPrice = loyVariantObj.default_price != null
          ? parseFloat(String(loyVariantObj.default_price)).toFixed(2)
          : null;
        if (fieldConflict(variantDashPrice, loyVariantPrice)) {
          result.product_conflicts.push({
            product_id: dp.id,
            product_name: `${dp.name} — ${variant.sku ?? `Variant #${variant.id}`}`,
            external_id: variant.loyverse_id,
            conflicting_fields: [{ field: 'price', dashboard_value: variantDashPrice, external_value: loyVariantPrice }],
          });
        }
      }
    }

    if (!dp.track_inventory || syncLocationId == null) continue;

    if (!dp.has_variants) {
      // Simple product — one Loyverse variant
      const loyVariant = Array.isArray(loy.variants) ? loy.variants[0] : null;
      if (!loyVariant) continue;
      const loyQty = loyStock.get(loyVariant.variant_id ?? loyVariant.id);
      if (loyQty == null) continue;

      const invRow = await ProductInventory.findOne({
        where: { product_id: dp.id, location_id: syncLocationId, variant_id: null },
        attributes: ['quantity'],
      });
      const dashQty = invRow?.quantity ?? 0;
      if (dashQty !== loyQty) {
        result.inventory_conflicts.push({
          product_id: dp.id, product_name: dp.name,
          variant_id: null, variant_label: null,
          dashboard_qty: dashQty, external_qty: loyQty,
        });
      }
    } else {
      // Variable product — check each variant
      const variants: any[] = (dp as any).variants ?? [];
      if (variants.length === 0) continue;

      for (const variant of variants) {
        if (!variant.loyverse_id) continue;
        const loyQty = loyStock.get(variant.loyverse_id);
        if (loyQty == null) continue;

        const invRow = await ProductInventory.findOne({
          where: { product_id: dp.id, location_id: syncLocationId, variant_id: variant.id },
          attributes: ['quantity'],
        });
        const dashQty = invRow?.quantity ?? 0;
        if (dashQty !== loyQty) {
          result.inventory_conflicts.push({
            product_id: dp.id, product_name: dp.name,
            variant_id: variant.id,
            variant_label: variant.sku ?? `Variant #${variant.id}`,
            dashboard_qty: dashQty, external_qty: loyQty,
          });
        }
      }
    }
  }

  // Separate locked-product conflicts
  const lockedIds = await getLockedProductIds(brand.id);
  if (lockedIds.size > 0) {
    const lockedPc: typeof result.product_conflicts = [];
    const activePc: typeof result.product_conflicts = [];
    for (const c of result.product_conflicts) {
      (lockedIds.has(c.product_id) ? lockedPc : activePc).push(c);
    }
    const lockedIc: typeof result.inventory_conflicts = [];
    const activeIc: typeof result.inventory_conflicts = [];
    for (const c of result.inventory_conflicts) {
      (lockedIds.has(c.product_id) ? lockedIc : activeIc).push(c);
    }
    result.product_conflicts = activePc;
    result.inventory_conflicts = activeIc;
    result.locked_product_conflicts = lockedPc;
    result.locked_inventory_conflicts = lockedIc;
  }

  return result;
}

// ---------------------------------------------------------------------------
// Shopee brand check
// ---------------------------------------------------------------------------

async function checkBrandShopee(brand: any): Promise<PlatformCheckResult> {
  const result: PlatformCheckResult = {
    platform: 'shopee',
    total_checked: 0,
    error: null,
    product_conflicts: [],
    inventory_conflicts: [],
    locked_product_conflicts: [],
    locked_inventory_conflicts: [],
  };

  const products = await Product.findAll({
    where: {
      brand_id: brand.id,
      sync_to_shopee: true,
      shopee_id: { [Op.not]: null },
      status: 'active',
    },
    include: [
      {
        model: ProductVariant,
        as: 'variants',
        required: false,
        where: { status: 'active' },
        attributes: ['id', 'sku', 'shopee_model_id'],
      },
    ],
    attributes: [
      'id', 'name', 'sku', 'price', 'status', 'description',
      'shopee_id', 'track_inventory', 'shopee_inventory_location_id',
      'has_variants', 'weight',
    ],
  });

  if (products.length === 0) return result;

  // Fetch all Shopee items for this shop
  const { shopee_partner_id, shopee_partner_key, shopee_access_token, shopee_shop_id } = brand;
  let shopeeItems: any[];
  try {
    const itemIds = await fetchAllShopeeItemIds(shopee_partner_id, shopee_partner_key, shopee_access_token, shopee_shop_id);
    shopeeItems = await fetchShopeeItemDetails(shopee_partner_id, shopee_partner_key, shopee_access_token, shopee_shop_id, itemIds);
  } catch (err: any) {
    result.error = `Could not reach Shopee: ${err.message}`;
    console.error(`[product-sync-checker] Shopee fetch failed for brand ${brand.id}:`, err.message);
    return result;
  }

  const shopeeById = new Map<number, any>(shopeeItems.map((i) => [i.item_id, i]));

  for (const dp of products) {
    const sp = shopeeById.get(dp.shopee_id!);
    if (!sp) continue;

    result.total_checked++;

    const conflicting: ConflictingField[] = [];

    // Name
    if (fieldConflict(dp.name, sp.item_name)) {
      conflicting.push({ field: 'name', dashboard_value: dp.name, external_value: sp.item_name });
    }

    // Description
    if (fieldConflict(dp.description, sp.description)) {
      conflicting.push({ field: 'description', dashboard_value: (dp.description ?? '').slice(0, 120), external_value: (sp.description ?? '').slice(0, 120) });
    }

    // Price — simple products: price_info[0].original_price; variable: skip (per-model)
    if (!dp.has_variants && Array.isArray(sp.price_info) && sp.price_info[0]?.original_price != null) {
      const dpPrice = dp.price != null ? parseFloat(String(dp.price)).toFixed(2) : null;
      const spPrice = parseFloat(String(sp.price_info[0].original_price)).toFixed(2);
      if (fieldConflict(dpPrice, spPrice)) {
        conflicting.push({ field: 'price', dashboard_value: dpPrice, external_value: spPrice });
      }
    }

    // Status: Shopee item_status = NORMAL | UNLIST | BANNED | DELETED
    const spNormal = sp.item_status === 'NORMAL';
    const dpActive = dp.status === 'active';
    if (spNormal !== dpActive) {
      conflicting.push({
        field: 'status',
        dashboard_value: dp.status,
        external_value: sp.item_status,
      });
    }

    // Weight (kg) — Shopee stores in kg
    if (sp.weight != null && dp.weight != null) {
      const dpW = parseFloat(String(dp.weight)).toFixed(3);
      const spW = parseFloat(String(sp.weight)).toFixed(3);
      if (fieldConflict(dpW, spW)) {
        conflicting.push({ field: 'weight_kg', dashboard_value: dpW, external_value: spW });
      }
    }

    if (conflicting.length > 0) {
      result.product_conflicts.push({
        product_id: dp.id,
        product_name: dp.name,
        external_id: dp.shopee_id!,
        conflicting_fields: conflicting,
      });
    }

    if (!dp.track_inventory || dp.shopee_inventory_location_id == null) continue;

    if (!dp.has_variants) {
      // Simple product — stock_info_v2.seller_stock[0].stock
      const stock = sp.stock_info_v2?.seller_stock?.[0]?.stock;
      if (stock != null) {
        const invRow = await ProductInventory.findOne({
          where: { product_id: dp.id, location_id: dp.shopee_inventory_location_id, variant_id: null },
          attributes: ['quantity'],
        });
        const dashQty = invRow?.quantity ?? 0;
        if (dashQty !== stock) {
          result.inventory_conflicts.push({
            product_id: dp.id, product_name: dp.name,
            variant_id: null, variant_label: null,
            dashboard_qty: dashQty, external_qty: stock,
          });
        }
      }
    } else {
      // Variable product — fetch models
      const variants: any[] = (dp as any).variants ?? [];
      if (variants.length === 0) continue;

      let models: any[];
      try {
        models = await fetchShopeeModelList(shopee_partner_id, shopee_partner_key, shopee_access_token, shopee_shop_id, dp.shopee_id!);
      } catch {
        continue;
      }

      const modelById = new Map<number, any>(models.map((m) => [m.model_id, m]));

      for (const variant of variants) {
        if (!variant.shopee_model_id) continue;
        const model = modelById.get(variant.shopee_model_id);
        if (!model) continue;
        const stock = model.stock_info_v2?.seller_stock?.[0]?.stock;
        if (stock == null) continue;

        const invRow = await ProductInventory.findOne({
          where: { product_id: dp.id, location_id: dp.shopee_inventory_location_id, variant_id: variant.id },
          attributes: ['quantity'],
        });
        const dashQty = invRow?.quantity ?? 0;
        if (dashQty !== stock) {
          result.inventory_conflicts.push({
            product_id: dp.id, product_name: dp.name,
            variant_id: variant.id,
            variant_label: variant.sku ?? `Variant #${variant.id}`,
            dashboard_qty: dashQty, external_qty: stock,
          });
        }
      }
    }
  }

  // Separate locked-product conflicts
  const lockedIds = await getLockedProductIds(brand.id);
  if (lockedIds.size > 0) {
    result.locked_product_conflicts = result.product_conflicts.filter((c) => lockedIds.has(c.product_id));
    result.product_conflicts = result.product_conflicts.filter((c) => !lockedIds.has(c.product_id));
    result.locked_inventory_conflicts = result.inventory_conflicts.filter((c) => lockedIds.has(c.product_id));
    result.inventory_conflicts = result.inventory_conflicts.filter((c) => !lockedIds.has(c.product_id));
  }

  return result;
}

// ---------------------------------------------------------------------------
// System endpoint handler — returns structured conflict data, no email sending
// ---------------------------------------------------------------------------

export const getProductSyncConflicts = async (req: Request, res: Response): Promise<void> => {
  const startedAt = Date.now();

  try {
    const brands = await Brand.findAll({
      where: {
        [Op.or]: [
          { woocommerce_enabled: true },
          { loyverse_enabled: true },
          { shopee_enabled: true },
        ],
      },
      attributes: [
        'id', 'brand_name', 'logo_url', 'brand_color',
        'woocommerce_enabled', 'woocommerce_url',
        'woocommerce_consumer_key', 'woocommerce_consumer_secret',
        'loyverse_enabled', 'loyverse_api_key', 'loyverse_store_id',
        'shopee_enabled', 'shopee_partner_id', 'shopee_partner_key', 'shopee_access_token', 'shopee_shop_id',
      ],
    });

    console.log(`[product-sync-checker] Checking ${brands.length} brand(s)…`);

    const reports: BrandConflictReport[] = [];

    for (const brand of brands) {
      const platforms: PlatformCheckResult[] = [];

      if (
        brand.woocommerce_enabled &&
        brand.woocommerce_url &&
        brand.woocommerce_consumer_key &&
        brand.woocommerce_consumer_secret
      ) {
        const r = await checkBrandWooCommerce(brand);
        platforms.push(r);
      }

      if (brand.loyverse_enabled && brand.loyverse_api_key) {
        const r = await checkBrandLoyverse(brand);
        platforms.push(r);
      }

      if (
        brand.shopee_enabled &&
        brand.shopee_partner_id &&
        brand.shopee_partner_key &&
        brand.shopee_access_token &&
        brand.shopee_shop_id
      ) {
        const r = await checkBrandShopee(brand);
        platforms.push(r);
      }

      const hasConflicts = platforms.some(
        (p) =>
          p.product_conflicts.length > 0 ||
          p.inventory_conflicts.length > 0 ||
          p.locked_product_conflicts.length > 0 ||
          p.locked_inventory_conflicts.length > 0,
      );

      // Fetch admin emails
      const adminUsers = await User.findAll({
        where: { brand_id: brand.id, is_admin: true },
        attributes: ['email_address'],
      });
      const adminEmails = adminUsers
        .map((u: any) => u.email_address as string)
        .filter(Boolean);

      // Resolve dashboard URL (best-effort)
      let dashboardUrl = '';
      try {
        dashboardUrl = await getBrandFrontendUrl(brand.id);
      } catch {
        dashboardUrl = process.env.FRONTEND_URL ?? '';
      }

      reports.push({
        brand_id: brand.id,
        brand_name: brand.brand_name,
        logo_url: brand.logo_url ?? null,
        brand_color: brand.brand_color ?? null,
        dashboard_url: dashboardUrl,
        admin_emails: adminEmails,
        has_conflicts: hasConflicts,
        platforms,
      });
    }

    const response: SyncConflictsResponse = {
      checked_at: new Date().toISOString(),
      duration_ms: Date.now() - startedAt,
      brands: reports,
    };

    console.log(`[product-sync-checker] Done in ${response.duration_ms}ms. Brands with conflicts: ${reports.filter((r) => r.has_conflicts).length}/${brands.length}`);

    res.json(response);
  } catch (err: any) {
    console.error('[product-sync-checker] Fatal error:', err);
    res.status(500).json({ error: err.message ?? 'Internal error' });
  }
};
