/**
 * shopeeSyncController.ts
 *
 * Bidirectional product sync between the dashboard and a Shopee shop.
 * Uses Shopee Open Platform API v2 with HMAC-SHA256 request signing.
 */

import { Request, Response } from 'express';
import https from 'https';
import http from 'http';
import { URL } from 'url';
import crypto from 'crypto';
import { Op } from 'sequelize';
import {
  Brand,
  Product,
  ProductInventory,
  ProductImage,
} from '../models/index';
import { excludeLockedFromPreview, getUnsyncableProductIds } from '../utils/productUtils';

interface AuthRequest extends Request {
  user: { id: number; brand_id: number; is_admin: boolean };
}

const SHOPEE_API_BASE = 'https://partner.shopeemobile.com';
const SHOPEE_PAGE_SIZE = 100;
const SHOPEE_MAX_ITEMS = 5000;

// ---------------------------------------------------------------------------
// HMAC signing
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
  // Public auth endpoints do not include access_token or shop_id
  const baseString = `${partnerId}${apiPath}${timestamp}`;
  return crypto.createHmac('sha256', partnerKey).update(baseString).digest('hex');
}

// ---------------------------------------------------------------------------
// Token refresh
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
    console.warn('[shopeeSync] token refresh failed:', result.body);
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
// Generic Shopee API request helper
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

  // Refresh if token is expired or close to expiry (within 5 minutes)
  const expiresAt = (brand as any).shopee_access_token_expires_at as number | null;
  if (expiresAt && Math.floor(Date.now() / 1000) > expiresAt - 300) {
    const refreshed = await refreshShopeeAccessToken(brand);
    if (refreshed) {
      // Reload brand to get fresh token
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
// Fetch all Shopee items using offset pagination
// ---------------------------------------------------------------------------

async function fetchAllShopeeItems(brand: InstanceType<typeof Brand>): Promise<{ items: any[]; truncated: boolean }> {
  const collected: any[] = [];
  let offset = 0;

  while (true) {
    const listResult = await shopeeRequest(
      brand, 'GET', '/api/v2/product/get_item_list',
      undefined,
      {
        offset: String(offset),
        page_size: String(SHOPEE_PAGE_SIZE),
        item_status: 'NORMAL',
      },
    );

    if (listResult.status !== 200 || listResult.body.error) {
      console.warn('[shopeeSync] get_item_list error:', listResult.body);
      break;
    }

    const itemIds: number[] = (listResult.body.response?.item ?? []).map((i: any) => i.item_id);
    if (itemIds.length === 0) break;

    // Fetch base info in batches of 50
    for (let i = 0; i < itemIds.length; i += 50) {
      const batch = itemIds.slice(i, i + 50);
      const infoResult = await shopeeRequest(
        brand, 'GET', '/api/v2/product/get_item_base_info',
        undefined,
        { item_id_list: batch.join(',') },
      );

      if (infoResult.status === 200 && !infoResult.body.error) {
        const items = infoResult.body.response?.item_list ?? [];
        collected.push(...items);
      } else {
        console.warn('[shopeeSync] get_item_base_info error for batch:', infoResult.body);
      }
    }

    const hasNext: boolean = listResult.body.response?.has_next_page ?? false;
    if (!hasNext || collected.length >= SHOPEE_MAX_ITEMS) {
      return { items: collected, truncated: collected.length >= SHOPEE_MAX_ITEMS };
    }

    offset = listResult.body.response?.next_offset ?? (offset + SHOPEE_PAGE_SIZE);
  }

  return { items: collected, truncated: false };
}

// ---------------------------------------------------------------------------
// Upload images to Shopee media space
// ---------------------------------------------------------------------------

async function downloadImageBytes(imageUrl: string): Promise<{ buffer: Buffer; contentType: string } | null> {
  return new Promise((resolve) => {
    const fetchImage = (url: string, redirects = 0): void => {
      if (redirects > 5) { resolve(null); return; }
      let parsed: URL;
      try { parsed = new URL(url); } catch { resolve(null); return; }
      const isHttps = parsed.protocol === 'https:';
      const transport = isHttps ? https : http;
      const req = transport.request({
        hostname: parsed.hostname,
        port: parsed.port || (isHttps ? 443 : 80),
        path: parsed.pathname + parsed.search,
        method: 'GET',
        headers: { Accept: 'image/*,*/*' },
        timeout: 20000,
      }, (res) => {
        if ([301, 302, 307, 308].includes(res.statusCode ?? 0) && res.headers.location) {
          res.resume();
          try { fetchImage(new URL(res.headers.location, url).href, redirects + 1); } catch { resolve(null); }
          return;
        }
        if ((res.statusCode ?? 0) < 200 || (res.statusCode ?? 0) >= 300) { res.resume(); resolve(null); return; }
        const contentType = res.headers['content-type']?.split(';')[0]?.trim() || 'image/jpeg';
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        res.on('end', () => resolve({ buffer: Buffer.concat(chunks), contentType }));
        res.on('error', () => resolve(null));
      });
      req.on('timeout', () => { req.destroy(); resolve(null); });
      req.on('error', () => resolve(null));
      req.end();
    };
    fetchImage(imageUrl);
  });
}

async function uploadImagesToShopeeMediaSpace(
  brand: InstanceType<typeof Brand>,
  imageUrls: string[],
): Promise<string[]> {
  const imageIds: string[] = [];

  for (const imageUrl of imageUrls) {
    try {
      const downloaded = await downloadImageBytes(imageUrl);
      if (!downloaded) continue;

      const { buffer, contentType } = downloaded;
      const partnerId = (brand as any).shopee_partner_id as number;
      const partnerKey = (brand as any).shopee_partner_key as string;
      const shopId = (brand as any).shopee_shop_id as number;
      const accessToken = ((brand as any).shopee_access_token as string) || '';

      const apiPath = '/api/v2/media_space/upload_image';
      const timestamp = Math.floor(Date.now() / 1000);
      const sign = buildShopeeSign(partnerId, apiPath, timestamp, accessToken, shopId, partnerKey);

      // Build multipart/form-data manually
      const boundary = `----shopee_boundary_${Date.now()}`;
      const ext = contentType === 'image/png' ? '.png' : contentType === 'image/webp' ? '.webp' : '.jpg';
      const filename = `image${ext}`;
      const header = Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`
      );
      const footer = Buffer.from(`\r\n--${boundary}--\r\n`);
      const multipartBody = Buffer.concat([header, buffer, footer]);

      const qs = new URLSearchParams({
        partner_id: String(partnerId),
        timestamp: String(timestamp),
        sign,
        access_token: accessToken,
        shop_id: String(shopId),
      });

      const result = await new Promise<{ status: number; body: any }>((resolve, reject) => {
        const req = https.request({
          hostname: 'partner.shopeemobile.com',
          port: 443,
          path: `${apiPath}?${qs.toString()}`,
          method: 'POST',
          headers: {
            'Content-Type': `multipart/form-data; boundary=${boundary}`,
            'Content-Length': multipartBody.length,
          },
          timeout: 30000,
        }, (res) => {
          let data = '';
          res.on('data', (chunk) => { data += chunk; });
          res.on('end', () => {
            let parsed: any = {};
            try { parsed = JSON.parse(data); } catch { parsed = {}; }
            resolve({ status: res.statusCode ?? 0, body: parsed });
          });
        });
        req.on('timeout', () => { req.destroy(); reject(new Error('Image upload timed out')); });
        req.on('error', reject);
        req.write(multipartBody);
        req.end();
      });

      if (result.status === 200 && result.body.response?.image_id) {
        imageIds.push(result.body.response.image_id);
      } else {
        console.warn('[shopeeSync] image upload failed:', result.body);
      }
    } catch (err) {
      console.warn('[shopeeSync] image upload error (non-fatal):', err);
    }
  }

  return imageIds;
}

// ---------------------------------------------------------------------------
// Fuzzy name matching helpers
// ---------------------------------------------------------------------------

function normalizeName(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9\s]/g, '').replace(/\s+/g, ' ').trim();
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, (_, i) =>
    Array.from({ length: n + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0))
  );
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = a[i - 1] === b[j - 1]
        ? dp[i - 1][j - 1]
        : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
    }
  }
  return dp[m][n];
}

function nameSimilarity(a: string, b: string): number {
  const na = normalizeName(a);
  const nb = normalizeName(b);
  if (na === nb) return 1;
  const maxLen = Math.max(na.length, nb.length);
  if (maxLen === 0) return 1;
  return 1 - levenshtein(na, nb) / maxLen;
}

const NAME_SIMILARITY_THRESHOLD = 0.80;

// ---------------------------------------------------------------------------
// Product payload builder
// ---------------------------------------------------------------------------

interface ShopeeItemPayload {
  item_name: string;
  description: string;
  item_sku: string | undefined;
  original_price: number;
  normal_stock: number;
  weight: number;
  package_length?: number;
  package_width?: number;
  package_height?: number;
  image: { image_id_list: string[] };
  pre_order?: { is_pre_order: boolean; days_to_ship: number };
  logistic_info?: Array<{ logistic_id: number; enabled: boolean }>;
}

async function buildShopeeItemPayload(
  product: InstanceType<typeof Product>,
  brand: InstanceType<typeof Brand>,
  inventoryQty?: number,
): Promise<ShopeeItemPayload> {
  const qty = inventoryQty ?? 0;

  // Fetch images
  const images = await ProductImage.findAll({
    where: { product_id: (product as any).id },
    order: [['sort_order', 'ASC']],
    limit: 9, // Shopee allows max 9 images
  });
  const imageUrls = images.map((img) => (img as any).path).filter(Boolean);

  // Upload images to Shopee media space
  const imageIds = imageUrls.length > 0
    ? await uploadImagesToShopeeMediaSpace(brand, imageUrls)
    : [];

  const payload: ShopeeItemPayload = {
    item_name: (product as any).name as string,
    description: ((product as any).description as string | null) || '',
    item_sku: (product as any).sku ?? undefined,
    original_price: (product as any).price != null ? parseFloat(String((product as any).price)) : 0,
    normal_stock: qty,
    weight: (product as any).weight != null ? parseFloat(String((product as any).weight)) : 0.1,
    image: { image_id_list: imageIds },
  };

  // Optional dimensions
  if ((product as any).package_length != null) payload.package_length = parseFloat(String((product as any).package_length));
  if ((product as any).package_width != null) payload.package_width = parseFloat(String((product as any).package_width));
  if ((product as any).package_height != null) payload.package_height = parseFloat(String((product as any).package_height));

  // Pre-order
  if ((product as any).shopee_is_preorder) {
    payload.pre_order = {
      is_pre_order: true,
      days_to_ship: (product as any).shopee_days_to_ship ?? 14,
    };
  }

  return payload;
}

// ---------------------------------------------------------------------------
// 3-pass product matching
// ---------------------------------------------------------------------------

type MatchType = 'shopee_id' | 'sku' | 'name';

function matchProducts(
  dashboardProducts: any[],
  shopeeItems: any[],
): {
  matched: Array<{ dashboard_product: any; shopee_item: any; match_type: MatchType }>;
  only_on_dashboard: any[];
  only_on_shopee: any[];
} {
  const matchedShopeeIds = new Set<number>();
  const matchedDashIds = new Set<number>();
  const matched: Array<{ dashboard_product: any; shopee_item: any; match_type: MatchType }> = [];

  // Pass 1: match by shopee_id
  for (const dp of dashboardProducts) {
    if (!dp.shopee_id) continue;
    const shopeeItem = shopeeItems.find((si) => Number(si.item_id) === Number(dp.shopee_id));
    if (shopeeItem) {
      matched.push({ dashboard_product: dp, shopee_item: shopeeItem, match_type: 'shopee_id' });
      matchedShopeeIds.add(Number(shopeeItem.item_id));
      matchedDashIds.add(dp.id);
    }
  }

  // Pass 2: match by SKU
  for (const dp of dashboardProducts) {
    if (matchedDashIds.has(dp.id)) continue;
    if (!dp.sku) continue;
    const shopeeItem = shopeeItems.find(
      (si) => !matchedShopeeIds.has(Number(si.item_id)) && si.item_sku && si.item_sku === dp.sku
    );
    if (shopeeItem) {
      matched.push({ dashboard_product: dp, shopee_item: shopeeItem, match_type: 'sku' });
      matchedShopeeIds.add(Number(shopeeItem.item_id));
      matchedDashIds.add(dp.id);
    }
  }

  // Pass 3: fuzzy name match
  for (const dp of dashboardProducts) {
    if (matchedDashIds.has(dp.id)) continue;
    let bestItem: any = null;
    let bestScore = NAME_SIMILARITY_THRESHOLD;
    for (const si of shopeeItems) {
      if (matchedShopeeIds.has(Number(si.item_id))) continue;
      const score = nameSimilarity(dp.name, si.item_name ?? '');
      if (score > bestScore) { bestScore = score; bestItem = si; }
    }
    if (bestItem) {
      matched.push({ dashboard_product: dp, shopee_item: bestItem, match_type: 'name' });
      matchedShopeeIds.add(Number(bestItem.item_id));
      matchedDashIds.add(dp.id);
    }
  }

  const only_on_dashboard = dashboardProducts.filter((dp) => !matchedDashIds.has(dp.id));
  const only_on_shopee = shopeeItems.filter((si) => !matchedShopeeIds.has(Number(si.item_id)));

  return { matched, only_on_dashboard, only_on_shopee };
}

// ---------------------------------------------------------------------------
// Field summary for matched product pairs (shown in preview modal)
// ---------------------------------------------------------------------------

interface FieldSummary {
  conflicts: string[];
  fills_to_dashboard: string[];
  fills_to_shopee: string[];
}

function isEmpty(v: any): boolean {
  return v == null || v === '' || (Array.isArray(v) && v.length === 0);
}

type FieldStatus = 'conflict' | 'fill_dashboard' | 'fill_shopee' | 'in_sync';

function compareField(dashVal: any, shopeeVal: any): FieldStatus {
  const dashEmpty = isEmpty(dashVal);
  const shopeeEmpty = isEmpty(shopeeVal);
  if (dashEmpty && shopeeEmpty) return 'in_sync';
  if (dashEmpty && !shopeeEmpty) return 'fill_dashboard';
  if (!dashEmpty && shopeeEmpty) return 'fill_shopee';
  return String(dashVal).trim() !== String(shopeeVal).trim() ? 'conflict' : 'in_sync';
}

function computeProductFieldSummary(dp: any, sp: any): FieldSummary {
  const conflicts: string[] = [];
  const fills_to_dashboard: string[] = [];
  const fills_to_shopee: string[] = [];

  const fields: Array<[string, any, any]> = [
    ['name', dp.name, sp.item_name],
    ['description', dp.description, sp.description],
    ['price', dp.price != null ? parseFloat(String(dp.price)).toFixed(2) : null,
      sp.price_info?.[0]?.original_price != null ? parseFloat(String(sp.price_info[0].original_price)).toFixed(2) : null],
    ['sku', dp.sku, sp.item_sku],
  ];

  for (const [key, dv, sv] of fields) {
    const status = compareField(dv, sv);
    if (status === 'conflict') conflicts.push(key);
    else if (status === 'fill_dashboard') fills_to_dashboard.push(key);
    else if (status === 'fill_shopee') fills_to_shopee.push(key);
  }

  // Images
  const dashHasImages = Array.isArray(dp.images) && dp.images.length > 0;
  const shopeeHasImages = Array.isArray(sp.image?.image_url_list) && sp.image.image_url_list.length > 0;
  if (!dashHasImages && shopeeHasImages) fills_to_dashboard.push('images');
  else if (dashHasImages && !shopeeHasImages) fills_to_shopee.push('images');

  return { conflicts, fills_to_dashboard, fills_to_shopee };
}

// ---------------------------------------------------------------------------
// Express handlers
// ---------------------------------------------------------------------------

export const getShopeePreview = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const brand = await Brand.findByPk(brandId);
    if (!brand || !(brand as any).shopee_enabled) {
      return res.status(400).json({ error: 'Shopee is not enabled for this brand.' });
    }
    if (!(brand as any).shopee_shop_id) {
      return res.status(400).json({ error: 'Shopee OAuth not completed. Please connect via OAuth first.' });
    }

    // Fetch dashboard products
    const dashboardProducts = await Product.findAll({
      where: { brand_id: brandId, status: 'active' },
      include: [{ model: ProductImage, as: 'images', limit: 1 }],
    });

    // Fetch all Shopee items
    const { items: shopeeItems, truncated } = await fetchAllShopeeItems(brand);

    const warnings: string[] = [];
    if (truncated) warnings.push(`Only the first ${SHOPEE_MAX_ITEMS} Shopee items were loaded.`);

    const result = await excludeLockedFromPreview(
      brandId,
      matchProducts(dashboardProducts.map((p) => (p as any).toJSON()), shopeeItems),
      warnings,
    );

    return res.json({
      warnings,
      products: {
        matched: result.matched.map((m) => ({
          ...m,
          field_summary: computeProductFieldSummary(m.dashboard_product, m.shopee_item),
        })),
        only_on_dashboard: result.only_on_dashboard,
        only_on_shopee: result.only_on_shopee,
      },
    });
  } catch (err: any) {
    console.error('[shopeeSync] getShopeePreview error:', err);
    return res.status(500).json({ error: err?.message || 'Internal server error' });
  }
};

export const executeShopeeSync = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const brand = await Brand.findByPk(brandId);
    if (!brand || !(brand as any).shopee_enabled || !(brand as any).shopee_shop_id) {
      return res.status(400).json({ error: 'Shopee not configured.' });
    }

    const {
      matched_products = [],
      dashboard_products_to_push = [],
    }: {
      matched_products: Array<{ dashboard_product_id: number; shopee_item_id: number }>;
      dashboard_products_to_push: number[];
    } = req.body;

    let products_synced = 0;
    let products_pushed = 0;
    const errors: string[] = [];

    // Locked (over plan limit) and archived products must not be synced or pushed
    const unsyncable = await getUnsyncableProductIds(brandId);
    const lockedCount = [...matched_products.map((m: any) => m.dashboard_product_id), ...dashboard_products_to_push]
      .filter((id) => unsyncable.locked.has(Number(id))).length;
    if (lockedCount > 0) {
      errors.push(`Skipped ${lockedCount} locked product(s): your plan's merch product limit has been reached. Upgrade your plan or delete other products to unlock them.`);
    }
    const isSyncable = (id: any) => !unsyncable.locked.has(Number(id)) && !unsyncable.archived.has(Number(id));

    // Link matched products (store shopee_id and enable sync)
    for (const pair of matched_products.filter((m) => isSyncable(m.dashboard_product_id))) {
      try {
        const product = await Product.findOne({ where: { id: pair.dashboard_product_id, brand_id: brandId } });
        if (!product) continue;
        await (product as any).update({ shopee_id: pair.shopee_item_id, sync_to_shopee: true });
        products_synced++;
      } catch (err: any) {
        errors.push(`Link product ${pair.dashboard_product_id}: ${err?.message}`);
      }
    }

    // Push dashboard-only products to Shopee
    for (const productId of dashboard_products_to_push.filter(isSyncable)) {
      try {
        const product = await Product.findOne({ where: { id: productId, brand_id: brandId } });
        if (!product) continue;

        // Get current stock
        const inventory = await ProductInventory.findOne({ where: { product_id: productId, variant_id: null } });
        const qty = inventory ? (inventory as any).quantity ?? 0 : 0;

        const payload = await buildShopeeItemPayload(product, brand, qty);
        const result = await shopeeRequest(brand, 'POST', '/api/v2/product/add_item', payload);

        if (result.status === 200 && !result.body.error && result.body.response?.item_id) {
          await (product as any).update({
            shopee_id: result.body.response.item_id,
            sync_to_shopee: true,
          });
          products_pushed++;
        } else {
          errors.push(`Push product ${productId}: ${result.body.message || result.body.error || 'Unknown error'}`);
        }
      } catch (err: any) {
        errors.push(`Push product ${productId}: ${err?.message}`);
      }
    }

    return res.json({
      success: errors.length === 0,
      results: { products_synced, products_pushed, errors },
    });
  } catch (err: any) {
    console.error('[shopeeSync] executeShopeeSync error:', err);
    return res.status(500).json({ error: err?.message || 'Internal server error' });
  }
};

export const updateProductShopeeSettings = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const productId = parseInt(req.params.id as string, 10);

    const product = await Product.findOne({ where: { id: productId, brand_id: brandId } });
    if (!product) return res.status(404).json({ error: 'Product not found' });

    const {
      sync_to_shopee,
      shopee_inventory_location_id,
      shopee_is_preorder,
      shopee_days_to_ship,
      track_inventory,
      delete_from_channel,
    } = req.body;

    const updateData: Record<string, any> = {};
    if (sync_to_shopee !== undefined) updateData.sync_to_shopee = sync_to_shopee;
    if (shopee_inventory_location_id !== undefined) updateData.shopee_inventory_location_id = shopee_inventory_location_id ?? null;
    if (shopee_is_preorder !== undefined) updateData.shopee_is_preorder = shopee_is_preorder;
    if (shopee_days_to_ship !== undefined) updateData.shopee_days_to_ship = shopee_days_to_ship ?? null;
    if (track_inventory !== undefined) updateData.track_inventory = track_inventory;

    // Delete first: if Shopee refuses, keep the link so the listing isn't orphaned.
    if (sync_to_shopee === false && delete_from_channel && (product as any).shopee_id) {
      const brand = await Brand.findByPk(brandId);
      if (!brand || !(brand as any).shopee_enabled || !(brand as any).shopee_shop_id) {
        return res.status(422).json({ error: 'Shopee is not connected, so the item could not be deleted.' });
      }
      const result = await shopeeRequest(brand, 'POST', '/api/v2/product/delete_item', {
        item_id: Number((product as any).shopee_id),
      });
      if (result.status !== 200 || result.body.error) {
        console.warn('[shopeeSync] delete_item failed:', result.body);
        return res.status(502).json({ error: `Shopee: ${result.body.message || result.body.error || 'delete failed'}` });
      }
      updateData.shopee_id = null;
    }

    await (product as any).update(updateData);
    return res.json({ ...updateData, id: productId });
  } catch (err: any) {
    console.error('[shopeeSync] updateProductShopeeSettings error:', err);
    return res.status(500).json({ error: err?.message || 'Internal server error' });
  }
};

export const matchProductAgainstShopee = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const productId = parseInt(req.params.id as string, 10);

    const product = await Product.findOne({ where: { id: productId, brand_id: brandId } });
    if (!product) return res.status(404).json({ error: 'Product not found' });

    const brand = await Brand.findByPk(brandId);
    if (!brand || !(brand as any).shopee_enabled || !(brand as any).shopee_shop_id) {
      return res.status(400).json({ error: 'Shopee not configured.' });
    }

    const { items: shopeeItems } = await fetchAllShopeeItems(brand);
    const p = (product as any);

    // Pass 1: by shopee_id
    if (p.shopee_id) {
      const found = shopeeItems.find((si) => Number(si.item_id) === Number(p.shopee_id));
      if (found) {
        return res.json({ match: { shopee_id: Number(found.item_id), shopee_name: found.item_name, shopee_sku: found.item_sku ?? null, match_type: 'shopee_id' } });
      }
    }

    // Pass 2: by SKU
    if (p.sku) {
      const found = shopeeItems.find((si) => si.item_sku && si.item_sku === p.sku);
      if (found) {
        return res.json({ match: { shopee_id: Number(found.item_id), shopee_name: found.item_name, shopee_sku: found.item_sku ?? null, match_type: 'sku' } });
      }
    }

    // Pass 3: fuzzy name
    let bestItem: any = null;
    let bestScore = NAME_SIMILARITY_THRESHOLD;
    for (const si of shopeeItems) {
      const score = nameSimilarity(p.name, si.item_name ?? '');
      if (score > bestScore) { bestScore = score; bestItem = si; }
    }
    if (bestItem) {
      return res.json({ match: { shopee_id: Number(bestItem.item_id), shopee_name: bestItem.item_name, shopee_sku: bestItem.item_sku ?? null, match_type: 'name' } });
    }

    return res.json({ match: null });
  } catch (err: any) {
    console.error('[shopeeSync] matchProductAgainstShopee error:', err);
    return res.status(500).json({ error: err?.message || 'Internal server error' });
  }
};

export const pushProductToShopee = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const productId = parseInt(req.params.id as string, 10);

    const product = await Product.findOne({ where: { id: productId, brand_id: brandId } });
    if (!product) return res.status(404).json({ error: 'Product not found' });

    const brand = await Brand.findByPk(brandId);
    if (!brand || !(brand as any).shopee_enabled || !(brand as any).shopee_shop_id) {
      return res.status(400).json({ error: 'Shopee not configured.' });
    }

    const { shopee_item_id } = req.body;

    // Get current stock
    const inventory = await ProductInventory.findOne({ where: { product_id: productId, variant_id: null } });
    const qty = inventory ? (inventory as any).quantity ?? 0 : 0;

    if (shopee_item_id) {
      // Link to existing Shopee item and push an update
      const payload = await buildShopeeItemPayload(product, brand, qty);
      const result = await shopeeRequest(brand, 'POST', '/api/v2/product/update_item', {
        item_id: Number(shopee_item_id),
        ...payload,
      });

      if (result.status !== 200 || result.body.error) {
        return res.status(422).json({ error: result.body.message || result.body.error || 'Shopee update failed' });
      }

      await (product as any).update({ shopee_id: Number(shopee_item_id), sync_to_shopee: true });
      return res.json({ shopee_id: Number(shopee_item_id), sync_to_shopee: true });
    } else {
      // Create new Shopee item
      const payload = await buildShopeeItemPayload(product, brand, qty);
      const result = await shopeeRequest(brand, 'POST', '/api/v2/product/add_item', payload);

      if (result.status !== 200 || result.body.error || !result.body.response?.item_id) {
        return res.status(422).json({ error: result.body.message || result.body.error || 'Shopee add_item failed' });
      }

      const newShopeeId = Number(result.body.response.item_id);
      await (product as any).update({ shopee_id: newShopeeId, sync_to_shopee: true });
      return res.json({ shopee_id: newShopeeId, sync_to_shopee: true });
    }
  } catch (err: any) {
    console.error('[shopeeSync] pushProductToShopee error:', err);
    return res.status(500).json({ error: err?.message || 'Internal server error' });
  }
};

// ---------------------------------------------------------------------------
// Inventory push (called from inventorySync.ts)
// ---------------------------------------------------------------------------

export async function pushInventoryToShopee(
  product: InstanceType<typeof Product>,
  _variantId: number | null,
  quantity: number,
): Promise<void> {
  const shopeeId = (product as any).shopee_id;
  if (!shopeeId) {
    console.log(`[inventorySync] product ${(product as any).id} has no shopee_id, skipping Shopee push`);
    return;
  }

  const brand = await Brand.findByPk((product as any).brand_id);
  if (!brand) return;
  if (!(brand as any).shopee_enabled) {
    console.log(`[inventorySync] brand ${(brand as any).id} shopee_enabled=false, skipping Shopee push`);
    return;
  }
  if (!(brand as any).shopee_shop_id) {
    console.warn(`[inventorySync] brand ${(brand as any).id} shopee not connected, skipping`);
    return;
  }

  const result = await shopeeRequest(brand, 'POST', '/api/v2/product/update_stock', {
    item_id: Number(shopeeId),
    stock_list: [{ model_id: 0, normal_stock: quantity }],
  });

  if (result.status !== 200 || result.body.error) {
    throw new Error(`Shopee update_stock failed (${result.status}): ${result.body.message || result.body.error}`);
  } else {
    console.log(`[inventorySync] Shopee update_stock ok (${result.status}) for product ${(product as any).id}`);
  }
}
