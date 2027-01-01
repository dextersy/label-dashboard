import { Request, Response } from 'express';
import http from 'http';
import https from 'https';
import { URL } from 'url';
import dns from 'dns';
import crypto from 'crypto';
import { Op, Transaction } from 'sequelize';
import {
  sequelize,
  Brand,
  Product,
  ProductVariant,
  ProductInventory,
  ProductImage,
  ProductCategory,
  ProductProductCategory,
  ProductAttributeValue,
  ProductAttribute,
  ProductVariantAttribute,
  Location,
  SyncIgnoreExternal,
} from '../models/index';
import { uploadToS3, getS3PublicUrl } from '../utils/s3Service';
import { sendWebhookErrorNotification } from '../utils/emailService';
import { claimProductSlot, excludeLockedFromPreview, getRemainingProductSlots, getUnsyncableProductIds, ProductLimitReachedError } from '../utils/productUtils';

interface AuthRequest extends Request {
  user: { id: number; brand_id: number; is_admin: boolean };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// Private/loopback ranges that must never be reached via SSRF.
const PRIVATE_IP_PATTERNS = [
  /^127\./,
  /^10\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^192\.168\./,
  /^169\.254\./,   // link-local (AWS metadata, etc.)
  /^::1$/,         // IPv6 loopback
  /^fc00:/i,       // IPv6 ULA
  /^fe80:/i,       // IPv6 link-local
];

async function validateAndNormalizeUrl(raw: string): Promise<string> {
  let url = raw.trim().replace(/\/$/, '');
  const isDev = process.env.NODE_ENV !== 'production';

  if (!isDev && !url.startsWith('https://')) {
    throw new Error('WooCommerce URL must use HTTPS.');
  }
  if (!url.startsWith('https://') && !url.startsWith('http://')) {
    throw new Error('WooCommerce URL must start with http:// or https://.');
  }

  // In development, skip SSRF checks so local WordPress instances work.
  if (isDev) return url;

  const parsed = new URL(url);
  const hostname = parsed.hostname;

  // Reject bare IP addresses pointing to private ranges immediately.
  if (PRIVATE_IP_PATTERNS.some((re) => re.test(hostname))) {
    throw new Error('WooCommerce URL hostname resolves to a private address.');
  }

  // Resolve the hostname and confirm all resulting IPs are public.
  const addresses = await dns.promises.resolve(hostname).catch(() => {
    // resolve() only handles A records; try resolve4 + resolve6 fallback.
    return dns.promises.resolve4(hostname).catch(() =>
      dns.promises.resolve6(hostname).catch(() => {
        throw new Error(`Unable to resolve WooCommerce URL hostname: ${hostname}`);
      }),
    );
  });

  for (const addr of addresses) {
    if (PRIVATE_IP_PATTERNS.some((re) => re.test(addr))) {
      throw new Error('WooCommerce URL hostname resolves to a private address.');
    }
  }

  return url;
}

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
      timeout: 30000,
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

    req.on('timeout', () => { req.destroy(); reject(new Error('Request timed out')); });
    req.on('error', reject);
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

const WC_PAGE_LIMIT = 500;

/**
 * Fetch all pages from a WooCommerce paginated endpoint (up to WC_PAGE_LIMIT items).
 * Returns an object with the items and a flag indicating whether the result was truncated.
 */
async function fetchAllWcPages(baseUrl: string, key: string, secret: string): Promise<{ items: any[]; truncated: boolean }> {
  const items: any[] = [];
  let page = 1;
  const perPage = 100;
  while (true) {
    const url = `${baseUrl}?per_page=${perPage}&page=${page}`;
    const result = await wcRequest(url, key, secret, 'GET');
    if (result.status !== 200 || !Array.isArray(result.body) || result.body.length === 0) break;
    items.push(...result.body);
    if (result.body.length < perPage) break;
    page++;
    if (items.length >= WC_PAGE_LIMIT) return { items, truncated: true };
  }
  return { items, truncated: false };
}

// ---------------------------------------------------------------------------
// Image download + S3 upload helper
// ---------------------------------------------------------------------------

/**
 * Download an image from a remote URL and upload it to S3 under the same
 * path pattern used by manual product image uploads:
 *   products/{brandId}/{productId}/{uuid}.{ext}
 *
 * Returns the public S3 URL and size in bytes, or null if the download/upload fails.
 */
async function downloadImageToS3(
  imageUrl: string,
  brandId: number,
  productId: number,
): Promise<{ url: string; size: number } | null> {
  return new Promise((resolve) => {
    const fetchImage = (url: string, redirects = 0): void => {
      if (redirects > 5) { resolve(null); return; }
      let parsed: URL;
      try { parsed = new URL(url); } catch { resolve(null); return; }

      const isHttps = parsed.protocol === 'https:';
      const transport = isHttps ? https : http;
      const isLocalDev = parsed.hostname === 'localhost'
        || /^127\./.test(parsed.hostname)
        || parsed.hostname.endsWith('.local');
      const options: any = {
        hostname: parsed.hostname,
        port: parsed.port || (isHttps ? 443 : 80),
        path: parsed.pathname + parsed.search,
        method: 'GET' as const,
        headers: { Accept: 'image/*,*/*' },
        timeout: 20000,
        ...(isHttps && isLocalDev ? { rejectUnauthorized: false } : {}),
      };

      const req = transport.request(options, (res) => {
        // Follow redirects — validate the redirect target to prevent SSRF
        if ((res.statusCode === 301 || res.statusCode === 302 || res.statusCode === 307 || res.statusCode === 308) && res.headers.location) {
          const location = res.headers.location;
          res.resume();
          let redirectParsed: URL;
          try { redirectParsed = new URL(location, url); } catch { resolve(null); return; }
          if (PRIVATE_IP_PATTERNS.some((re) => re.test(redirectParsed.hostname))) {
            resolve(null);
            return;
          }
          fetchImage(redirectParsed.href, redirects + 1);
          return;
        }
        if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
          console.warn(`[downloadImageToS3] HTTP ${res.statusCode} for ${url}`);
          res.resume();
          resolve(null);
          return;
        }

        const contentType = res.headers['content-type'] || 'image/jpeg';
        const mimeToExt: Record<string, string> = {
          'image/jpeg': '.jpg', 'image/jpg': '.jpg', 'image/png': '.png',
          'image/gif': '.gif', 'image/webp': '.webp', 'image/svg+xml': '.svg',
        };
        // Try to get extension from URL path first, fall back to content-type
        const urlExt = parsed.pathname.match(/\.[a-zA-Z0-9]+$/)?.[0]?.toLowerCase() ?? '';
        const ext = ['.jpg','.jpeg','.png','.gif','.webp','.svg'].includes(urlExt)
          ? urlExt
          : (mimeToExt[contentType.split(';')[0].trim()] ?? '.jpg');

        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        res.on('end', async () => {
          const buffer = Buffer.concat(chunks);
          const key = `products/${brandId}/${productId}/${crypto.randomUUID()}${ext}`;
          try {
            const s3Result = await uploadToS3({
              Bucket: process.env.S3_BUCKET!,
              Key: key,
              Body: buffer,
              ContentType: contentType.split(';')[0].trim(),
            });
            resolve({
              url: s3Result.Location || getS3PublicUrl(process.env.S3_BUCKET!, key),
              size: buffer.length,
            });
          } catch (s3Err) {
            console.warn(`[downloadImageToS3] S3 upload failed for ${url}:`, s3Err);
            resolve(null);
          }
        });
        res.on('error', (err) => { console.warn(`[downloadImageToS3] response error for ${url}:`, err.message); resolve(null); });
      });

      req.on('timeout', () => { req.destroy(); console.warn(`[downloadImageToS3] timeout for ${url}`); resolve(null); });
      req.on('error', (err) => { console.warn(`[downloadImageToS3] request error for ${url}:`, err.message); resolve(null); });
      req.end();
    };

    fetchImage(imageUrl);
  });
}

// ---------------------------------------------------------------------------
// Fuzzy name matching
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
      dp[i][j] =
        a[i - 1] === b[j - 1]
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
// Field analysis helpers
// ---------------------------------------------------------------------------

function isEmpty(v: any): boolean {
  return v == null || v === '';
}

/** Normalized attribute key for a dashboard variant (from attributeValues). */
function dashAttrKey(attributeValues: any[]): string {
  return (attributeValues ?? [])
    .map((av: any) => `${String(av.attribute?.name ?? '').toLowerCase()}:${String(av.value ?? '').toLowerCase()}`)
    .sort()
    .join('|');
}

/** Normalized attribute key for a WC variation (from attributes array). */
function wcAttrKey(attributes: any[]): string {
  return (attributes ?? [])
    .map((a: any) => `${String(a.name ?? '').toLowerCase()}:${String(a.option ?? '').toLowerCase()}`)
    .sort()
    .join('|');
}

/**
 * Determine what should happen with a single field:
 * - 'fill_dashboard': WC has a value, dashboard is empty → fill dashboard from WC
 * - 'fill_wc': dashboard has a value, WC is empty → fill WC from dashboard
 * - 'conflict': both sides have different non-empty values → leave both unchanged
 * - 'ok': both are in sync or both are empty
 */
function fieldStatus(dashVal: any, wcVal: any): 'fill_dashboard' | 'fill_wc' | 'conflict' | 'ok' {
  const dEmpty = isEmpty(dashVal);
  const wEmpty = isEmpty(wcVal);
  if (dEmpty && wEmpty) return 'ok';
  if (dEmpty && !wEmpty) return 'fill_dashboard';
  if (!dEmpty && wEmpty) return 'fill_wc';
  if (String(dashVal).trim() === String(wcVal).trim()) return 'ok';
  return 'conflict';
}

function normalizeStatus(dashStatus: string): string {
  return dashStatus === 'active' ? 'publish' : 'draft';
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function stripHtml(html: string): string {
  return html.replace(/<[^>]*>/g, '').trim();
}

function normalizeWcDescription(html: string): string {
  return stripHtml(decodeHtmlEntities(html)).replace(/\s+/g, ' ');
}

interface FieldSummary {
  conflicts: string[];
  fills_to_dashboard: string[];
  fills_to_wc: string[];
}

function computeProductFieldSummary(dp: any, wcp: any): FieldSummary {
  const conflicts: string[] = [];
  const fills_to_dashboard: string[] = [];
  const fills_to_wc: string[] = [];

  const dpPrice = dp.price != null ? parseFloat(String(dp.price)).toFixed(2) : null;
  const wcPrice = wcp.price ? parseFloat(wcp.price).toFixed(2) : null;
  const dpStatusWc = dp.status ? normalizeStatus(dp.status) : null;

  const fields: Array<{ key: string; dashVal: any; wcVal: any }> = [
    { key: 'name', dashVal: dp.name, wcVal: wcp.name },
    { key: 'sku', dashVal: dp.sku, wcVal: wcp.sku },
    { key: 'price', dashVal: dpPrice, wcVal: wcPrice },
    { key: 'description', dashVal: dp.description ? normalizeWcDescription(dp.description) : null, wcVal: wcp.description ? normalizeWcDescription(wcp.description) : null },
    { key: 'status', dashVal: dpStatusWc, wcVal: wcp.status },
  ];

  for (const { key, dashVal, wcVal } of fields) {
    const status = fieldStatus(dashVal, wcVal);
    if (status === 'fill_dashboard') fills_to_dashboard.push(key);
    else if (status === 'fill_wc') fills_to_wc.push(key);
    else if (status === 'conflict') conflicts.push(key);
  }

  // Images: fill additively — no conflict, just note which direction is missing
  const dashHasImages = Array.isArray(dp.images) && dp.images.length > 0;
  const wcHasImages = Array.isArray(wcp.images) && wcp.images.length > 0;
  if (!dashHasImages && wcHasImages) fills_to_dashboard.push('images');
  else if (dashHasImages && !wcHasImages) fills_to_wc.push('images');

  // Shipping class (compare slugs)
  const shippingStatus = fieldStatus(dp.woocommerce_shipping_class ?? null, wcp.shipping_class || null);
  if (shippingStatus === 'fill_dashboard') fills_to_dashboard.push('shipping_class');
  else if (shippingStatus === 'fill_wc') fills_to_wc.push('shipping_class');
  else if (shippingStatus === 'conflict') conflicts.push('shipping_class');

  // Tags (compare sorted name sets)
  const dashTagNames: string[] = dp.woocommerce_tags
    ? (() => { try { return JSON.parse(dp.woocommerce_tags); } catch { return []; } })()
    : [];
  const wcTagNames: string[] = Array.isArray(wcp.tags) ? wcp.tags.map((t: any) => t.name) : [];
  const dashTagStr = dashTagNames.slice().sort().join(',');
  const wcTagStr = wcTagNames.slice().sort().join(',');
  const tagsStatus = fieldStatus(dashTagStr || null, wcTagStr || null);
  if (tagsStatus === 'fill_dashboard') fills_to_dashboard.push('tags');
  else if (tagsStatus === 'fill_wc') fills_to_wc.push('tags');
  else if (tagsStatus === 'conflict') conflicts.push('tags');

  // Original price / sale price
  // Dashboard: original_price set → regular=original_price, sale=price; else regular=price, no sale
  // WC: sale_price set → has a sale setup
  const dashOriginal = dp.woocommerce_original_price != null
    ? parseFloat(String(dp.woocommerce_original_price)).toFixed(2)
    : null;
  const wcSale = wcp.sale_price ? parseFloat(wcp.sale_price).toFixed(2) : null;
  const wcRegular = wcp.regular_price ? parseFloat(wcp.regular_price).toFixed(2) : null;
  // Treat "has original/sale pricing" as the comparable value
  const dashOriginalVal = dashOriginal; // null means no sale setup on dashboard
  const wcOriginalVal = wcSale ? wcRegular : null; // null means no sale setup on WC
  const originalStatus = fieldStatus(dashOriginalVal, wcOriginalVal);
  if (originalStatus === 'fill_dashboard') fills_to_dashboard.push('original_price');
  else if (originalStatus === 'fill_wc') fills_to_wc.push('original_price');
  else if (originalStatus === 'conflict') conflicts.push('original_price');

  // manage_stock (simple products only — variable products always have manage_stock:false at the
  // product level; stock is managed per-variation there, so comparing here would always be a false conflict)
  if (!dp.has_variants && wcp.type !== 'variable') {
    const dashManageStock = dp.track_inventory === true ? 'true' : null;
    const wcManageStock = wcp.manage_stock === true ? 'true' : null;
    const manageStockStatus = fieldStatus(dashManageStock, wcManageStock);
    if (manageStockStatus === 'fill_dashboard') fills_to_dashboard.push('manage_stock');
    else if (manageStockStatus === 'fill_wc') fills_to_wc.push('manage_stock');
    else if (manageStockStatus === 'conflict') conflicts.push('manage_stock');
  }

  return { conflicts, fills_to_dashboard, fills_to_wc };
}

function computeCategoryFieldSummary(dc: any, wcc: any): FieldSummary {
  const conflicts: string[] = [];
  const fills_to_dashboard: string[] = [];
  const fills_to_wc: string[] = [];

  const fields: Array<{ key: string; dashVal: any; wcVal: any }> = [
    { key: 'name', dashVal: dc.name, wcVal: wcc.name },
    { key: 'description', dashVal: dc.description ? normalizeWcDescription(dc.description) : null, wcVal: wcc.description ? normalizeWcDescription(wcc.description) : null },
    { key: 'slug', dashVal: dc.slug, wcVal: wcc.slug },
  ];

  for (const { key, dashVal, wcVal } of fields) {
    const status = fieldStatus(dashVal, wcVal);
    if (status === 'fill_dashboard') fills_to_dashboard.push(key);
    else if (status === 'fill_wc') fills_to_wc.push(key);
    else if (status === 'conflict') conflicts.push(key);
  }

  return { conflicts, fills_to_dashboard, fills_to_wc };
}

/**
 * Compute variant-level fills for a matched product pair.
 * Compares sku, price, status, and image_id across matched variants.
 * Returns fills to merge into the product's field_summary.
 */
function computeVariantFillsWc(dpVariants: any[], wcVariations: any[]): FieldSummary {
  let imageFillToDash = false;
  let imageFillToWc = false;
  let dataFillToDash = false;
  let dataFillToWc = false;

  for (const wcv of wcVariations) {
    const wcKey = wcAttrKey(wcv.attributes);
    const dpv = dpVariants.find(
      (v: any) => v.woocommerce_id === wcv.id
        || (wcKey && dashAttrKey(v.attributeValues) === wcKey),
    );
    if (!dpv) {
      // WC-only variation — needs to be created on dashboard
      dataFillToDash = true;
      if (wcv.image?.id) imageFillToDash = true;
      continue;
    }

    // Image
    const dpHasImage = !!dpv.image_id;
    const wcHasImage = !!wcv.image?.id;
    if (!dpHasImage && wcHasImage) imageFillToDash = true;
    else if (dpHasImage && !wcHasImage) imageFillToWc = true;

    // SKU
    const skuStatus = fieldStatus(dpv.sku ?? null, wcv.sku ?? null);
    if (skuStatus === 'fill_dashboard') dataFillToDash = true;
    else if (skuStatus === 'fill_wc') dataFillToWc = true;

    // Price
    const dpPrice = dpv.price_override != null ? parseFloat(String(dpv.price_override)).toFixed(2) : null;
    const wcPrice = wcv.price ? parseFloat(wcv.price).toFixed(2) : null;
    const priceStatus = fieldStatus(dpPrice, wcPrice);
    if (priceStatus === 'fill_dashboard') dataFillToDash = true;
    else if (priceStatus === 'fill_wc') dataFillToWc = true;

    // Status
    const dpStatusWc = dpv.status ? normalizeStatus(dpv.status) : null;
    const statusStatus = fieldStatus(dpStatusWc, wcv.status ?? null);
    if (statusStatus === 'fill_dashboard') dataFillToDash = true;
    else if (statusStatus === 'fill_wc') dataFillToWc = true;
  }

  // Dashboard-only variants (no WC counterpart yet) → need to push to WC
  for (const dpv of dpVariants) {
    const dpKey = dashAttrKey(dpv.attributeValues);
    const hasWcMatch = wcVariations.some(
      (w: any) => w.id === dpv.woocommerce_id
        || (dpKey && wcAttrKey(w.attributes) === dpKey),
    );
    if (!hasWcMatch) {
      dataFillToWc = true;
      if (dpv.image_id) imageFillToWc = true;
    }
  }

  const fills_to_dashboard: string[] = [];
  const fills_to_wc: string[] = [];
  if (imageFillToDash) fills_to_dashboard.push('variant_images');
  if (imageFillToWc) fills_to_wc.push('variant_images');
  if (dataFillToDash) fills_to_dashboard.push('variants');
  if (dataFillToWc) fills_to_wc.push('variants');

  return { conflicts: [], fills_to_dashboard, fills_to_wc };
}

// ---------------------------------------------------------------------------
// Product matching
// ---------------------------------------------------------------------------

type ProductMatchType = 'woocommerce_id' | 'sku' | 'name';

interface MatchedProductPair {
  dashboard_product: any;
  wc_product: any;
  match_type: ProductMatchType;
  field_summary: FieldSummary;
}

function matchProducts(
  dashboardProducts: any[],
  wcProducts: any[],
): {
  matched: MatchedProductPair[];
  only_on_dashboard: any[];
  only_on_woocommerce: any[];
} {
  const matchedWcIds = new Set<number>();
  const matchedDashboardIds = new Set<number>();
  const matchedPairs: Array<{ dashboard_product: any; wc_product: any; match_type: ProductMatchType }> = [];

  // Pass 1: match by woocommerce_id
  for (const dp of dashboardProducts) {
    if (!dp.woocommerce_id) continue;
    const wc = wcProducts.find((w) => w.id === dp.woocommerce_id);
    if (wc) {
      matchedPairs.push({ dashboard_product: dp, wc_product: wc, match_type: 'woocommerce_id' });
      matchedWcIds.add(wc.id);
      matchedDashboardIds.add(dp.id);
    }
  }

  // Pass 2: match by SKU
  for (const dp of dashboardProducts) {
    if (matchedDashboardIds.has(dp.id) || !dp.sku) continue;
    const sku = dp.sku.trim().toLowerCase();
    const wc = wcProducts.find(
      (w) => !matchedWcIds.has(w.id) && w.sku && w.sku.trim().toLowerCase() === sku,
    );
    if (wc) {
      matchedPairs.push({ dashboard_product: dp, wc_product: wc, match_type: 'sku' });
      matchedWcIds.add(wc.id);
      matchedDashboardIds.add(dp.id);
    }
  }

  // Pass 3: fuzzy name match
  for (const dp of dashboardProducts) {
    if (matchedDashboardIds.has(dp.id)) continue;
    let bestWc: any = null;
    let bestScore = NAME_SIMILARITY_THRESHOLD;
    for (const wc of wcProducts) {
      if (matchedWcIds.has(wc.id)) continue;
      const score = nameSimilarity(dp.name, wc.name);
      if (score >= bestScore) { bestScore = score; bestWc = wc; }
    }
    if (bestWc) {
      matchedPairs.push({ dashboard_product: dp, wc_product: bestWc, match_type: 'name' });
      matchedWcIds.add(bestWc.id);
      matchedDashboardIds.add(dp.id);
    }
  }

  return {
    matched: matchedPairs.map((m) => ({
      ...m,
      field_summary: computeProductFieldSummary(m.dashboard_product, m.wc_product),
    })),
    only_on_dashboard: dashboardProducts.filter((dp) => !matchedDashboardIds.has(dp.id)),
    only_on_woocommerce: wcProducts.filter((w) => !matchedWcIds.has(w.id)),
  };
}

// ---------------------------------------------------------------------------
// Category matching
// ---------------------------------------------------------------------------

type CategoryMatchType = 'woocommerce_id' | 'name';

interface MatchedCategoryPair {
  dashboard_category: any;
  wc_category: any;
  match_type: CategoryMatchType;
  field_summary: FieldSummary;
}

function matchCategories(
  dashCategories: any[],
  wcCategories: any[],
): {
  matched: MatchedCategoryPair[];
  only_on_dashboard: any[];
  only_on_woocommerce: any[];
} {
  const matchedWcIds = new Set<number>();
  const matchedDashIds = new Set<number>();
  const matchedPairs: Array<{ dashboard_category: any; wc_category: any; match_type: CategoryMatchType }> = [];

  // Pass 1: by woocommerce_id
  for (const dc of dashCategories) {
    if (!dc.woocommerce_id) continue;
    const wcc = wcCategories.find((w) => w.id === dc.woocommerce_id);
    if (wcc) {
      matchedPairs.push({ dashboard_category: dc, wc_category: wcc, match_type: 'woocommerce_id' });
      matchedWcIds.add(wcc.id);
      matchedDashIds.add(dc.id);
    }
  }

  // Pass 2: by name (exact, case-insensitive)
  for (const dc of dashCategories) {
    if (matchedDashIds.has(dc.id)) continue;
    const name = dc.name?.trim().toLowerCase();
    if (!name) continue;
    const wcc = wcCategories.find(
      (w) => !matchedWcIds.has(w.id) && w.name?.trim().toLowerCase() === name,
    );
    if (wcc) {
      matchedPairs.push({ dashboard_category: dc, wc_category: wcc, match_type: 'name' });
      matchedWcIds.add(wcc.id);
      matchedDashIds.add(dc.id);
    }
  }

  return {
    matched: matchedPairs.map((m) => ({
      ...m,
      field_summary: computeCategoryFieldSummary(m.dashboard_category, m.wc_category),
    })),
    only_on_dashboard: dashCategories.filter((dc) => !matchedDashIds.has(dc.id)),
    only_on_woocommerce: wcCategories.filter((w) => !matchedWcIds.has(w.id)),
  };
}

// ---------------------------------------------------------------------------
// WooCommerce product payload builder (for push/create)
// ---------------------------------------------------------------------------

/** Resolve the effective sync location ID for a product (uses product override or brand default). */
async function getSyncLocationId(productLocationId: number | null | undefined, brandId: number): Promise<number | null> {
  if (productLocationId != null) return productLocationId;
  const defaultLoc = await Location.findOne({ where: { brand_id: brandId, is_default: true } });
  return defaultLoc ? (defaultLoc as any).id : null;
}

/** Get the inventory quantity for a product at a specific location and optional variant. Returns 0 if no row exists. */
async function getInventoryQty(productId: number, locationId: number, variantId: number | null): Promise<number> {
  const row = await (ProductInventory as any).findOne({
    where: { product_id: productId, location_id: locationId, variant_id: variantId ?? null },
  });
  return row ? (row as any).quantity : 0;
}

/**
 * Build the price fields for a WC variation payload.
 *
 * - Variant has a price_override → use it as regular_price, clear sale_price.
 * - No price_override → inherit product-level original_price logic:
 *     if product.woocommerce_original_price is set → regular = original_price, sale = product.price
 *     otherwise                                    → regular = product.price,    sale = ''
 */
function buildVariantPricePayload(variant: any, product: any): { regular_price: string; sale_price: string } {
  if (variant.price_override != null) {
    return { regular_price: String(variant.price_override), sale_price: '' };
  }
  if (product.woocommerce_original_price != null) {
    return {
      regular_price: String(product.woocommerce_original_price),
      sale_price: product.price != null ? String(product.price) : '',
    };
  }
  return {
    regular_price: product.price != null ? String(product.price) : '',
    sale_price: '',
  };
}

function buildWcProductPayload(product: any, storeUrl: string, inventoryQty?: number | null): object {
  const isVariable = product.has_variants && product.variants?.length > 0;
  const type = isVariable ? 'variable' : 'simple';

  const categories = (product.categories ?? [])
    .filter((c: any) => c.woocommerce_id)
    .map((c: any) => ({ id: c.woocommerce_id }));

  const images = [...(product.images ?? [])]
    .sort((a: any, b: any) => {
      if (a.is_primary && !b.is_primary) return -1;
      if (!a.is_primary && b.is_primary) return 1;
      return (a.sort_order ?? 0) - (b.sort_order ?? 0);
    })
    .filter((img: any) => {
      if (!img.path?.startsWith('http')) return false;
      try {
        const h = new URL(img.path).hostname.toLowerCase();
        if (h === 'localhost' || /^127\./.test(h) || /^10\./.test(h) ||
            /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
            h.endsWith('.local')) return false;
      } catch { return false; }
      return true;
    })
    .map((img: any) => img.woocommerce_image_id ? { id: img.woocommerce_image_id } : { src: img.path });

  const base: any = {
    name: product.name,
    type,
    status: product.status === 'active' ? 'publish' : 'draft',
    catalog_visibility: 'visible',
    description: product.description ?? '',
    short_description: '',
    sku: product.sku ?? '',
    categories,
    images,
  };

  // Variable products use per-variation pricing; setting regular_price on the
  // parent causes WC to surface a misleading price and can make it look like
  // every variation requires a price override in the dashboard.
  if (!isVariable) {
    if (product.woocommerce_original_price != null) {
      // original_price acts as the regular (crossed-out) price; product.price becomes the sale price
      base.regular_price = String(product.woocommerce_original_price);
      base.sale_price = product.price != null ? String(product.price) : '';
    } else {
      base.regular_price = product.price != null ? String(product.price) : '';
      base.sale_price = '';
    }
  }

  // Shipping class slug
  if (product.woocommerce_shipping_class != null) {
    base.shipping_class = product.woocommerce_shipping_class;
  }

  // Tags: stored as JSON array of strings, map to WC tag objects
  if (product.woocommerce_tags) {
    try {
      const tagNames: string[] = JSON.parse(product.woocommerce_tags);
      base.tags = tagNames.map((name: string) => ({ name }));
    } catch {
      // ignore malformed tags
    }
  }

  // For variable products, stock is managed at the variation level — not the product level.
  if (!isVariable && inventoryQty != null) {
    base.manage_stock = true;
    base.stock_quantity = inventoryQty;
  } else if (isVariable) {
    base.manage_stock = false;
  }

  if (isVariable) {
    const attrMap = new Map<string, Set<string>>();
    for (const variant of product.variants ?? []) {
      for (const va of variant.variantAttributes ?? []) {
        const attrName = va.attributeValue?.attribute?.name ?? 'Attribute';
        const attrValue = va.attributeValue?.value ?? '';
        if (!attrValue) continue;
        if (!attrMap.has(attrName)) attrMap.set(attrName, new Set());
        attrMap.get(attrName)!.add(attrValue);
      }
    }
    base.attributes = Array.from(attrMap.entries()).map(([name, values]) => ({
      name,
      visible: true,
      variation: true,
      options: Array.from(values),
    }));
  }

  return base;
}

// ---------------------------------------------------------------------------
// syncWcImageIds — after a successful WC product push, store the returned WC
// image IDs on the corresponding ProductImage rows (matched by position).
// ---------------------------------------------------------------------------

async function syncWcImageIds(dashImages: any[], wcResponseImages: any[] | undefined): Promise<void> {
  if (!Array.isArray(wcResponseImages) || !Array.isArray(dashImages)) return;
  for (let i = 0; i < dashImages.length && i < wcResponseImages.length; i++) {
    const dashImg = dashImages[i];
    const wcImg = wcResponseImages[i];
    if (dashImg?.id && wcImg?.id && dashImg.woocommerce_image_id !== wcImg.id) {
      await ProductImage.update(
        { woocommerce_image_id: wcImg.id },
        { where: { id: dashImg.id } },
      );
    }
  }
}

// ---------------------------------------------------------------------------
// syncVariantsFromWc — used when importing a new product from WC (overwrites ok)
// ---------------------------------------------------------------------------

async function syncVariantsFromWc(
  product: any,
  brandId: number,
  wcProduct: any,
  wcVariations: any[],
  t?: Transaction,
): Promise<void> {
  const attrByName = new Map<string, { attr: any; valueMap: Map<string, any> }>();

  for (const wcAttr of (wcProduct.attributes ?? []).filter((a: any) => a.variation)) {
    const attrName = wcAttr.name?.trim();
    if (!attrName) continue;
    const [attr] = await ProductAttribute.findOrCreate({
      where: { product_id: product.id, name: attrName },
      defaults: { brand_id: brandId, product_id: product.id, name: attrName, sort_order: 0 },
      transaction: t,
    });
    const valueMap = new Map<string, any>();
    for (const optionValue of (wcAttr.options ?? [])) {
      const val = optionValue?.trim();
      if (!val) continue;
      const [pav] = await ProductAttributeValue.findOrCreate({
        where: { attribute_id: attr.id, value: val },
        defaults: { attribute_id: attr.id, value: val, sort_order: 0 },
        transaction: t,
      });
      valueMap.set(val.toLowerCase(), pav);
    }
    attrByName.set(attrName.toLowerCase(), { attr, valueMap });
  }

  const existingVariants: any[] = await ProductVariant.findAll({ where: { product_id: product.id }, transaction: t });

  for (const wcv of wcVariations) {
    let variant: any = existingVariants.find((v: any) => v.woocommerce_id === wcv.id);
    if (!variant && wcv.sku) {
      variant = existingVariants.find((v: any) => v.sku && v.sku === wcv.sku);
    }

    if (variant) {
      variant.sku = wcv.sku || variant.sku;
      variant.price_override = wcv.price ? parseFloat(wcv.price) : variant.price_override;
      variant.status = wcv.status === 'publish' ? 'active' : 'inactive';
      variant.woocommerce_id = wcv.id;
      await variant.save({ transaction: t });
    } else {
      variant = await ProductVariant.create({
        product_id: product.id,
        sku: wcv.sku || null,
        price_override: wcv.price ? parseFloat(wcv.price) : null,
        status: wcv.status === 'publish' ? 'active' : 'inactive',
        woocommerce_id: wcv.id,
      } as any, { transaction: t });
    }

    const newAvIds: number[] = [];
    for (const wcAttrOption of (wcv.attributes ?? [])) {
      const attrName = wcAttrOption.name?.trim()?.toLowerCase();
      const optionVal = wcAttrOption.option?.trim();
      if (!attrName || !optionVal) continue;
      const entry = attrByName.get(attrName);
      if (!entry) continue;
      const pav = entry.valueMap.get(optionVal.toLowerCase());
      if (pav) newAvIds.push(pav.id);
    }

    if (newAvIds.length > 0) {
      const existing = await ProductVariantAttribute.findAll({ where: { variant_id: variant.id }, transaction: t });
      const existingAvIds = existing.map((r: any) => r.attribute_value_id);
      const toAdd = newAvIds.filter((id) => !existingAvIds.includes(id));
      if (toAdd.length > 0) {
        await ProductVariantAttribute.bulkCreate(
          toAdd.map((avId) => ({ variant_id: variant.id, attribute_value_id: avId })),
          { ignoreDuplicates: true, transaction: t },
        );
      }
    }
  }

  if (!product.has_variants) {
    product.has_variants = true;
    await product.save({ transaction: t });
  }
}

// ---------------------------------------------------------------------------
// resolveOrImportVariantImage
// Find (or import into the gallery) a ProductImage corresponding to a WC variation image.
// Strategy:
//   1. Match by woocommerce_image_id
//   2. Fall back to URL match against product_image.path
//   3. If still nothing, create a new product_image row (import from WC)
// ---------------------------------------------------------------------------

async function resolveOrImportVariantImage(
  productId: number,
  wcImage: { id: number; src?: string } | null | undefined,
  t: Transaction,
): Promise<any | null> {
  if (!wcImage?.id) return null;
  const wcImageId = wcImage.id;
  const wcSrc = wcImage.src ?? null;

  // 1. Match by woocommerce_image_id
  const byId = await ProductImage.findOne({
    where: { product_id: productId, woocommerce_image_id: wcImageId },
    transaction: t,
  });
  if (byId) return byId;

  // 2. Fall back to URL match
  if (wcSrc) {
    const byUrl = await ProductImage.findOne({
      where: { product_id: productId, path: wcSrc },
      transaction: t,
    });
    if (byUrl) {
      // Stamp the woocommerce_image_id now that we know it (best-effort, non-fatal)
      try { await (byUrl as any).update({ woocommerce_image_id: wcImageId }, { transaction: t }); } catch (_) { /* ignore */ }
      return byUrl;
    }
  }

  // 3. Import the image into the gallery (create a new product_image row)
  if (!wcSrc) return null;
  // Don't import localhost/private URLs
  if (wcSrc.includes('localhost') || wcSrc.includes('127.0.0.1')) return null;

  // Run outside the transaction so a failure here doesn't roll back the whole product sync
  try {
    const maxSortRow = await ProductImage.findOne({
      where: { product_id: productId },
      order: [['sort_order', 'DESC']],
    });
    const nextSort = maxSortRow ? (maxSortRow as any).sort_order + 1 : 0;

    const imported = await (ProductImage as any).create({
      product_id: productId,
      path: wcSrc,
      woocommerce_image_id: wcImageId,
      sort_order: nextSort,
      is_primary: false,
    });
    return imported;
  } catch (e) {
    console.warn(`[resolveOrImportVariantImage] Could not import WC image ${wcImageId} (${wcSrc}) into gallery for product ${productId}:`, e);
    return null;
  }
}

// ---------------------------------------------------------------------------
// syncVariantsBidirectional — used for matched products (fill-only per field)
// ---------------------------------------------------------------------------

async function syncVariantsBidirectional(
  product: any,
  brandId: number,
  wcProduct: any,
  wcVariations: any[],
  storeUrl: string,
  wcKey: string,
  wcSecret: string,
  t?: Transaction,
  syncLocationId?: number | null,
): Promise<void> {
  const trackInventory: boolean = !!product.track_inventory;
  // Ensure attributes exist on dashboard (from WC)
  const attrByName = new Map<string, { attr: any; valueMap: Map<string, any> }>();
  for (const wcAttr of (wcProduct.attributes ?? []).filter((a: any) => a.variation)) {
    const attrName = wcAttr.name?.trim();
    if (!attrName) continue;
    const [attr] = await ProductAttribute.findOrCreate({
      where: { product_id: product.id, name: attrName },
      defaults: { brand_id: brandId, product_id: product.id, name: attrName, sort_order: 0 },
      transaction: t,
    });
    const valueMap = new Map<string, any>();
    for (const optionValue of (wcAttr.options ?? [])) {
      const val = optionValue?.trim();
      if (!val) continue;
      const [pav] = await ProductAttributeValue.findOrCreate({
        where: { attribute_id: attr.id, value: val },
        defaults: { attribute_id: attr.id, value: val, sort_order: 0 },
        transaction: t,
      });
      valueMap.set(val.toLowerCase(), pav);
    }
    attrByName.set(attrName.toLowerCase(), { attr, valueMap });
  }

  const existingVariants: any[] = await ProductVariant.findAll({
    where: { product_id: product.id },
    include: [{ model: ProductImage, as: 'image', attributes: ['id', 'path', 'woocommerce_image_id'], required: false }],
    transaction: t,
  });
  const matchedDashVarIds = new Set<number>();

  // Process WC variations
  for (const wcv of wcVariations) {
    let variant: any = existingVariants.find((v: any) => v.woocommerce_id === wcv.id);
    if (!variant && wcv.sku) {
      variant = existingVariants.find((v: any) => v.sku && v.sku === wcv.sku);
    }

    if (variant) {
      // Matched variant: fill-only per field, skip conflicts
      matchedDashVarIds.add(variant.id);
      let changed = false;
      const wcChanges: any = {};

      const skuStatus = fieldStatus(variant.sku, wcv.sku);
      if (skuStatus === 'fill_dashboard') { variant.sku = wcv.sku; changed = true; }
      else if (skuStatus === 'fill_wc' || skuStatus === 'conflict') { wcChanges.sku = variant.sku; }

      const dpPrice = variant.price_override != null ? parseFloat(String(variant.price_override)).toFixed(2) : null;
      const wcPrice = wcv.price ? parseFloat(wcv.price).toFixed(2) : null;
      const priceStatus = fieldStatus(dpPrice, wcPrice);
      if (priceStatus === 'fill_dashboard') { variant.price_override = parseFloat(wcv.price); changed = true; }
      else if (priceStatus === 'fill_wc' || priceStatus === 'conflict') { wcChanges.regular_price = String(variant.price_override); }

      const dpStatusWc = variant.status ? normalizeStatus(variant.status) : null;
      const statusStatus = fieldStatus(dpStatusWc, wcv.status);
      if (statusStatus === 'fill_dashboard') { variant.status = wcv.status === 'publish' ? 'active' : 'inactive'; changed = true; }
      else if (statusStatus === 'fill_wc' || statusStatus === 'conflict') { wcChanges.status = normalizeStatus(variant.status); }

      if (!variant.woocommerce_id) { variant.woocommerce_id = wcv.id; changed = true; }

      // Variant image fill (bidirectional)
      const wcImageId: number | null = wcv.image?.id ?? null;
      const dpImageWcId: number | null = variant.image?.woocommerce_image_id ?? null;
      if (!variant.image_id && wcImageId) {
        // WC has image, dashboard doesn't → fill dashboard (import if necessary)
        const matchedImg = await resolveOrImportVariantImage(product.id, wcv.image, t);
        if (matchedImg) {
          variant.image_id = (matchedImg as any).id;
          variant.image = matchedImg;
          changed = true;
        }
      } else if (variant.image_id && !wcImageId) {
        // Dashboard has image, WC doesn't → fill WC
        if (variant.image) {
          if (dpImageWcId) {
            wcChanges.image = { id: dpImageWcId };
          } else if (variant.image.path && !variant.image.path.includes('localhost') && !variant.image.path.includes('127.0.0.1')) {
            wcChanges.image = { src: variant.image.path };
          }
        }
      }

      if (changed) await variant.save({ transaction: t });

      if (trackInventory && syncLocationId != null) {
        const varQty = await getInventoryQty(product.id, syncLocationId, variant.id);
        wcChanges.manage_stock = true;
        wcChanges.stock_quantity = varQty;
      }

      if (Object.keys(wcChanges).length > 0) {
        await wcRequest(
          `${storeUrl}/wp-json/wc/v3/products/${wcProduct.id}/variations/${wcv.id}`,
          wcKey, wcSecret, 'PUT', wcChanges,
        );
      }

      // Additive attribute sync
      const newAvIds: number[] = [];
      for (const wcAttrOption of (wcv.attributes ?? [])) {
        const attrName = wcAttrOption.name?.trim()?.toLowerCase();
        const optionVal = wcAttrOption.option?.trim();
        if (!attrName || !optionVal) continue;
        const entry = attrByName.get(attrName);
        if (!entry) continue;
        const pav = entry.valueMap.get(optionVal.toLowerCase());
        if (pav) newAvIds.push(pav.id);
      }
      if (newAvIds.length > 0) {
        const existing = await ProductVariantAttribute.findAll({ where: { variant_id: variant.id }, transaction: t });
        const existingAvIds = existing.map((r: any) => r.attribute_value_id);
        const toAdd = newAvIds.filter((id) => !existingAvIds.includes(id));
        if (toAdd.length > 0) {
          await ProductVariantAttribute.bulkCreate(
            toAdd.map((avId) => ({ variant_id: variant.id, attribute_value_id: avId })),
            { ignoreDuplicates: true, transaction: t },
          );
        }
      }
    } else {
      // WC-only variation: create on dashboard
      let newImageId: number | null = null;
      if (wcv.image?.id) {
        const matchedImg = await resolveOrImportVariantImage(product.id, wcv.image, t);
        if (matchedImg) newImageId = (matchedImg as any).id;
      }
      const created = await ProductVariant.create({
        product_id: product.id,
        sku: wcv.sku || null,
        price_override: wcv.price ? parseFloat(wcv.price) : null,
        status: wcv.status === 'publish' ? 'active' : 'inactive',
        woocommerce_id: wcv.id,
        image_id: newImageId,
      } as any, { transaction: t });

      const newAvIds: number[] = [];
      for (const wcAttrOption of (wcv.attributes ?? [])) {
        const attrName = wcAttrOption.name?.trim()?.toLowerCase();
        const optionVal = wcAttrOption.option?.trim();
        if (!attrName || !optionVal) continue;
        const entry = attrByName.get(attrName);
        if (!entry) continue;
        const pav = entry.valueMap.get(optionVal.toLowerCase());
        if (pav) newAvIds.push(pav.id);
      }
      if (newAvIds.length > 0) {
        await ProductVariantAttribute.bulkCreate(
          newAvIds.map((avId) => ({ variant_id: created.id, attribute_value_id: avId })),
          { ignoreDuplicates: true, transaction: t },
        );
      }
    }
  }

  // Push dashboard-only variants to WC (only if WC product is already variable)
  if (wcProduct.type === 'variable') {
    const dashboardOnlyVariants = existingVariants.filter((v: any) => !matchedDashVarIds.has(v.id));
    for (const dv of dashboardOnlyVariants) {
      const variantAttrs: any[] = await ProductVariantAttribute.findAll({
        where: { variant_id: dv.id },
        include: [{
          model: ProductAttributeValue, as: 'attributeValue',
          include: [{ model: ProductAttribute, as: 'attribute', attributes: ['id', 'name'] }],
        }],
        transaction: t,
      } as any);
      const attrs = variantAttrs.map((va: any) => ({
        attribute: va.attributeValue?.attribute?.name ?? 'Attribute',
        option: va.attributeValue?.value ?? '',
      }));

      const dvImage = dv.image;
      const dvImagePayload = dvImage
        ? (dvImage.woocommerce_image_id
          ? { id: dvImage.woocommerce_image_id }
          : (dvImage.path && !dvImage.path.includes('localhost') && !dvImage.path.includes('127.0.0.1')
            ? { src: dvImage.path }
            : null))
        : null;
      const dvPayload: any = {
        sku: dv.sku ?? '',
        status: normalizeStatus(dv.status ?? 'active'),
        attributes: attrs,
        ...buildVariantPricePayload(dv, product),
        ...(dvImagePayload ? { image: dvImagePayload } : {}),
      };
      if (trackInventory && syncLocationId != null) {
        const dvQty = await getInventoryQty(product.id, syncLocationId, dv.id);
        dvPayload.manage_stock = true;
        dvPayload.stock_quantity = dvQty;
      }
      const result = await wcRequest(
        `${storeUrl}/wp-json/wc/v3/products/${wcProduct.id}/variations`,
        wcKey, wcSecret, 'POST', dvPayload,
      );
      if (result.status >= 200 && result.status < 300) {
        await ProductVariant.update({ woocommerce_id: result.body.id }, { where: { id: dv.id }, transaction: t });
      }
    }
  }

  if (!product.has_variants) {
    product.has_variants = true;
    await product.save({ transaction: t });
  }
}

// ---------------------------------------------------------------------------
// GET /api/woocommerce-sync/preview
// ---------------------------------------------------------------------------

export const getWoocommerceSyncPreview = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const showIgnored = req.query['showIgnored'] === 'true';

    const brand = await Brand.findByPk(brandId);
    if (!brand) return res.status(404).json({ error: 'Brand not found' });
    if (!brand.woocommerce_enabled) {
      return res.status(400).json({ error: 'WooCommerce integration is not enabled for this brand.' });
    }
    const { woocommerce_url, woocommerce_consumer_key, woocommerce_consumer_secret } = brand;
    if (!woocommerce_url || !woocommerce_consumer_key || !woocommerce_consumer_secret) {
      return res.status(400).json({ error: 'WooCommerce credentials are not configured.' });
    }

    let storeUrl: string;
    try {
      storeUrl = await validateAndNormalizeUrl(woocommerce_url);
    } catch (urlErr: any) {
      return res.status(400).json({ error: urlErr.message });
    }
    const [wcProductsResult, wcCategoriesResult, externalIgnoreRecords] = await Promise.all([
      fetchAllWcPages(`${storeUrl}/wp-json/wc/v3/products`, woocommerce_consumer_key, woocommerce_consumer_secret),
      fetchAllWcPages(`${storeUrl}/wp-json/wc/v3/products/categories`, woocommerce_consumer_key, woocommerce_consumer_secret),
      SyncIgnoreExternal.findAll({ where: { brand_id: brandId, integration: 'woocommerce' } }),
    ]);

    const [dashboardProducts, dashboardCategories] = await Promise.all([
      Product.findAll({
        where: { brand_id: brandId, status: { [Op.ne]: 'archived' } },
        include: [
          { model: ProductImage, as: 'images', attributes: ['id', 'path', 'sort_order', 'woocommerce_image_id', 'is_primary'], separate: true, order: [['sort_order', 'ASC']] },
          { model: ProductCategory, as: 'categories', attributes: ['id', 'name', 'color', 'woocommerce_id'], through: { attributes: [] } },
          {
            model: ProductVariant, as: 'variants',
            include: [
              {
                model: ProductAttributeValue, as: 'attributeValues',
                include: [{ model: ProductAttribute, as: 'attribute', attributes: ['id', 'name'] }],
              },
            ],
          },
        ],
      }),
      ProductCategory.findAll({ where: { brand_id: brandId, deleted_at: { [Op.is as any]: null } } }),
    ]);

    // Build ignore sets
    const ignoredExternalProductIds = new Set<string>();
    const ignoredExternalCategoryIds = new Set<string>();
    for (const rec of externalIgnoreRecords) {
      if (rec.item_type === 'product') ignoredExternalProductIds.add(rec.external_id);
      else ignoredExternalCategoryIds.add(rec.external_id);
    }

    const allDashProducts = dashboardProducts.map((p) => p.toJSON());
    const allDashCategories = dashboardCategories.map((c) => c.toJSON());
    const allWcProducts = wcProductsResult.items;
    const allWcCategories = wcCategoriesResult.items;

    // Filter or annotate depending on showIgnored
    const filteredDashProducts = showIgnored
      ? allDashProducts.map((p: any) => ({ ...p, is_ignored: p.ignore_woocommerce_sync === true }))
      : allDashProducts.filter((p: any) => !p.ignore_woocommerce_sync);

    const filteredDashCategories = showIgnored
      ? allDashCategories.map((c: any) => ({ ...c, is_ignored: c.ignore_woocommerce_sync === true }))
      : allDashCategories.filter((c: any) => !c.ignore_woocommerce_sync);

    const filteredWcProducts = showIgnored
      ? allWcProducts.map((p: any) => ({ ...p, is_ignored: ignoredExternalProductIds.has(String(p.id)) }))
      : allWcProducts.filter((p: any) => !ignoredExternalProductIds.has(String(p.id)));

    const filteredWcCategories = showIgnored
      ? allWcCategories.map((c: any) => ({ ...c, is_ignored: ignoredExternalCategoryIds.has(String(c.id)) }))
      : allWcCategories.filter((c: any) => !ignoredExternalCategoryIds.has(String(c.id)));

    const warnings: string[] = [];
    if (wcProductsResult.truncated) {
      warnings.push(`Only the first ${WC_PAGE_LIMIT} WooCommerce products were loaded. Some products may not appear in the preview.`);
    }
    if (wcCategoriesResult.truncated) {
      warnings.push(`Only the first ${WC_PAGE_LIMIT} WooCommerce categories were loaded. Some categories may not appear in the preview.`);
    }

    const matchResult = await excludeLockedFromPreview(brandId, matchProducts(filteredDashProducts, filteredWcProducts), warnings);

    // Fetch WC variations for matched variable products to preview variant-level fills
    const variationsMap = new Map<number, any[]>();
    const variablePairs = matchResult.matched.filter(
      (m) => m.dashboard_product.has_variants || m.wc_product.type === 'variable',
    );
    if (variablePairs.length > 0) {
      await Promise.all(variablePairs.map(async (pair) => {
        const result = await fetchAllWcPages(
          `${storeUrl}/wp-json/wc/v3/products/${pair.wc_product.id}/variations`,
          woocommerce_consumer_key, woocommerce_consumer_secret,
        );
        variationsMap.set(pair.wc_product.id, result.items);
      }));
    }

    // Enrich field summaries with variant fills
    const enrichedMatched = matchResult.matched.map((m) => {
      const wcVariations = variationsMap.get(m.wc_product.id);
      if (!wcVariations || wcVariations.length === 0) return m;
      const varFills = computeVariantFillsWc(m.dashboard_product.variants ?? [], wcVariations);
      if (varFills.fills_to_dashboard.length === 0 && varFills.fills_to_wc.length === 0) return m;
      return {
        ...m,
        field_summary: {
          conflicts: [...m.field_summary.conflicts, ...varFills.conflicts],
          fills_to_dashboard: [...m.field_summary.fills_to_dashboard, ...varFills.fills_to_dashboard],
          fills_to_wc: [...m.field_summary.fills_to_wc, ...varFills.fills_to_wc],
        },
      };
    });

    return res.json({
      warnings,
      products: { ...matchResult, matched: enrichedMatched },
      categories: matchCategories(filteredDashCategories, filteredWcCategories),
    });
  } catch (err: any) {
    console.error('WooCommerce sync preview error:', err);
    const isTimeout = err?.message?.includes('timed out');
    if (isTimeout) return res.status(502).json({ error: 'Connection to WooCommerce timed out.' });
    return res.status(500).json({ error: 'Failed to fetch WooCommerce sync preview.' });
  }
};

// ---------------------------------------------------------------------------
// POST /api/woocommerce-sync/sync
// Body: {
//   matched_products: { dashboard_product_id: number; wc_product_id: number }[],
//   wc_products_to_import: number[],
//   dashboard_products_to_push: number[],
//   matched_categories: { dashboard_category_id: number; wc_category_id: number }[],
//   wc_categories_to_import: number[],
//   dashboard_categories_to_push: number[],
// }
// ---------------------------------------------------------------------------

export const executeWoocommerceSync = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const brand = await Brand.findByPk(brandId);
    if (!brand) return res.status(404).json({ error: 'Brand not found' });
    if (!brand.woocommerce_enabled) {
      return res.status(400).json({ error: 'WooCommerce integration is not enabled for this brand.' });
    }
    const { woocommerce_url, woocommerce_consumer_key, woocommerce_consumer_secret } = brand;
    if (!woocommerce_url || !woocommerce_consumer_key || !woocommerce_consumer_secret) {
      return res.status(400).json({ error: 'WooCommerce credentials are not configured.' });
    }

    let storeUrl: string;
    try {
      storeUrl = await validateAndNormalizeUrl(woocommerce_url);
    } catch (urlErr: any) {
      return res.status(400).json({ error: urlErr.message });
    }
    const wcKey = woocommerce_consumer_key;
    const wcSecret = woocommerce_consumer_secret;

    const {
      matched_products = [],
      wc_products_to_import = [],
      dashboard_products_to_push = [],
      matched_categories = [],
      wc_categories_to_import = [],
      dashboard_categories_to_push = [],
      itemsToIgnore = [],
      itemsToUnignore = [],
    } = req.body;

    const results = {
      products_synced: 0,
      products_imported: 0,
      products_pushed: 0,
      categories_synced: 0,
      categories_imported: 0,
      categories_pushed: 0,
      errors: [] as string[],
    };

    // -------------------------------------------------------------------------
    // CATEGORIES — sync first so links are ready for product category mapping
    // -------------------------------------------------------------------------

    for (const match of matched_categories) {
      try {
        const wcResult = await wcRequest(
          `${storeUrl}/wp-json/wc/v3/products/categories/${match.wc_category_id}`,
          wcKey, wcSecret, 'GET',
        );
        if (wcResult.status !== 200) {
          results.errors.push(`Could not fetch WC category #${match.wc_category_id}`);
          continue;
        }
        const wcc = wcResult.body;

        let dashChanged = false;
        const wcChanges: any = {};

        await sequelize.transaction(async (t: Transaction) => {
          const dc = await ProductCategory.findOne({ where: { id: match.dashboard_category_id, brand_id: brandId }, transaction: t });
          if (!dc) return;

          const nameStatus = fieldStatus(dc.name, wcc.name);
          if (nameStatus === 'fill_dashboard') { dc.name = wcc.name; dashChanged = true; }
          else if (nameStatus === 'fill_wc' || nameStatus === 'conflict') { wcChanges.name = dc.name; }

          if (!dc.description && wcc.description) { dc.description = wcc.description; dashChanged = true; }
          else if (dc.description) { wcChanges.description = dc.description; }

          const slugStatus = fieldStatus(dc.slug, wcc.slug);
          if (slugStatus === 'fill_dashboard') { dc.slug = wcc.slug; dashChanged = true; }
          else if (slugStatus === 'fill_wc' || slugStatus === 'conflict') { wcChanges.slug = dc.slug; }

          if (!dc.woocommerce_id) { dc.woocommerce_id = wcc.id; dashChanged = true; }

          if (dashChanged) await dc.save({ transaction: t });
        });

        if (Object.keys(wcChanges).length > 0) {
          await wcRequest(`${storeUrl}/wp-json/wc/v3/products/categories/${wcc.id}`, wcKey, wcSecret, 'PUT', wcChanges);
        }
        results.categories_synced++;
      } catch (e: any) {
        results.errors.push(`Error syncing category #${match.dashboard_category_id}: ${e.message}`);
      }
    }

    for (const wcCatId of wc_categories_to_import) {
      try {
        const wcResult = await wcRequest(
          `${storeUrl}/wp-json/wc/v3/products/categories/${wcCatId}`,
          wcKey, wcSecret, 'GET',
        );
        if (wcResult.status !== 200) {
          results.errors.push(`Could not fetch WC category #${wcCatId}`);
          continue;
        }
        const wcc = wcResult.body;
        await sequelize.transaction(async (t: Transaction) => {
          // If a soft-deleted record with this woocommerce_id already exists, restore it
          const existing = await ProductCategory.findOne({
            where: { brand_id: brandId, woocommerce_id: wcc.id },
            transaction: t,
          });
          if (existing) {
            await existing.update({
              name: wcc.name,
              slug: wcc.slug || null,
              description: wcc.description ?? null,
              deleted_at: null,
            } as any, { transaction: t });
          } else {
            await ProductCategory.create({
              brand_id: brandId,
              name: wcc.name,
              slug: wcc.slug || null,
              description: wcc.description ?? null,
              woocommerce_id: wcc.id,
            } as any, { transaction: t });
          }
        });
        results.categories_imported++;
      } catch (e: any) {
        results.errors.push(`Error importing WC category #${wcCatId}: ${e.message}`);
      }
    }

    for (const catId of dashboard_categories_to_push) {
      try {
        const dc = await ProductCategory.findOne({ where: { id: catId, brand_id: brandId } });
        if (!dc) continue;
        const payload: any = { name: dc.name };
        if (dc.slug) payload.slug = dc.slug;
        if (dc.description) payload.description = dc.description;
        const result = await wcRequest(`${storeUrl}/wp-json/wc/v3/products/categories`, wcKey, wcSecret, 'POST', payload);
        if (result.status >= 200 && result.status < 300) {
          await sequelize.transaction(async (t: Transaction) => {
            dc.woocommerce_id = result.body.id;
            await dc.save({ transaction: t });
          });
          results.categories_pushed++;
        } else {
          results.errors.push(`Failed to push category "${dc.name}": HTTP ${result.status}`);
        }
      } catch (e: any) {
        results.errors.push(`Error pushing category: ${e.message}`);
      }
    }

    // -------------------------------------------------------------------------
    // PRODUCTS
    // -------------------------------------------------------------------------

    const fetchProductWithDetails = async (productId: number) => {
      return Product.findOne({
        where: { id: productId, brand_id: brandId },
        include: [
          { model: ProductImage, as: 'images', attributes: ['id', 'path', 'sort_order', 'woocommerce_image_id', 'is_primary'], separate: true, order: [['sort_order', 'ASC']] },
          { model: ProductCategory, as: 'categories', attributes: ['id', 'name', 'color', 'woocommerce_id'], through: { attributes: [] } },
          {
            model: ProductVariant, as: 'variants',
            include: [
              {
                model: ProductVariantAttribute, as: 'variantAttributes',
                include: [{ model: ProductAttributeValue, as: 'attributeValue', include: [{ model: ProductAttribute, as: 'attribute', attributes: ['id', 'name'] }] }],
              },
            ],
          },
        ],
      });
    };

    // Locked (over plan limit) and archived products must not be synced or pushed
    const unsyncable = await getUnsyncableProductIds(brandId);
    const requestedIds: number[] = [
      ...matched_products.map((m: any) => m.dashboard_product_id),
      ...dashboard_products_to_push,
    ].map(Number);
    const lockedCount = requestedIds.filter((id) => unsyncable.locked.has(id)).length;
    if (lockedCount > 0) {
      results.errors.push(`Skipped ${lockedCount} locked product(s): your plan's merch product limit has been reached. Upgrade your plan or delete other products to unlock them.`);
    }
    const isSyncable = (id: any) => !unsyncable.locked.has(Number(id)) && !unsyncable.archived.has(Number(id));
    const syncableMatches = matched_products.filter((m: any) => isSyncable(m.dashboard_product_id));
    const syncablePushes = dashboard_products_to_push.filter(isSyncable);

    // Sync matched products (fill-only per field, skip conflicts)
    for (const match of syncableMatches) {
      try {
        const wcResult = await wcRequest(
          `${storeUrl}/wp-json/wc/v3/products/${match.wc_product_id}`,
          wcKey, wcSecret, 'GET',
        );
        if (wcResult.status !== 200) {
          results.errors.push(`Could not fetch WC product #${match.wc_product_id}`);
          continue;
        }
        const wcp = wcResult.body;

        const wcChanges: any = {};
        let dp: any;

        // Pre-fetch WC variations before opening the transaction (external HTTP call)
        let wcVariations: any[] = [];
        if (wcp.type === 'variable') {
          wcVariations = (await fetchAllWcPages(
            `${storeUrl}/wp-json/wc/v3/products/${wcp.id}/variations`,
            wcKey, wcSecret,
          )).items;
        }

        // If WC reports a variable product with no variations at all, it's broken data —
        // flip it to simple so downstream logic doesn't try to sync non-existent variants.
        if (wcp.type === 'variable' && wcVariations.length === 0) {
          wcp.type = 'simple';
          wcChanges.type = 'simple';
        }

        // If WC has exactly 1 variation with no attribute values, it's a simple product
        // that was incorrectly created as variable. Convert it: delete the variation and
        // treat WC as simple so the dashboard is not infected with a spurious variant row.
        // dp.has_variants is not relevant here — the detection is purely WC-side.
        const wcIsSingleNoAttrVariant =
          wcp.type === 'variable' &&
          wcVariations.length === 1 &&
          (wcVariations[0].attributes ?? []).length === 0;
        if (wcIsSingleNoAttrVariant) {
          await wcRequest(
            `${storeUrl}/wp-json/wc/v3/products/${wcp.id}/variations/${wcVariations[0].id}?force=true`,
            wcKey, wcSecret, 'DELETE',
          );
          wcVariations = [];
          wcp.type = 'simple';
          wcChanges.type = 'simple';
        }

        await sequelize.transaction(async (t: Transaction) => {
          dp = await Product.findOne({ where: { id: match.dashboard_product_id, brand_id: brandId }, transaction: t });
          if (!dp) return;

          let dashChanged = false;

          const nameStatus = fieldStatus(dp.name, wcp.name);
          if (nameStatus === 'fill_dashboard') { dp.name = wcp.name; dashChanged = true; }
          else if (nameStatus === 'fill_wc' || nameStatus === 'conflict') { wcChanges.name = dp.name; }

          const skuStatus = fieldStatus(dp.sku, wcp.sku);
          if (skuStatus === 'fill_dashboard') { dp.sku = wcp.sku; dashChanged = true; }
          else if (skuStatus === 'fill_wc' || skuStatus === 'conflict') { wcChanges.sku = dp.sku; }

          const dpPrice = dp.price != null ? parseFloat(String(dp.price)).toFixed(2) : null;
          const wcPrice = wcp.price ? parseFloat(wcp.price).toFixed(2) : null;
          const priceStatus = fieldStatus(dpPrice, wcPrice);
          if (priceStatus === 'fill_dashboard') { dp.price = parseFloat(wcp.price); dashChanged = true; }
          else if (priceStatus === 'fill_wc' || priceStatus === 'conflict') { wcChanges.regular_price = String(dp.price); }

          if (!dp.description && wcp.description) { dp.description = wcp.description; dashChanged = true; }
          else if (dp.description) { wcChanges.description = dp.description; }

          const dpStatusWc = dp.status ? normalizeStatus(dp.status) : null;
          const statusStatus = fieldStatus(dpStatusWc, wcp.status);
          if (statusStatus === 'fill_dashboard') { dp.status = wcp.status === 'publish' ? 'active' : 'inactive'; dashChanged = true; }
          else if (statusStatus === 'fill_wc' || statusStatus === 'conflict') { wcChanges.status = normalizeStatus(dp.status); }

          // Shipping class
          const shippingStatus = fieldStatus((dp as any).woocommerce_shipping_class ?? null, wcp.shipping_class || null);
          if (shippingStatus === 'fill_dashboard') { (dp as any).woocommerce_shipping_class = wcp.shipping_class; dashChanged = true; }
          else if (shippingStatus === 'fill_wc' || shippingStatus === 'conflict') { wcChanges.shipping_class = (dp as any).woocommerce_shipping_class; }

          // Tags
          const dashTagNames: string[] = (dp as any).woocommerce_tags
            ? (() => { try { return JSON.parse((dp as any).woocommerce_tags); } catch { return []; } })()
            : [];
          const wcTagNames: string[] = Array.isArray(wcp.tags) ? wcp.tags.map((t: any) => t.name) : [];
          const dashTagStr = dashTagNames.slice().sort().join(',');
          const wcTagStr = wcTagNames.slice().sort().join(',');
          const tagsStatus = fieldStatus(dashTagStr || null, wcTagStr || null);
          if (tagsStatus === 'fill_dashboard') {
            (dp as any).woocommerce_tags = JSON.stringify(wcTagNames);
            dashChanged = true;
          } else if (tagsStatus === 'fill_wc' || tagsStatus === 'conflict') {
            wcChanges.tags = dashTagNames.map((name: string) => ({ name }));
          }

          // Original price / sale price
          const dashOriginal = (dp as any).woocommerce_original_price != null
            ? parseFloat(String((dp as any).woocommerce_original_price)).toFixed(2)
            : null;
          const wcSalePriceFill = wcp.sale_price ? parseFloat(wcp.sale_price).toFixed(2) : null;
          const wcRegularFill = wcp.regular_price ? parseFloat(wcp.regular_price).toFixed(2) : null;
          const wcOriginalVal = wcSalePriceFill ? wcRegularFill : null;
          const originalStatus = fieldStatus(dashOriginal, wcOriginalVal);
          if (originalStatus === 'fill_dashboard') {
            // WC has a sale setup: pull regular → woocommerce_original_price, sale → dp.price
            (dp as any).woocommerce_original_price = parseFloat(wcp.regular_price);
            if (wcp.sale_price) { dp.price = parseFloat(wcp.sale_price); }
            dashChanged = true;
          } else if (originalStatus === 'fill_wc' || originalStatus === 'conflict') {
            wcChanges.regular_price = String((dp as any).woocommerce_original_price);
            wcChanges.sale_price = dp.price != null ? String(dp.price) : '';
          }

          // Always ensure matched products are visible in the shop
          if (wcp.catalog_visibility !== 'visible') { wcChanges.catalog_visibility = 'visible'; }

          if (!dp.woocommerce_id) { dp.woocommerce_id = wcp.id; dashChanged = true; }
          if (!dp.sync_to_woocommerce) { dp.sync_to_woocommerce = true; dashChanged = true; }

          // manage_stock fill to dashboard (simple products only).
          // fill_wc / conflict are handled post-transaction by the manage_stock block below.
          if (!dp.has_variants && wcp.type !== 'variable') {
            const manageStockStatus = fieldStatus(
              dp.track_inventory === true ? 'true' : null,
              wcp.manage_stock === true ? 'true' : null,
            );
            if (manageStockStatus === 'fill_dashboard') { dp.track_inventory = true; dashChanged = true; }
          }

          if (dashChanged) await dp.save({ transaction: t });

          // Images fill (download to S3 outside the transaction below; collect here)
          const existingImages = await ProductImage.findAll({ where: { product_id: dp.id }, transaction: t });
          if (existingImages.length === 0 && Array.isArray(wcp.images) && wcp.images.length > 0) {
            // Will download after transaction — store wcp.images reference for post-tx processing
            (dp as any).__wcImagesToDownload = wcp.images;
          } else if (existingImages.length > 0 && (!wcp.images || wcp.images.length === 0)) {
            // WC has no images — push dashboard images
            wcChanges.images = existingImages
              .filter((img: any) => img.path?.startsWith('http'))
              .map((img: any) => ({ src: img.path }));
          }

          // Variant sync inside the same transaction so product + variants are atomic
          if (wcp.type === 'variable' || dp.has_variants) {
            const varSyncLocId = dp.track_inventory
              ? await getSyncLocationId((dp as any).woocommerce_inventory_location_id, brandId)
              : null;
            await syncVariantsBidirectional(dp, brandId, wcp, wcVariations, storeUrl, wcKey, wcSecret, t, varSyncLocId);
          }
        });

        if (!dp) continue;

        // If WC is variable but dashboard product is now simple, delete all WC variations
        // and convert the WC product to simple.
        if (wcp.type === 'variable' && !dp.has_variants) {
          for (const wcv of wcVariations) {
            await wcRequest(
              `${storeUrl}/wp-json/wc/v3/products/${wcp.id}/variations/${wcv.id}?force=true`,
              wcKey, wcSecret, 'DELETE',
            );
          }
          wcChanges.type = 'simple';
        }

        // Variable products must never have manage_stock on the top-level product
        const isVariableProduct = wcp.type === 'variable' || dp.has_variants;
        if (isVariableProduct) {
          wcChanges.manage_stock = false;
        } else if ((dp as any).track_inventory) {
          // If track_inventory is enabled on a simple product, push dashboard inventory to WC
          const syncLocId = await getSyncLocationId((dp as any).woocommerce_inventory_location_id, brandId);
          if (syncLocId != null) {
            const qty = await getInventoryQty((dp as any).id, syncLocId, null);
            wcChanges.manage_stock = true;
            wcChanges.stock_quantity = qty;
          }
        }

        if (Object.keys(wcChanges).length > 0) {
          const putResult = await wcRequest(`${storeUrl}/wp-json/wc/v3/products/${wcp.id}`, wcKey, wcSecret, 'PUT', wcChanges);
          if (putResult.status === 404 || (putResult.body?.code ?? '').includes('invalid_id')) {
            console.warn(`[syncController] WC product ${wcp.id} no longer exists — clearing woocommerce_id from product ${dp.id}`);
            await Product.update({ woocommerce_id: null }, { where: { id: dp.id } });
          } else if (putResult.status >= 200 && putResult.status < 300 && wcChanges.images) {
            // Images were pushed — save the returned WC image IDs
            const freshImages = await ProductImage.findAll({
              where: { product_id: dp.id },
              order: [['sort_order', 'ASC']],
            });
            await syncWcImageIds(
              freshImages.map((img: any) => img.toJSON()),
              putResult.body?.images,
            );
          }
        }

        // Download WC images to S3 (done outside transaction to avoid long-running tx)
        if (dp && (dp as any).__wcImagesToDownload?.length > 0) {
          const wcImages: any[] = (dp as any).__wcImagesToDownload;
          const sortBase = await ProductImage.max<number, ProductImage>('sort_order', { where: { product_id: dp.id } }) ?? -1;
          for (let i = 0; i < wcImages.length; i++) {
            const img = wcImages[i];
            if (!img.src?.startsWith('http')) continue;
            const stored = await downloadImageToS3(img.src, brandId, dp.id);
            if (stored) {
              await ProductImage.create({
                product_id: dp.id, path: stored.url, file_size: stored.size, sort_order: (sortBase as number) + 1 + i,
                woocommerce_image_id: img.id ?? null,
              } as any);
            }
          }
        }

        results.products_synced++;
      } catch (e: any) {
        results.errors.push(`Error syncing product #${match.dashboard_product_id}: ${e.message}`);
      }
    }

    // Import WC-only products
    // Imports create products, so they stop once the plan's merch product limit is reached
    const reportLimitReached = (index: number, limit: number) => {
      results.errors.push(`Skipped importing ${wc_products_to_import.length - index} product(s): your plan's limit of ${limit} merch products has been reached. Upgrade your plan or delete products to free up slots.`);
    };
    for (const [index, wcId] of wc_products_to_import.entries()) {
      try {
        // Early check, so nothing is fetched for a product that cannot be saved
        const slots = await getRemainingProductSlots(brandId);
        if (slots && slots.remaining <= 0) {
          reportLimitReached(index, slots.limit);
          break;
        }
        const wcResult = await wcRequest(`${storeUrl}/wp-json/wc/v3/products/${wcId}`, wcKey, wcSecret, 'GET');
        if (wcResult.status !== 200) {
          results.errors.push(`Could not fetch WC product #${wcId}`);
          continue;
        }
        const wcp = wcResult.body;

        // Pre-fetch WC variations before opening the transaction (external HTTP call)
        let varDetails: any[] = [];
        if (wcp.type === 'variable') {
          varDetails = (await fetchAllWcPages(
            `${storeUrl}/wp-json/wc/v3/products/${wcp.id}/variations`,
            wcKey, wcSecret,
          )).items;
        }

        let created: any;
        await sequelize.transaction(async (t: Transaction) => {
          await claimProductSlot(brandId, t);
          created = await Product.create({
            brand_id: brandId,
            name: wcp.name,
            description: wcp.description ?? null,
            sku: wcp.sku || null,
            price: wcp.price ? parseFloat(wcp.price) : null,
            status: wcp.status === 'publish' ? 'active' : 'inactive',
            has_variants: wcp.type === 'variable',
            woocommerce_id: wcp.id,
            sync_to_woocommerce: true,
          } as any, { transaction: t });

          if (Array.isArray(wcp.categories)) {
            for (const wcCat of wcp.categories) {
              const dbCat = await ProductCategory.findOne({
                where: { brand_id: brandId, woocommerce_id: wcCat.id, deleted_at: { [Op.is as any]: null } },
                transaction: t,
              });
              if (dbCat) {
                await ProductProductCategory.create({
                  product_id: created.id,
                  category_id: dbCat.id,
                } as any, { transaction: t });
              }
            }
          }

          if (wcp.type === 'variable') {
            await syncVariantsFromWc(created, brandId, wcp, varDetails, t);
          }
        });

        // Download WC images to S3 after the transaction (external side effect)
        if (Array.isArray(wcp.images) && wcp.images.length > 0) {
          for (let i = 0; i < wcp.images.length; i++) {
            const img = wcp.images[i];
            if (!img.src?.startsWith('http')) continue;
            const stored = await downloadImageToS3(img.src, brandId, created.id);
            if (stored) {
              await ProductImage.create({
                product_id: created.id, path: stored.url, file_size: stored.size, sort_order: i,
                woocommerce_image_id: img.id ?? null,
              } as any);
            }
          }
        }

        results.products_imported++;
      } catch (e: any) {
        if (e instanceof ProductLimitReachedError) {
          reportLimitReached(index, e.limit);
          break;
        }
        results.errors.push(`Error importing WC product #${wcId}: ${e.message}`);
      }
    }

    // Push dashboard-only products to WC
    for (const productId of syncablePushes) {
      try {
        const dp = await fetchProductWithDetails(productId);
        if (!dp) continue;
        const dpJson = dp.toJSON() as any;

        // Fetch inventory for the product's sync location if track_inventory is enabled
        let syncLocationId: number | null = null;
        let productInventoryQty: number | null = null;
        if (dpJson.track_inventory) {
          syncLocationId = await getSyncLocationId(dpJson.woocommerce_inventory_location_id, brandId);
          if (syncLocationId != null) {
            productInventoryQty = await getInventoryQty(dpJson.id, syncLocationId, null);
          }
        }

        const payload = buildWcProductPayload(dpJson, storeUrl, productInventoryQty);
        const result = await wcRequest(`${storeUrl}/wp-json/wc/v3/products`, wcKey, wcSecret, 'POST', payload);
        if (result.status < 200 || result.status >= 300) {
          const wcMsg = result.body?.message || result.body?.code || JSON.stringify(result.body);
          results.errors.push(`Failed to create WC product for "${dp.name}": HTTP ${result.status} — ${wcMsg}`);
          continue;
        }

        const wcProductId: number = result.body.id;

        // Push each variant via separate POST /products/:id/variations (WC ignores variations in product body)
        const variantWcIdMap = new Map<number, number>(); // dashVariantId -> wcVariationId
        if (dpJson.has_variants && dpJson.variants?.length > 0) {
          for (const v of dpJson.variants) {
            const attrs = (v.variantAttributes ?? []).map((va: any) => ({
              name: va.attributeValue?.attribute?.name ?? 'Attribute',
              option: va.attributeValue?.value ?? '',
            }));
            const varPayload: any = {
              sku: v.sku ?? '',
              status: v.status === 'active' ? 'publish' : 'draft',
              attributes: attrs,
              ...buildVariantPricePayload(v, dpJson),
            };
            if (dpJson.track_inventory && syncLocationId != null) {
              const varQty = await getInventoryQty(dpJson.id, syncLocationId, v.id);
              varPayload.manage_stock = true;
              varPayload.stock_quantity = varQty;
            }
            const varResult = await wcRequest(
              `${storeUrl}/wp-json/wc/v3/products/${wcProductId}/variations`,
              wcKey, wcSecret, 'POST', varPayload,
            );
            if (varResult.status >= 200 && varResult.status < 300) {
              variantWcIdMap.set(v.id, varResult.body.id);
            }
          }
        }

        await sequelize.transaction(async (t: Transaction) => {
          dp.woocommerce_id = wcProductId;
          dp.sync_to_woocommerce = true;
          await dp.save({ transaction: t });

          // Clear all stale variant woocommerce_ids first (handles store reconnections
          // where old IDs from the previous store are no longer valid), then apply
          // the new IDs for variants that were successfully pushed.
          await ProductVariant.update({ woocommerce_id: null }, { where: { product_id: dp.id }, transaction: t });
          for (const [dashVarId, wcVarId] of variantWcIdMap.entries()) {
            await ProductVariant.update({ woocommerce_id: wcVarId }, { where: { id: dashVarId }, transaction: t });
          }
        });

        // Store WC image IDs on ProductImage rows
        await syncWcImageIds(dpJson.images ?? [], result.body?.images);

        results.products_pushed++;
      } catch (e: any) {
        results.errors.push(`Error pushing product: ${e.message}`);
      }
    }

    // -------------------------------------------------------------------------
    // Persist ignore / unignore changes
    // -------------------------------------------------------------------------
    type IgnoreItem = { item_type: 'product' | 'category'; source: 'dashboard' | 'external'; item_id: string | number };
    let ignoreError: string | null = null;

    try {
      for (const item of itemsToIgnore as IgnoreItem[]) {
        if (item.source === 'dashboard') {
          const numId = parseInt(String(item.item_id), 10);
          if (!isNaN(numId)) {
            if (item.item_type === 'product') {
              await Product.update({ ignore_woocommerce_sync: true }, { where: { id: numId, brand_id: brandId } });
            } else {
              await ProductCategory.update({ ignore_woocommerce_sync: true }, { where: { id: numId, brand_id: brandId } });
            }
          }
        } else {
          await SyncIgnoreExternal.findOrCreate({
            where: { brand_id: brandId, integration: 'woocommerce', item_type: item.item_type, external_id: String(item.item_id) },
          });
        }
      }

      for (const item of itemsToUnignore as IgnoreItem[]) {
        if (item.source === 'dashboard') {
          const numId = parseInt(String(item.item_id), 10);
          if (!isNaN(numId)) {
            if (item.item_type === 'product') {
              await Product.update({ ignore_woocommerce_sync: false }, { where: { id: numId, brand_id: brandId } });
            } else {
              await ProductCategory.update({ ignore_woocommerce_sync: false }, { where: { id: numId, brand_id: brandId } });
            }
          }
        } else {
          await SyncIgnoreExternal.destroy({
            where: { brand_id: brandId, integration: 'woocommerce', item_type: item.item_type, external_id: String(item.item_id) },
          });
        }
      }
    } catch (ignoreErr) {
      console.error('[executeWoocommerceSync] Failed to persist ignore/unignore changes:', ignoreErr);
      ignoreError = 'Sync completed, but some ignore list changes could not be saved. Please try again.';
    }

    return res.json({ success: true, results, ignoreError });
  } catch (err: any) {
    console.error('WooCommerce sync execute error:', err);
    sendWebhookErrorNotification({
      brandId: req.user.brand_id,
      source: 'WooCommerce Sync',
      error: err,
    }).catch(() => {});
    return res.status(500).json({ error: 'Failed to execute WooCommerce sync.' });
  }
};

// ---------------------------------------------------------------------------
// PUT /api/woocommerce-sync/products/:id/settings
// ---------------------------------------------------------------------------

export const updateProductWoocommerceSettings = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const productId = parseInt(req.params.id as string, 10);
    const {
      sync_to_woocommerce,
      woocommerce_inventory_location_id,
      track_inventory,
      delete_from_channel,
      woocommerce_shipping_class,
      woocommerce_tags,
      woocommerce_original_price,
    } = req.body;

    const product = await Product.findOne({ where: { id: productId, brand_id: brandId } });
    if (!product) return res.status(404).json({ error: 'Product not found' });

    // If turning off sync AND delete_from_channel is requested, delete from WooCommerce first.
    // On failure nothing is saved, so the product keeps its link and the delete can be retried.
    if (sync_to_woocommerce === false && delete_from_channel === true && product.woocommerce_id) {
      const brand = await Brand.findByPk(brandId);
      const { woocommerce_enabled, woocommerce_url, woocommerce_consumer_key, woocommerce_consumer_secret } = (brand ?? {}) as any;
      if (!woocommerce_enabled || !woocommerce_url || !woocommerce_consumer_key || !woocommerce_consumer_secret) {
        return res.status(400).json({ error: 'WooCommerce is not connected, so the product cannot be deleted from it.' });
      }
      try {
        const storeUrl = await validateAndNormalizeUrl(woocommerce_url);
        const result = await wcRequest(
          `${storeUrl}/wp-json/wc/v3/products/${product.woocommerce_id}?force=true`,
          woocommerce_consumer_key, woocommerce_consumer_secret,
          'DELETE', undefined,
        );
        const alreadyGone = result.status === 404 && result.body?.code === 'woocommerce_rest_product_invalid_id';
        if (!alreadyGone && (result.status < 200 || result.status >= 300)) {
          throw new Error(`HTTP ${result.status} ${result.body?.code ?? ''}`);
        }
      } catch (delErr) {
        console.warn('[updateProductWoocommerceSettings] delete from WC failed:', delErr);
        return res.status(502).json({ error: 'Could not delete the product from WooCommerce. Please try again.' });
      }
      (product as any).woocommerce_id = null;
    }

    const syncBeingSwitchedOn = typeof sync_to_woocommerce === 'boolean' && sync_to_woocommerce === true && !(product as any).sync_to_woocommerce;
    if (typeof sync_to_woocommerce === 'boolean') {
      product.sync_to_woocommerce = sync_to_woocommerce;
    }
    const trackInventoryBeingSwitchedOn = typeof track_inventory === 'boolean' && track_inventory === true && !product.track_inventory;
    const trackInventoryBeingSwitchedOff = typeof track_inventory === 'boolean' && track_inventory === false && !!product.track_inventory;
    if (typeof track_inventory === 'boolean') {
      product.track_inventory = track_inventory;
    }
    const wcLocationChanged = 'woocommerce_inventory_location_id' in req.body;
    if (wcLocationChanged) {
      const locationId = woocommerce_inventory_location_id != null
        ? parseInt(woocommerce_inventory_location_id, 10)
        : null;
      if (locationId != null) {
        const location = await Location.findOne({ where: { id: locationId, brand_id: brandId } });
        if (!location) return res.status(400).json({ error: 'Invalid location.' });
      }
      (product as any).woocommerce_inventory_location_id = locationId;
    }
    if ('woocommerce_shipping_class' in req.body) {
      product.woocommerce_shipping_class = woocommerce_shipping_class ?? null;
    }
    if ('woocommerce_tags' in req.body) {
      product.woocommerce_tags = Array.isArray(woocommerce_tags) ? JSON.stringify(woocommerce_tags) : null;
    }
    if ('woocommerce_original_price' in req.body) {
      product.woocommerce_original_price = woocommerce_original_price != null ? parseFloat(woocommerce_original_price) : null;
    }
    await product.save();

    if (product.woocommerce_id && product.sync_to_woocommerce) {
      // Fire-and-forget — WC push is best-effort and must not block the response.
      (async () => {
        try {
          const brand = await Brand.findByPk(brandId);
          if (brand && (brand as any).woocommerce_enabled) {
            const { woocommerce_url, woocommerce_consumer_key, woocommerce_consumer_secret } = brand as any;
            if (woocommerce_url && woocommerce_consumer_key && woocommerce_consumer_secret) {
              const storeUrl = await validateAndNormalizeUrl(woocommerce_url).catch(() => null);
              if (storeUrl) {
                if (syncBeingSwitchedOn) {
                  // Re-enabling sync — push full product details so any changes made
                  // while sync was off are reflected in WooCommerce.
                  const productWithDetails = await Product.findOne({
                    where: { id: product.id, brand_id: brandId },
                    include: [
                      { model: ProductImage, as: 'images', attributes: ['id', 'path', 'sort_order', 'woocommerce_image_id', 'is_primary'], separate: true, order: [['sort_order', 'ASC']] },
                      { model: ProductCategory, as: 'categories', attributes: ['id', 'name', 'color', 'woocommerce_id'], through: { attributes: [] } },
                      {
                        model: ProductVariant, as: 'variants',
                        include: [
                          {
                            model: ProductVariantAttribute, as: 'variantAttributes',
                            include: [{ model: ProductAttributeValue, as: 'attributeValue', include: [{ model: ProductAttribute, as: 'attribute', attributes: ['id', 'name'] }] }],
                          },
                        ],
                      },
                    ],
                  });
                  if (productWithDetails) {
                    const syncLocId = product.track_inventory
                      ? await getSyncLocationId((product as any).woocommerce_inventory_location_id, brandId)
                      : null;
                    const inventoryQty = syncLocId != null ? await getInventoryQty(product.id, syncLocId, null) : null;
                    const payload = buildWcProductPayload((productWithDetails as any).toJSON(), storeUrl, inventoryQty);
                    await wcRequest(
                      `${storeUrl}/wp-json/wc/v3/products/${product.woocommerce_id}`,
                      woocommerce_consumer_key, woocommerce_consumer_secret,
                      'PUT', payload,
                    );
                    if (product.has_variants) {
                      // For variable products, also push inventory to each variation
                      if (product.track_inventory && syncLocId != null) {
                        const variants = (productWithDetails as any).variants ?? [];
                        for (const v of variants) {
                          if (v.woocommerce_id) {
                            const varQty = await getInventoryQty(product.id, syncLocId, v.id);
                            await wcRequest(
                              `${storeUrl}/wp-json/wc/v3/products/${product.woocommerce_id}/variations/${v.woocommerce_id}`,
                              woocommerce_consumer_key, woocommerce_consumer_secret,
                              'PUT', { manage_stock: true, stock_quantity: varQty },
                            );
                          }
                        }
                      }
                    } else {
                      // Product is now simple — fetch and delete any WC variations that still exist
                      const wcProductResult = await wcRequest(
                        `${storeUrl}/wp-json/wc/v3/products/${product.woocommerce_id}`,
                        woocommerce_consumer_key, woocommerce_consumer_secret, 'GET',
                      );
                      if (wcProductResult.status === 200 && wcProductResult.body?.type === 'variable') {
                        const wcVars = await fetchAllWcPages(
                          `${storeUrl}/wp-json/wc/v3/products/${product.woocommerce_id}/variations`,
                          woocommerce_consumer_key, woocommerce_consumer_secret,
                        );
                        for (const wcv of wcVars.items) {
                          await wcRequest(
                            `${storeUrl}/wp-json/wc/v3/products/${product.woocommerce_id}/variations/${wcv.id}?force=true`,
                            woocommerce_consumer_key, woocommerce_consumer_secret, 'DELETE',
                          );
                        }
                      }
                    }
                  }
                } else if (
                  'woocommerce_shipping_class' in req.body ||
                  'woocommerce_tags' in req.body ||
                  'woocommerce_original_price' in req.body
                ) {
                  // Advanced settings changed — push full product payload
                  const productWithDetails = await Product.findOne({
                    where: { id: product.id, brand_id: brandId },
                    include: [
                      { model: ProductImage, as: 'images', attributes: ['id', 'path', 'sort_order', 'woocommerce_image_id', 'is_primary'], separate: true, order: [['sort_order', 'ASC']] },
                      { model: ProductCategory, as: 'categories', attributes: ['id', 'name', 'color', 'woocommerce_id'], through: { attributes: [] } },
                      {
                        model: ProductVariant, as: 'variants',
                        include: [
                          {
                            model: ProductVariantAttribute, as: 'variantAttributes',
                            include: [{ model: ProductAttributeValue, as: 'attributeValue', include: [{ model: ProductAttribute, as: 'attribute', attributes: ['id', 'name'] }] }],
                          },
                        ],
                      },
                    ],
                  });
                  if (productWithDetails) {
                    const syncLocId = product.track_inventory
                      ? await getSyncLocationId((product as any).woocommerce_inventory_location_id, brandId)
                      : null;
                    const inventoryQty = syncLocId != null ? await getInventoryQty(product.id, syncLocId, null) : null;
                    const payload = buildWcProductPayload((productWithDetails as any).toJSON(), storeUrl, inventoryQty);
                    await wcRequest(
                      `${storeUrl}/wp-json/wc/v3/products/${product.woocommerce_id}`,
                      woocommerce_consumer_key, woocommerce_consumer_secret,
                      'PUT', payload,
                    );
                  }
                } else if (trackInventoryBeingSwitchedOn || trackInventoryBeingSwitchedOff || (wcLocationChanged && product.track_inventory)) {
                  // Inventory-only change — push manage_stock + quantity
                  const manageStock = !trackInventoryBeingSwitchedOff;
                  const syncLocId = manageStock ? await getSyncLocationId((product as any).woocommerce_inventory_location_id, brandId) : null;
                  const productQty = manageStock && syncLocId != null ? await getInventoryQty(product.id, syncLocId, null) : undefined;
                  await wcRequest(
                    `${storeUrl}/wp-json/wc/v3/products/${product.woocommerce_id}`,
                    woocommerce_consumer_key, woocommerce_consumer_secret,
                    'PUT', { manage_stock: manageStock, ...(productQty !== undefined ? { stock_quantity: productQty } : {}) },
                  );

                  if (product.has_variants) {
                    const variants = await ProductVariant.findAll({ where: { product_id: product.id } });
                    for (const v of variants) {
                      if ((v as any).woocommerce_id) {
                        const varQty = manageStock && syncLocId != null ? await getInventoryQty(product.id, syncLocId, (v as any).id) : undefined;
                        await wcRequest(
                          `${storeUrl}/wp-json/wc/v3/products/${product.woocommerce_id}/variations/${(v as any).woocommerce_id}`,
                          woocommerce_consumer_key, woocommerce_consumer_secret,
                          'PUT', { manage_stock: manageStock, ...(varQty !== undefined ? { stock_quantity: varQty } : {}) },
                        );
                      }
                    }
                  }
                }
              }
            }
          }
        } catch (wcErr) {
          // Best-effort — log but don't fail the settings save
          console.warn('[updateProductWoocommerceSettings] failed to push to WC:', wcErr);
        }
      })();
    }

    return res.json({
      id: product.id,
      sync_to_woocommerce: product.sync_to_woocommerce,
      track_inventory: product.track_inventory,
      woocommerce_id: product.woocommerce_id,
      woocommerce_inventory_location_id: (product as any).woocommerce_inventory_location_id ?? null,
      woocommerce_shipping_class: product.woocommerce_shipping_class ?? null,
      woocommerce_tags: product.woocommerce_tags ? JSON.parse(product.woocommerce_tags) : null,
      woocommerce_original_price: product.woocommerce_original_price ?? null,
    });
  } catch (err) {
    console.error('Update product WooCommerce settings error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

// ---------------------------------------------------------------------------
// GET /api/woocommerce-sync/products/:id/match
// Try to match a single dashboard product against WooCommerce by SKU or name.
// Returns { match: { wc_id, wc_name, wc_sku, match_type } | null }
// ---------------------------------------------------------------------------

export const matchProductAgainstWoocommerce = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const productId = parseInt(req.params.id as string, 10);

    const brand = await Brand.findByPk(brandId);
    if (!brand) return res.status(404).json({ error: 'Brand not found' });
    if (!brand.woocommerce_enabled) return res.status(400).json({ error: 'WooCommerce is not enabled for this brand.' });
    const { woocommerce_url, woocommerce_consumer_key, woocommerce_consumer_secret } = brand;
    if (!woocommerce_url || !woocommerce_consumer_key || !woocommerce_consumer_secret) {
      return res.status(400).json({ error: 'WooCommerce credentials are not configured.' });
    }

    const product = await Product.findOne({ where: { id: productId, brand_id: brandId } });
    if (!product) return res.status(404).json({ error: 'Product not found' });

    let storeUrl: string;
    try {
      storeUrl = await validateAndNormalizeUrl(woocommerce_url);
    } catch (urlErr: any) {
      return res.status(400).json({ error: urlErr.message });
    }

    const wcResult = await fetchAllWcPages(
      `${storeUrl}/wp-json/wc/v3/products`,
      woocommerce_consumer_key,
      woocommerce_consumer_secret,
    );
    const wcProducts = wcResult.items;

    // Try to match by SKU first, then by name
    let match: { wc_id: number; wc_name: string; wc_sku: string; match_type: string } | null = null;

    if (product.sku) {
      const bySkuWc = wcProducts.find((w: any) => w.sku && w.sku === product.sku);
      if (bySkuWc) {
        match = { wc_id: bySkuWc.id, wc_name: bySkuWc.name, wc_sku: bySkuWc.sku, match_type: 'sku' };
      }
    }

    if (!match && product.name) {
      let best: { item: any; score: number } | null = null;
      for (const w of wcProducts) {
        const score = nameSimilarity(product.name, w.name ?? '');
        if (score >= NAME_SIMILARITY_THRESHOLD && (!best || score > best.score)) {
          best = { item: w, score };
        }
      }
      if (best) {
        match = { wc_id: best.item.id, wc_name: best.item.name, wc_sku: best.item.sku ?? '', match_type: 'name' };
      }
    }

    return res.json({ match });
  } catch (err: any) {
    console.error('Match product error:', err);
    const isTimeout = err?.message?.includes('timed out');
    if (isTimeout) return res.status(502).json({ error: 'Connection to WooCommerce timed out.' });
    return res.status(500).json({ error: 'Failed to match product against WooCommerce.' });
  }
};

// ---------------------------------------------------------------------------
// POST /api/woocommerce-sync/products/:id/push
// Push a single dashboard product to WooCommerce.
// If product has no woocommerce_id, creates it on WC.
// If product already has woocommerce_id, updates it on WC.
// Optionally accepts { wc_product_id } in body to link to a specific WC product before pushing.
// Sets sync_to_woocommerce = true on success.
// ---------------------------------------------------------------------------

export const pushProductToWoocommerce = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const productId = parseInt(req.params.id as string, 10);
    const { wc_product_id: wcIdOverride } = req.body ?? {};

    const brand = await Brand.findByPk(brandId);
    if (!brand) return res.status(404).json({ error: 'Brand not found' });
    if (!brand.woocommerce_enabled) return res.status(400).json({ error: 'WooCommerce is not enabled for this brand.' });
    const { woocommerce_url, woocommerce_consumer_key, woocommerce_consumer_secret } = brand;
    if (!woocommerce_url || !woocommerce_consumer_key || !woocommerce_consumer_secret) {
      return res.status(400).json({ error: 'WooCommerce credentials are not configured.' });
    }

    const product = await Product.findOne({
      where: { id: productId, brand_id: brandId },
      include: [
        { model: ProductImage, as: 'images', attributes: ['id', 'path', 'sort_order', 'woocommerce_image_id', 'is_primary'], separate: true, order: [['sort_order', 'ASC']] },
        { model: ProductCategory, as: 'categories', attributes: ['id', 'name', 'color', 'woocommerce_id'], through: { attributes: [] } },
        {
          model: ProductVariant, as: 'variants',
          include: [
            {
              model: ProductVariantAttribute, as: 'variantAttributes',
              include: [{ model: ProductAttributeValue, as: 'attributeValue', include: [{ model: ProductAttribute, as: 'attribute', attributes: ['id', 'name'] }] }],
            },
          ],
        },
      ],
    } as any);
    if (!product) return res.status(404).json({ error: 'Product not found' });

    let storeUrl: string;
    try {
      storeUrl = await validateAndNormalizeUrl(woocommerce_url);
    } catch (urlErr: any) {
      return res.status(400).json({ error: urlErr.message });
    }

    const wcKey = woocommerce_consumer_key;
    const wcSecret = woocommerce_consumer_secret;
    const dpJson = (product as any).toJSON();

    let syncLocationId: number | null = null;
    let productInventoryQty: number | null = null;
    if (dpJson.track_inventory) {
      syncLocationId = await getSyncLocationId(dpJson.woocommerce_inventory_location_id, brandId);
      if (syncLocationId != null) {
        productInventoryQty = await getInventoryQty(dpJson.id, syncLocationId, null);
      }
    }

    const targetWcId: number | null = wcIdOverride ?? product.woocommerce_id ?? null;

    // Track whether this is a brand-new WC product — if so, all variant woocommerce_ids are stale
    let isNewWcProduct = false;

    if (targetWcId) {
      // Update existing WC product
      const payload: any = buildWcProductPayload(dpJson, storeUrl, productInventoryQty);

      // Use stored woocommerce_image_id to preserve existing WC images and avoid
      // re-sideloading (which creates orphaned media items in WP). Images with a
      // stored WC ID are referenced by { id }, new images are sideloaded via { src }.
      {
        const dbImages: any[] = dpJson.images ?? [];
        const imgPayload: Array<{ id?: number; src?: string }> = [];
        for (const img of dbImages) {
          if (img.woocommerce_image_id) {
            imgPayload.push({ id: img.woocommerce_image_id });
          } else if (img.path?.startsWith('http')) {
            imgPayload.push({ src: img.path });
          }
        }
        payload.images = imgPayload;
      }

      console.log(`[pushProductToWoocommerce] PUT product start — wc_id=${targetWcId} t=${Date.now()}`);
      const result = await wcRequest(
        `${storeUrl}/wp-json/wc/v3/products/${targetWcId}`,
        wcKey, wcSecret, 'PUT', payload,
      );
      console.log(`[pushProductToWoocommerce] PUT product done — status=${result.status} t=${Date.now()}`);
      if (result.status < 200 || result.status >= 300) {
        const wcMsg = result.body?.message || result.body?.code || JSON.stringify(result.body);
        if (result.status === 404 || (result.body?.code ?? '').includes('invalid_id')) {
          product.woocommerce_id = null;
          await product.save();
          return res.status(404).json({ error: `WooCommerce product #${targetWcId} no longer exists. The link has been removed — you can re-sync to push it as a new product.` });
        }
        return res.status(502).json({ error: `WooCommerce returned HTTP ${result.status}: ${wcMsg}` });
      }
      product.woocommerce_id = targetWcId;
      product.sync_to_woocommerce = true;
      await product.save();

      // Store WC image IDs back on dashboard ProductImage rows so subsequent
      // pushes can reference them by ID instead of re-sideloading.
      await syncWcImageIds(dpJson.images ?? [], result.body?.images);
    } else {
      // Create new WC product — all existing variant woocommerce_ids are stale
      isNewWcProduct = true;
      const payload = buildWcProductPayload(dpJson, storeUrl, productInventoryQty);
      console.log(`[pushProductToWoocommerce] POST product start — t=${Date.now()}`);
      const result = await wcRequest(`${storeUrl}/wp-json/wc/v3/products`, wcKey, wcSecret, 'POST', payload);
      console.log(`[pushProductToWoocommerce] POST product done — status=${result.status} t=${Date.now()}`);
      if (result.status < 200 || result.status >= 300) {
        const wcMsg = result.body?.message || result.body?.code || JSON.stringify(result.body);
        return res.status(502).json({ error: `WooCommerce returned HTTP ${result.status}: ${wcMsg}` });
      }
      product.woocommerce_id = result.body.id;
      product.sync_to_woocommerce = true;
      await product.save();

      await syncWcImageIds(dpJson.images ?? [], result.body?.images);
    }

    // Push variants with inventory if this is a variable product
    console.log(`[pushProductToWoocommerce] has_variants=${dpJson.has_variants}, variants=${dpJson.variants?.length}, wc_id=${product.woocommerce_id}, syncLocationId=${syncLocationId}`);
    if (dpJson.has_variants && dpJson.variants?.length > 0 && product.woocommerce_id) {
      // Track which WC variation IDs are still in use (for orphan cleanup below)
      const pushedWcVarIds = new Set<number>();

      for (const dv of dpJson.variants) {
        const varPayload: any = {
          sku: dv.sku ?? '',
          status: (dv.status ?? 'active') === 'active' ? 'publish' : 'draft',
          ...buildVariantPricePayload(dv, dpJson),
        };
        if (syncLocationId != null) {
          const varQty = await getInventoryQty(dpJson.id, syncLocationId, dv.id);
          varPayload.manage_stock = true;
          varPayload.stock_quantity = varQty;
        }
        const variantAttrs = (dv.variantAttributes ?? []).map((va: any) => ({
          name: va.attributeValue?.attribute?.name ?? 'Attribute',
          option: va.attributeValue?.value ?? '',
        }));
        varPayload.attributes = variantAttrs;

        if (dv.woocommerce_id && !isNewWcProduct) {
          // Update existing WC variation
          console.log(`[pushProductToWoocommerce] PUT variation start — var_id=${dv.id} wc_var_id=${dv.woocommerce_id} t=${Date.now()}`);
          const putResult = await wcRequest(
            `${storeUrl}/wp-json/wc/v3/products/${product.woocommerce_id}/variations/${dv.woocommerce_id}`,
            wcKey, wcSecret, 'PUT', varPayload,
          );
          console.log(`[pushProductToWoocommerce] PUT variation done — status=${putResult.status} t=${Date.now()}`);
          if (putResult.status >= 300) {
            console.warn(`[pushProductToWoocommerce] PUT variation ${dv.woocommerce_id} failed: status=${putResult.status}`, putResult.body);
          } else {
            pushedWcVarIds.add(dv.woocommerce_id);
          }
        } else {
          // Create new WC variation (new product, or stale woocommerce_id from deleted product)
          console.log(`[pushProductToWoocommerce] POST variation start — var_id=${dv.id} t=${Date.now()}`);
          const varResult = await wcRequest(
            `${storeUrl}/wp-json/wc/v3/products/${product.woocommerce_id}/variations`,
            wcKey, wcSecret, 'POST', varPayload,
          );
          console.log(`[pushProductToWoocommerce] POST variation done — status=${varResult.status} t=${Date.now()}`);
          if (varResult.status >= 200 && varResult.status < 300) {
            await ProductVariant.update({ woocommerce_id: varResult.body.id }, { where: { id: dv.id } });
            pushedWcVarIds.add(varResult.body.id);
          } else {
            console.warn(`[pushProductToWoocommerce] POST variation for variant ${dv.id} failed: status=${varResult.status}`, varResult.body);
          }
        }
      }

      // Delete WC variations that no longer exist in the dashboard (deleted or revised away).
      // Use the DB as source of truth (not pushedWcVarIds) to avoid deleting variations
      // whose push simply failed — only delete if no dashboard variant owns that WC ID.
      if (!isNewWcProduct) {
        try {
          const wcVarList = await wcRequest(
            `${storeUrl}/wp-json/wc/v3/products/${product.woocommerce_id}/variations?per_page=100`,
            wcKey, wcSecret, 'GET',
          );
          if (wcVarList.status >= 200 && wcVarList.status < 300 && Array.isArray(wcVarList.body)) {
            // Collect all woocommerce_ids currently claimed by dashboard variants
            const dbVariants = await ProductVariant.findAll({
              where: { product_id: dpJson.id },
              attributes: ['woocommerce_id'],
            });
            const ownedWcIds = new Set<number>(
              (dbVariants as any[]).filter((v) => v.woocommerce_id).map((v) => v.woocommerce_id),
            );

            const deletedWcIds: number[] = [];
            for (const wcv of wcVarList.body) {
              if (!ownedWcIds.has(wcv.id)) {
                console.log(`[pushProductToWoocommerce] DELETE orphaned WC variation ${wcv.id}`);
                await wcRequest(
                  `${storeUrl}/wp-json/wc/v3/products/${product.woocommerce_id}/variations/${wcv.id}?force=true`,
                  wcKey, wcSecret, 'DELETE',
                );
                deletedWcIds.push(wcv.id);
              }
            }
            // Clear stale woocommerce_id on any dashboard variants that pointed to deleted WC variations
            if (deletedWcIds.length > 0) {
              await ProductVariant.update(
                { woocommerce_id: null },
                { where: { product_id: dpJson.id, woocommerce_id: deletedWcIds } },
              );
            }
          }
        } catch (cleanupErr) {
          console.warn('[pushProductToWoocommerce] Could not clean up orphaned WC variations:', cleanupErr);
        }
      }
    } else if (!dpJson.has_variants && product.woocommerce_id && !isNewWcProduct) {
      // Product may have been converted from variable to simple — check if WC
      // still has variations and clean them up. Skip entirely for products that
      // were always simple (no variant rows with woocommerce_ids to clean up).
      const staleVarCount = await ProductVariant.count({
        where: { product_id: dpJson.id, woocommerce_id: { [Op.ne]: null } },
      });
      if (staleVarCount > 0) try {
        const wcVarList = await wcRequest(
          `${storeUrl}/wp-json/wc/v3/products/${product.woocommerce_id}/variations?per_page=100`,
          wcKey, wcSecret, 'GET',
        );
        if (wcVarList.status >= 200 && wcVarList.status < 300 && Array.isArray(wcVarList.body) && wcVarList.body.length > 0) {
          for (const wcv of wcVarList.body) {
            await wcRequest(
              `${storeUrl}/wp-json/wc/v3/products/${product.woocommerce_id}/variations/${wcv.id}?force=true`,
              wcKey, wcSecret, 'DELETE',
            );
          }
          // Clear all variant woocommerce_ids since WC variations no longer exist
          await ProductVariant.update(
            { woocommerce_id: null },
            { where: { product_id: dpJson.id } },
          );
          await wcRequest(
            `${storeUrl}/wp-json/wc/v3/products/${product.woocommerce_id}`,
            wcKey, wcSecret, 'PUT',
            { type: 'simple', attributes: [] },
          );
        }
      } catch (convErr) {
        console.warn('[pushProductToWoocommerce] Could not convert WC product to simple:', convErr);
      }
    }

    return res.json({
      woocommerce_id: product.woocommerce_id,
      sync_to_woocommerce: product.sync_to_woocommerce,
    });
  } catch (err: any) {
    console.error('Push product to WooCommerce error:', err);
    sendWebhookErrorNotification({
      brandId: req.user.brand_id,
      source: 'WooCommerce Push',
      error: err,
    }).catch(() => {});
    const isTimeout = err?.message?.includes('timed out');
    if (isTimeout) return res.status(502).json({ error: 'Connection to WooCommerce timed out.' });
    return res.status(500).json({ error: 'Failed to push product to WooCommerce.' });
  }
};

// ---------------------------------------------------------------------------
// GET /api/woocommerce-sync/shipping-classes
// Returns the list of shipping classes configured in WooCommerce.
// ---------------------------------------------------------------------------

export const getWoocommerceShippingClasses = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;

    const brand = await Brand.findByPk(brandId);
    if (!brand) return res.status(404).json({ error: 'Brand not found' });
    if (!brand.woocommerce_enabled) return res.status(400).json({ error: 'WooCommerce is not enabled for this brand.' });
    const { woocommerce_url, woocommerce_consumer_key, woocommerce_consumer_secret } = brand;
    if (!woocommerce_url || !woocommerce_consumer_key || !woocommerce_consumer_secret) {
      return res.status(400).json({ error: 'WooCommerce credentials are not configured.' });
    }

    let storeUrl: string;
    try {
      storeUrl = await validateAndNormalizeUrl(woocommerce_url);
    } catch (urlErr: any) {
      return res.status(400).json({ error: urlErr.message });
    }

    const { items } = await fetchAllWcPages(
      `${storeUrl}/wp-json/wc/v3/products/shipping_classes`,
      woocommerce_consumer_key,
      woocommerce_consumer_secret,
    );

    return res.json(
      items.map((sc: any) => ({ id: sc.id, name: sc.name, slug: sc.slug, description: sc.description })),
    );
  } catch (err) {
    console.error('Get WooCommerce shipping classes error:', err);
    return res.status(500).json({ error: 'Failed to fetch shipping classes from WooCommerce.' });
  }
};
