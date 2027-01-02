/**
 * loyverseSyncController.ts
 *
 * Bidirectional product sync between the dashboard and a Loyverse POS account.
 * Mirrors the WooCommerce sync architecture with adaptations for Loyverse's API:
 *   - Bearer token auth (loyverse_api_key)
 *   - Cursor-based pagination (max 250/page)
 *   - POST with id in body for updates (not PUT to /:id)
 *   - UUID string IDs (not integers)
 *   - inventory push via POST /v1.0/inventory (requires store_id on Brand)
 */

import { Request, Response } from 'express';
import https from 'https';
import http from 'http';
import { URL } from 'url';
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
import { pushProductImagesToLoyverse } from '../utils/inventorySync';
import { sendWebhookErrorNotification } from '../utils/emailService';
import { claimProductSlot, excludeLockedFromPreview, getRemainingProductSlots, getUnsyncableProductIds, ProductLimitReachedError } from '../utils/productUtils';

interface AuthRequest extends Request {
  user: { id: number; brand_id: number; is_admin: boolean };
}

const LOYVERSE_API_BASE = 'https://api.loyverse.com/v1.0';
const LOYVERSE_PAGE_LIMIT = 2500; // max items to fetch in total

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

class LoyverseRateLimitError extends Error {
  retryAfter: number;
  constructor(retryAfter: number) {
    super(`Loyverse rate limit reached. Please wait ${retryAfter} seconds and try again.`);
    this.retryAfter = retryAfter;
  }
}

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
        const status = res.statusCode ?? 0;
        if (status === 429) {
          return reject(new LoyverseRateLimitError(300));
        }
        resolve({ status, body: parsed });
      });
    });

    req.on('timeout', () => { req.destroy(); reject(new Error('Loyverse request timed out')); });
    req.on('error', reject);
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

/**
 * Fetch all pages from a Loyverse cursor-paginated endpoint.
 * The response root key holding the array varies by endpoint (items, categories, stores, …).
 * We detect it by looking for the first array value in the response.
 */
async function fetchAllLoyversePages(
  apiKey: string,
  path: string,
  extraParams: Record<string, string> = {},
): Promise<{ items: any[]; truncated: boolean }> {
  const collected: any[] = [];
  let cursor: string | null = null;

  while (true) {
    const params = new URLSearchParams({ limit: '250', ...extraParams });
    if (cursor) params.set('cursor', cursor);
    const sep = path.includes('?') ? '&' : '?';
    const result = await loyverseRequest(apiKey, 'GET', `${path}${sep}${params.toString()}`);

    if (result.status !== 200) break;

    // Find the array in the response (first array-valued key)
    const arrayKey = Object.keys(result.body).find((k) => Array.isArray(result.body[k]));
    if (!arrayKey) break;
    const page: any[] = result.body[arrayKey];
    if (page.length === 0) break;

    collected.push(...page);

    cursor = result.body.cursor ?? null;
    if (!cursor) break;
    if (collected.length >= LOYVERSE_PAGE_LIMIT) return { items: collected, truncated: true };
  }

  return { items: collected, truncated: false };
}

// ---------------------------------------------------------------------------
// Image download + S3 upload helper (same as WC controller)
// ---------------------------------------------------------------------------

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
      const options: any = {
        hostname: parsed.hostname,
        port: parsed.port || (isHttps ? 443 : 80),
        path: parsed.pathname + parsed.search,
        method: 'GET' as const,
        headers: { Accept: 'image/*,*/*' },
        timeout: 20000,
      };

      const req = transport.request(options, (res) => {
        if ((res.statusCode === 301 || res.statusCode === 302 || res.statusCode === 307 || res.statusCode === 308) && res.headers.location) {
          res.resume();
          let redirectParsed: URL;
          try { redirectParsed = new URL(res.headers.location, url); } catch { resolve(null); return; }
          fetchImage(redirectParsed.href, redirects + 1);
          return;
        }
        if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
          res.resume(); resolve(null); return;
        }

        const contentType = res.headers['content-type'] || 'image/jpeg';
        const mimeToExt: Record<string, string> = {
          'image/jpeg': '.jpg', 'image/jpg': '.jpg', 'image/png': '.png',
          'image/gif': '.gif', 'image/webp': '.webp', 'image/svg+xml': '.svg',
        };
        const urlExt = parsed.pathname.match(/\.[a-zA-Z0-9]+$/)?.[0]?.toLowerCase() ?? '';
        const ext = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.svg'].includes(urlExt)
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
          } catch {
            resolve(null);
          }
        });
        res.on('error', () => resolve(null));
      });

      req.on('timeout', () => { req.destroy(); resolve(null); });
      req.on('error', () => resolve(null));
      req.end();
    };

    fetchImage(imageUrl);
  });
}

// ---------------------------------------------------------------------------
// Upload image to Loyverse item
// ---------------------------------------------------------------------------

async function uploadImageToLoyverse(
  apiKey: string,
  loyverseItemId: string,
  imageUrl: string,
): Promise<boolean> {
  return new Promise((resolve) => {
    const fetchAndUpload = (url: string, redirects = 0): void => {
      if (redirects > 5) { resolve(false); return; }
      let parsed: URL;
      try { parsed = new URL(url); } catch { resolve(false); return; }

      const isHttps = parsed.protocol === 'https:';
      const transport = isHttps ? https : http;
      const fetchReq = transport.request({
        hostname: parsed.hostname,
        port: parsed.port || (isHttps ? 443 : 80),
        path: parsed.pathname + parsed.search,
        method: 'GET',
        headers: { Accept: 'image/*,*/*' },
        timeout: 20000,
      }, (fetchRes) => {
        if ([301, 302, 307, 308].includes(fetchRes.statusCode ?? 0) && fetchRes.headers.location) {
          fetchRes.resume();
          try { fetchAndUpload(new URL(fetchRes.headers.location, url).href, redirects + 1); } catch { resolve(false); }
          return;
        }
        if ((fetchRes.statusCode ?? 0) < 200 || (fetchRes.statusCode ?? 0) >= 300) { fetchRes.resume(); resolve(false); return; }

        const contentType = fetchRes.headers['content-type']?.split(';')[0]?.trim() || 'image/jpeg';
        const chunks: Buffer[] = [];
        fetchRes.on('data', (chunk) => chunks.push(chunk));
        fetchRes.on('end', () => {
          const imageBuffer = Buffer.concat(chunks);
          const uploadParsed = new URL(`${LOYVERSE_API_BASE}/items/${loyverseItemId}/image`);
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
          }, (uploadRes) => {
            uploadRes.resume();
            resolve((uploadRes.statusCode ?? 0) >= 200 && (uploadRes.statusCode ?? 0) < 300);
          });
          uploadReq.on('error', () => resolve(false));
          uploadReq.on('timeout', () => { uploadReq.destroy(); resolve(false); });
          uploadReq.write(imageBuffer);
          uploadReq.end();
        });
        fetchRes.on('error', () => resolve(false));
      });
      fetchReq.on('error', () => resolve(false));
      fetchReq.on('timeout', () => { fetchReq.destroy(); resolve(false); });
      fetchReq.end();
    };

    fetchAndUpload(imageUrl);
  });
}

// ---------------------------------------------------------------------------
// Fuzzy name matching (identical to WC controller)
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
// Field analysis helpers (identical logic to WC controller)
// ---------------------------------------------------------------------------

function isEmpty(v: any): boolean {
  return v == null || v === '';
}

function fieldStatus(dashVal: any, loyVal: any): 'fill_dashboard' | 'fill_loyverse' | 'conflict' | 'ok' {
  const dEmpty = isEmpty(dashVal);
  const lEmpty = isEmpty(loyVal);
  if (dEmpty && lEmpty) return 'ok';
  if (dEmpty && !lEmpty) return 'fill_dashboard';
  if (!dEmpty && lEmpty) return 'fill_loyverse';
  if (String(dashVal).trim() === String(loyVal).trim()) return 'ok';
  return 'conflict';
}

function stripHtml(html: string): string {
  return html.replace(/<[^>]*>/g, '').trim();
}

/** Normalize a description for comparison — strip HTML, decode entities, collapse whitespace. */
function normalizeDescription(html: string): string {
  return stripHtml(html
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#039;/g, "'").replace(/&apos;/g, "'").replace(/&nbsp;/g, ' '),
  ).replace(/\s+/g, ' ');
}

/** Strip HTML from a dashboard description before sending to Loyverse (plain text only). */
function toPlainText(html: string): string {
  return normalizeDescription(html);
}

interface FieldSummary {
  conflicts: string[];
  fills_to_dashboard: string[];
  fills_to_loyverse: string[];
}

/** Loyverse variants use `variant_id` as their UUID (not `id`). */
function loyVariantId(loyVariant: any): string {
  return loyVariant.variant_id ?? loyVariant.id;
}

/** Normalized attribute key for a dashboard variant (from attributeValues). */
function dashAttrKey(attributeValues: any[]): string {
  return (attributeValues ?? [])
    .map((av: any) => `${String(av.attribute?.name ?? '').toLowerCase()}:${String(av.value ?? '').toLowerCase()}`)
    .sort()
    .join('|');
}

/** Normalized attribute key for a Loyverse variant (option values + item-level names). */
function loyAttrKey(loyItem: any, loyVariant: any): string {
  const pairs: string[] = [];
  for (let n = 1; n <= 3; n++) {
    const name = loyItem[`option${n}_name`];
    const value = loyVariant[`option${n}_value`];
    if (name && value) pairs.push(`${String(name).toLowerCase()}:${String(value).toLowerCase()}`);
  }
  return pairs.sort().join('|');
}

/**
 * Returns the price from the first variant of a Loyverse item.
 * Loyverse stores price at the variant level.
 */
function getLoyverseItemPrice(loyItem: any): number | null {
  const variant = loyItem.variants?.[0];
  if (!variant) return null;
  // Loyverse stores price as default_price on variants; price is a computed store-level field.
  // Loyverse returns 0 instead of null when no price is set — treat 0 as empty.
  const raw = variant.default_price ?? variant.price;
  if (raw == null) return null;
  const parsed = parseFloat(raw);
  return parsed > 0 ? parsed : null;
}

/**
 * Returns the reference_id (SKU) from a Loyverse item.
 * Loyverse uses reference_id at the item level and sku at the variant level.
 * We prefer item-level reference_id as the product SKU.
 */
function getLoyverseItemSku(loyItem: any): string | null {
  return loyItem.reference_id ?? loyItem.variants?.[0]?.reference_id ?? null;
}

function computeProductFieldSummary(dp: any, loyItem: any): FieldSummary {
  const conflicts: string[] = [];
  const fills_to_dashboard: string[] = [];
  const fills_to_loyverse: string[] = [];

  const dpPrice = dp.price != null ? parseFloat(String(dp.price)).toFixed(2) : null;
  const loyPrice = getLoyverseItemPrice(loyItem);
  const loyPriceStr = loyPrice != null ? loyPrice.toFixed(2) : null;

  const fields: Array<{ key: string; dashVal: any; loyVal: any }> = [
    { key: 'name', dashVal: dp.name, loyVal: loyItem.item_name },
    { key: 'sku', dashVal: dp.sku, loyVal: getLoyverseItemSku(loyItem) },
    { key: 'price', dashVal: dpPrice, loyVal: loyPriceStr },
    { key: 'description', dashVal: dp.description ? normalizeDescription(dp.description) : null, loyVal: loyItem.description ? normalizeDescription(loyItem.description) : null },
  ];

  for (const { key, dashVal, loyVal } of fields) {
    const status = fieldStatus(dashVal, loyVal);
    if (status === 'fill_dashboard') fills_to_dashboard.push(key);
    else if (status === 'fill_loyverse') fills_to_loyverse.push(key);
    else if (status === 'conflict') conflicts.push(key);
  }

  const dashHasImages = Array.isArray(dp.images) && dp.images.length > 0;
  const loyHasImage = !!loyItem.image_url;
  if (!dashHasImages && loyHasImage) fills_to_dashboard.push('images');
  else if (dashHasImages && !loyHasImage) fills_to_loyverse.push('images');

  // Barcode (simple products only — Loyverse stub variant carries barcode for simple items)
  const loyRealVariants = (loyItem.variants ?? []).filter((v: any) => !!v.option1_value);
  const dpHasRealVariants = Array.isArray(dp.variants) && dp.variants.some((v: any) => Array.isArray(v.attributeValues) && v.attributeValues.length > 0);
  if (!dpHasRealVariants && loyRealVariants.length === 0) {
    const loyStubVariant = (loyItem.variants ?? []).find((v: any) => !v.option1_value);
    const loyBarcode = loyStubVariant?.barcode ?? null;
    const barcodeStatus = fieldStatus(dp.barcode ?? null, loyBarcode);
    if (barcodeStatus === 'fill_dashboard') fills_to_dashboard.push('barcode');
    else if (barcodeStatus === 'fill_loyverse') fills_to_loyverse.push('barcode');
    else if (barcodeStatus === 'conflict') conflicts.push('barcode');
  }

  // Track stock: compare dashboard track_inventory vs Loyverse track_stock.
  // Treat false/null as equivalent (both mean "not tracking") — only flag when one side is true and the other is not.
  const dashTrackStock = dp.track_inventory === true ? 'true' : null;
  const loyTrackStock = loyItem.track_stock === true ? 'true' : null;
  const trackStockStatus = fieldStatus(dashTrackStock, loyTrackStock);
  if (trackStockStatus === 'fill_dashboard') fills_to_dashboard.push('track_stock');
  else if (trackStockStatus === 'fill_loyverse') fills_to_loyverse.push('track_stock');
  else if (trackStockStatus === 'conflict') conflicts.push('track_stock');

  // Variant-level comparison (sku and price per matched variant).
  // Exclude Loyverse stub variants (no option1_value) — these are the default single
  // variant Loyverse creates for simple products and are not real dashboard variants.
  const dpVariants: any[] = Array.isArray(dp.variants) ? dp.variants : [];
  const loyVariants: any[] = (Array.isArray(loyItem.variants) ? loyItem.variants : [])
    .filter((v: any) => !!v.option1_value);
  if (dpVariants.length > 0 && loyVariants.length > 0) {
    let varDataFillToDash = false;
    let varDataFillToLoyverse = false;

    for (const loyv of loyVariants) {
      const loyId = loyVariantId(loyv);
      const loyKey = loyAttrKey(loyItem, loyv);
      const dpv = dpVariants.find(
        (v: any) => v.loyverse_id === loyId
          || (loyKey && dashAttrKey(v.attributeValues) === loyKey),
      );
      if (!dpv) {
        // Loyverse-only variant — needs to be created on dashboard
        varDataFillToDash = true;
        continue;
      }

      // Price
      const dpPrice = dpv.price_override != null ? parseFloat(String(dpv.price_override)).toFixed(2) : null;
      const loyRaw = loyv.default_price ?? loyv.price;
      const loyPrice = loyRaw != null && parseFloat(loyRaw) > 0 ? parseFloat(loyRaw).toFixed(2) : null;
      const priceStatus = fieldStatus(dpPrice, loyPrice);
      if (priceStatus === 'fill_dashboard') varDataFillToDash = true;
      else if (priceStatus === 'fill_loyverse') varDataFillToLoyverse = true;
    }

    // Dashboard-only variants (not yet on Loyverse) → need to push to Loyverse
    for (const dpv of dpVariants) {
      const dpKey = dashAttrKey(dpv.attributeValues);
      const hasLoyMatch = loyVariants.some(
        (lv: any) => loyVariantId(lv) === dpv.loyverse_id
          || (dpKey && loyAttrKey(loyItem, lv) === dpKey),
      );
      if (!hasLoyMatch) varDataFillToLoyverse = true;
    }

    if (varDataFillToDash) fills_to_dashboard.push('variants');
    if (varDataFillToLoyverse) fills_to_loyverse.push('variants');
  }

  return { conflicts, fills_to_dashboard, fills_to_loyverse };
}

function computeCategoryFieldSummary(dc: any, loyCategory: any): FieldSummary {
  const conflicts: string[] = [];
  const fills_to_dashboard: string[] = [];
  const fills_to_loyverse: string[] = [];

  const fields: Array<{ key: string; dashVal: any; loyVal: any }> = [
    { key: 'name', dashVal: dc.name, loyVal: loyCategory.name },
  ];

  for (const { key, dashVal, loyVal } of fields) {
    const status = fieldStatus(dashVal, loyVal);
    if (status === 'fill_dashboard') fills_to_dashboard.push(key);
    else if (status === 'fill_loyverse') fills_to_loyverse.push(key);
    else if (status === 'conflict') conflicts.push(key);
  }

  return { conflicts, fills_to_dashboard, fills_to_loyverse };
}

// ---------------------------------------------------------------------------
// Product matching
// ---------------------------------------------------------------------------

type ProductMatchType = 'loyverse_id' | 'sku' | 'name';

interface MatchedProductPair {
  dashboard_product: any;
  loyverse_item: any;
  match_type: ProductMatchType;
  field_summary: FieldSummary;
}

function matchProducts(
  dashboardProducts: any[],
  loyverseItems: any[],
): {
  matched: MatchedProductPair[];
  only_on_dashboard: any[];
  only_on_loyverse: any[];
} {
  const matchedLoyIds = new Set<string>();
  const matchedDashIds = new Set<number>();
  const matchedPairs: Array<{ dashboard_product: any; loyverse_item: any; match_type: ProductMatchType }> = [];

  // Pass 1: match by loyverse_id
  for (const dp of dashboardProducts) {
    if (!dp.loyverse_id) continue;
    const loy = loyverseItems.find((l) => l.id === dp.loyverse_id);
    if (loy) {
      matchedPairs.push({ dashboard_product: dp, loyverse_item: loy, match_type: 'loyverse_id' });
      matchedLoyIds.add(loy.id);
      matchedDashIds.add(dp.id);
    }
  }

  // Pass 2: match by SKU
  for (const dp of dashboardProducts) {
    if (matchedDashIds.has(dp.id) || !dp.sku) continue;
    const sku = dp.sku.trim().toLowerCase();
    const loy = loyverseItems.find((l) => {
      if (matchedLoyIds.has(l.id)) return false;
      const loySku = getLoyverseItemSku(l);
      return loySku && loySku.trim().toLowerCase() === sku;
    });
    if (loy) {
      matchedPairs.push({ dashboard_product: dp, loyverse_item: loy, match_type: 'sku' });
      matchedLoyIds.add(loy.id);
      matchedDashIds.add(dp.id);
    }
  }

  // Pass 3: fuzzy name match
  for (const dp of dashboardProducts) {
    if (matchedDashIds.has(dp.id)) continue;
    let bestLoy: any = null;
    let bestScore = NAME_SIMILARITY_THRESHOLD;
    for (const loy of loyverseItems) {
      if (matchedLoyIds.has(loy.id)) continue;
      const score = nameSimilarity(dp.name, loy.item_name ?? '');
      if (score >= bestScore) { bestScore = score; bestLoy = loy; }
    }
    if (bestLoy) {
      matchedPairs.push({ dashboard_product: dp, loyverse_item: bestLoy, match_type: 'name' });
      matchedLoyIds.add(bestLoy.id);
      matchedDashIds.add(dp.id);
    }
  }

  return {
    matched: matchedPairs.map((m) => ({
      ...m,
      field_summary: computeProductFieldSummary(m.dashboard_product, m.loyverse_item),
    })),
    only_on_dashboard: dashboardProducts.filter((dp) => !matchedDashIds.has(dp.id)),
    only_on_loyverse: loyverseItems.filter((l) => !matchedLoyIds.has(l.id)),
  };
}

// ---------------------------------------------------------------------------
// Category matching
// ---------------------------------------------------------------------------

type CategoryMatchType = 'loyverse_id' | 'name';

interface MatchedCategoryPair {
  dashboard_category: any;
  loyverse_category: any;
  match_type: CategoryMatchType;
  field_summary: FieldSummary;
}

function matchCategories(
  dashCategories: any[],
  loyCategories: any[],
): {
  matched: MatchedCategoryPair[];
  only_on_dashboard: any[];
  only_on_loyverse: any[];
} {
  const matchedLoyIds = new Set<string>();
  const matchedDashIds = new Set<number>();
  const matchedPairs: Array<{ dashboard_category: any; loyverse_category: any; match_type: CategoryMatchType }> = [];

  // Pass 1: by loyverse_id
  for (const dc of dashCategories) {
    if (!dc.loyverse_id) continue;
    const loyc = loyCategories.find((l) => l.id === dc.loyverse_id);
    if (loyc) {
      matchedPairs.push({ dashboard_category: dc, loyverse_category: loyc, match_type: 'loyverse_id' });
      matchedLoyIds.add(loyc.id);
      matchedDashIds.add(dc.id);
    }
  }

  // Pass 2: by name (exact, case-insensitive)
  for (const dc of dashCategories) {
    if (matchedDashIds.has(dc.id)) continue;
    const name = dc.name?.trim().toLowerCase();
    if (!name) continue;
    const loyc = loyCategories.find(
      (l) => !matchedLoyIds.has(l.id) && l.name?.trim().toLowerCase() === name,
    );
    if (loyc) {
      matchedPairs.push({ dashboard_category: dc, loyverse_category: loyc, match_type: 'name' });
      matchedLoyIds.add(loyc.id);
      matchedDashIds.add(dc.id);
    }
  }

  return {
    matched: matchedPairs.map((m) => ({
      ...m,
      field_summary: computeCategoryFieldSummary(m.dashboard_category, m.loyverse_category),
    })),
    only_on_dashboard: dashCategories.filter((dc) => !matchedDashIds.has(dc.id)),
    only_on_loyverse: loyCategories.filter((l) => !matchedLoyIds.has(l.id)),
  };
}

// ---------------------------------------------------------------------------
// Inventory helpers
// ---------------------------------------------------------------------------

async function getSyncLocationId(productLocationId: number | null | undefined, brandId: number): Promise<number | null> {
  if (productLocationId != null) return productLocationId;
  const defaultLoc = await Location.findOne({ where: { brand_id: brandId, is_default: true } });
  return defaultLoc ? (defaultLoc as any).id : null;
}

async function getInventoryQty(productId: number, locationId: number, variantId: number | null): Promise<number> {
  const row = await (ProductInventory as any).findOne({
    where: { product_id: productId, location_id: locationId, variant_id: variantId ?? null },
  });
  return row ? (row as any).quantity : 0;
}

// ---------------------------------------------------------------------------
// Loyverse item payload builder
// ---------------------------------------------------------------------------

const LOY_MAX_SKU_LEN = 40;
const LOY_MAX_NAME_LEN = 64;

/** Truncate a string to Loyverse's field-length limits. */
function loyTruncate(value: string, maxLen: number): string {
  return value.length <= maxLen ? value : value.slice(0, maxLen);
}

/**
 * Ensure all variant SKUs within a payload are unique and ≤ 40 chars.
 * If duplicates exist after truncation, append a numeric suffix (-1, -2, …).
 */
function deduplicateVariantSkus(variants: any[]): any[] {
  const seen = new Map<string, number>();
  return variants.map((v) => {
    let sku: string = loyTruncate(v.sku ?? '', LOY_MAX_SKU_LEN);
    if (sku === '') return v;
    if (!seen.has(sku)) {
      seen.set(sku, 1);
      return { ...v, sku };
    }
    // sku already used — append incrementing suffix, keeping total ≤ 40
    const count = seen.get(sku)! + 1;
    seen.set(sku, count);
    const suffix = `-${count}`;
    const truncatedBase = sku.slice(0, LOY_MAX_SKU_LEN - suffix.length);
    const dedupedSku = truncatedBase + suffix;
    return { ...v, sku: dedupedSku };
  });
}

/**
 * Compute the option values tuple for a local variant using the same formula as buildLoyverseItemPayload.
 * Used to match Loyverse-returned variants back to local variants after a push.
 */
function getVariantOptionValues(v: any, idx: number): (string | null)[] {
  const attrValues: any[] = v.attributeValues ?? [];
  return [
    attrValues[0]?.value ?? v.sku ?? String(idx + 1),
    attrValues[1]?.value ?? null,
    attrValues[2]?.value ?? null,
  ];
}

/**
 * Match a Loyverse-returned variant to the local dpVariants array.
 * Priority: SKU match → all option values match → positional (single-variant only).
 * Uses the dpVariants order as sent to Loyverse (must be the same array passed to buildLoyverseItemPayload).
 */
function matchLoyverseVariant(loyv: any, dpVariants: any[], loyIdx: number): any {
  // 1. SKU match — only when the local side also has that SKU
  if (loyv.sku && dpVariants.some((v: any) => v.sku && v.sku === loyv.sku)) {
    return dpVariants.find((v: any) => v.sku && v.sku === loyv.sku);
  }
  // 2. Match on all option values — handles multi-option variants without SKU
  if (loyv.option1_value) {
    const byOptions = dpVariants.find((v: any, i: number) => {
      const [o1, o2, o3] = getVariantOptionValues(v, i);
      return o1 === loyv.option1_value
        && (loyv.option2_value ?? null) === o2
        && (loyv.option3_value ?? null) === o3;
    });
    if (byOptions) return byOptions;
  }
  // 3. Positional — only safe for single-variant products
  if (dpVariants.length === 1) return dpVariants[0];
  return undefined;
}

function buildLoyverseItemPayload(product: any, existingLoyverseId?: string | null): object {
  const payload: any = {
    item_name: loyTruncate(product.name ?? '', LOY_MAX_NAME_LEN),
    description: product.description ? toPlainText(product.description) : '',
    reference_id: product.sku ?? '',
  };

  if (existingLoyverseId) {
    payload.id = existingLoyverseId;
  }

  if (product.track_inventory != null) {
    payload.track_stock = !!product.track_inventory;
  }

  // Set category — Loyverse supports one category per item; use the first linked category that has a loyverse_id
  const linkedCategory = (product.categories ?? []).find((c: any) => c.loyverse_id);
  payload.category_id = linkedCategory ? linkedCategory.loyverse_id : null;


  // Build variants array — Loyverse requires at least 1 variant per item.
  // Loyverse uses default_pricing_type + default_price (not a bare "price" field).
  if (product.has_variants && product.variants?.length > 0) {
    // Set item-level option names — must be present whenever option values are used on variants.
    const firstVariantAttrs: any[] = product.variants[0]?.attributeValues ?? [];
    payload.option1_name = firstVariantAttrs[0]?.attribute?.name ?? 'Variant';
    payload.option2_name = firstVariantAttrs[1]?.attribute?.name ?? null;
    payload.option3_name = firstVariantAttrs[2]?.attribute?.name ?? null;

    const rawVariants = product.variants.map((v: any, idx: number) => {
      const varPayload: any = {
        default_pricing_type: 'FIXED',
        default_price: v.price_override ?? product.price ?? 0,
      };
      const sku = loyTruncate(v.sku ?? '', LOY_MAX_SKU_LEN);
      if (sku) varPayload.sku = sku; // omit entirely if empty — Loyverse rejects ""
      if (existingLoyverseId && v.loyverse_id) varPayload.variant_id = v.loyverse_id;
      // Loyverse requires at least one option value per variant on multi-variant items.
      // Use attribute values if available, otherwise fall back to SKU or variant index.
      const attrValues: any[] = v.attributeValues ?? [];
      varPayload.option1_value = attrValues[0]?.value ?? v.sku ?? String(idx + 1);
      if (attrValues[1]) varPayload.option2_value = attrValues[1].value;
      if (attrValues[2]) varPayload.option3_value = attrValues[2].value;
      return varPayload;
    });
    payload.variants = deduplicateVariantSkus(rawVariants);
  } else {
    // Simple product: single default variant
    const varPayload: any = {
      default_pricing_type: 'FIXED',
      default_price: product.price ?? 0,
    };
    const sku = loyTruncate(product.sku ?? '', LOY_MAX_SKU_LEN);
    if (sku) varPayload.sku = sku; // omit entirely if empty
    if (product.barcode) varPayload.barcode = product.barcode;
    // If we already have a variant linked and we're updating an existing item, preserve the variant_id.
    // Never send variant_id on item creation — Loyverse rejects it.
    const firstVariant = product.variants?.[0];
    if (existingLoyverseId && firstVariant?.loyverse_id) varPayload.variant_id = firstVariant.loyverse_id;
    payload.variants = [varPayload];
  }

  return payload;
}

// ---------------------------------------------------------------------------
// Variant sync helpers
// ---------------------------------------------------------------------------

async function syncVariantsFromLoyverse(
  product: any,
  loyItem: any,
  t?: Transaction,
): Promise<void> {
  const loyVariants: any[] = loyItem.variants ?? [];

  // Single-variant Loyverse items are simple products on the dashboard —
  // set price on the product itself, do not create a variant row.
  if (loyVariants.length <= 1) {
    const loyv = loyVariants[0];
    if (loyv) {
      const loyRawPrice = loyv.default_price ?? loyv.price;
      const loyPrice = loyRawPrice != null && parseFloat(loyRawPrice) > 0 ? parseFloat(loyRawPrice) : null;
      let changed = false;
      if (loyPrice != null && product.price == null) { product.price = loyPrice; changed = true; }
      if (loyv.barcode && !product.barcode) { product.barcode = loyv.barcode; changed = true; }
      if (changed) {
        await product.save({ transaction: t });
      }
      // Store the variant_id on the product's first variant row if one exists
      const existingVariant = await ProductVariant.findOne({ where: { product_id: product.id }, transaction: t });
      if (existingVariant && !(existingVariant as any).loyverse_id) {
        await ProductVariant.update({ loyverse_id: loyv.variant_id }, { where: { id: (existingVariant as any).id }, transaction: t });
      }
    }
    return;
  }

  const existingVariants: any[] = await ProductVariant.findAll({ where: { product_id: product.id }, transaction: t });

  for (const loyv of loyVariants) {
    let variant: any = existingVariants.find((v: any) => v.loyverse_id === loyv.variant_id);
    if (!variant && loyv.sku) {
      variant = existingVariants.find((v: any) => v.sku && v.sku === loyv.sku);
    }

    const loyRawPrice = loyv.default_price ?? loyv.price;
    const loyPrice = loyRawPrice != null && parseFloat(loyRawPrice) > 0 ? parseFloat(loyRawPrice) : null;
    if (variant) {
      variant.sku = loyv.sku || variant.sku;
      variant.price_override = loyPrice ?? variant.price_override;
      variant.loyverse_id = loyv.variant_id;
      await variant.save({ transaction: t });
    } else {
      await ProductVariant.create({
        product_id: product.id,
        sku: loyv.sku || null,
        price_override: loyPrice,
        status: 'active',
        loyverse_id: loyv.variant_id,
      } as any, { transaction: t });
    }
  }

  if (!product.has_variants) {
    product.has_variants = true;
    await product.save({ transaction: t });
  }
}

async function syncVariantsBidirectional(
  product: any,
  loyItem: any,
  apiKey: string,
  t?: Transaction,
  syncLocationId?: number | null,
): Promise<{ variantLoyChanges: any[]; dashboardOnlyVariants: any[] }> {
  const loyVariants: any[] = loyItem.variants ?? [];

  // Single-variant (or no-variant) Loyverse items are simple products on the dashboard —
  // UNLESS the dashboard product has real variants, in which case fall through to push them.
  if (loyVariants.length <= 1 && !product.has_variants) {
    const loyv = loyVariants[0];
    if (loyv) {
      const loyRawPrice = loyv.default_price ?? loyv.price;
      const loyPrice = loyRawPrice != null && parseFloat(loyRawPrice) > 0 ? parseFloat(loyRawPrice) : null;
      let changed = false;
      if (loyPrice != null && product.price == null) { product.price = loyPrice; changed = true; }
      if (loyv.barcode && !product.barcode) { product.barcode = loyv.barcode; changed = true; }
      if (changed) await product.save({ transaction: t });
      // Store the variant_id on the product's first variant row if one exists
      const existingVariant = await ProductVariant.findOne({ where: { product_id: product.id }, transaction: t });
      if (existingVariant && !(existingVariant as any).loyverse_id) {
        await ProductVariant.update({ loyverse_id: loyv.variant_id }, { where: { id: (existingVariant as any).id }, transaction: t });
      }
    }
    return { variantLoyChanges: [], dashboardOnlyVariants: [] };
  }

  const existingVariants: any[] = await ProductVariant.findAll({ where: { product_id: product.id }, transaction: t });
  const matchedDashVarIds = new Set<number>();
  const variantLoyChanges: any[] = [];

  for (const loyv of (loyItem.variants ?? [])) {
    let variant: any = existingVariants.find((v: any) => v.loyverse_id === loyv.variant_id);
    if (!variant && loyv.sku) {
      variant = existingVariants.find((v: any) => v.sku && v.sku === loyv.sku);
    }

    if (variant) {
      matchedDashVarIds.add(variant.id);
      let changed = false;
      const loyChanges: any = { variant_id: loyv.variant_id };

      const skuStatus = fieldStatus(variant.sku, loyv.sku);
      if (skuStatus === 'fill_dashboard') { variant.sku = loyv.sku; changed = true; }
      else if (skuStatus === 'fill_loyverse' || skuStatus === 'conflict') { loyChanges.sku = variant.sku; }

      const loyRawPrice = loyv.default_price ?? loyv.price;
      const loyParsed = loyRawPrice != null && parseFloat(loyRawPrice) > 0 ? parseFloat(loyRawPrice) : null;
      const dpPrice = variant.price_override != null ? parseFloat(String(variant.price_override)).toFixed(2) : null;
      const loyPrice = loyParsed != null ? loyParsed.toFixed(2) : null;
      const priceStatus = fieldStatus(dpPrice, loyPrice);
      if (priceStatus === 'fill_dashboard') { variant.price_override = loyParsed!; changed = true; }
      else if (priceStatus === 'fill_loyverse' || priceStatus === 'conflict') { loyChanges.price = parseFloat(String(variant.price_override)); }

      if (!variant.loyverse_id) { variant.loyverse_id = loyv.variant_id; changed = true; }
      if (changed) await variant.save({ transaction: t });

      // Collect variant changes to push to Loyverse outside the transaction
      if (Object.keys(loyChanges).length > 1) variantLoyChanges.push(loyChanges);
    } else if (!loyv.option1_value) {
      // Loyverse stub variant (no option values) on a product that already has real dashboard
      // variants — skip creating a spurious dashboard variant row for it. The stub will be
      // replaced when the dashboard variants are pushed to Loyverse.
    } else {
      // Loyverse-only variant with real option values: create on dashboard
      await ProductVariant.create({
        product_id: product.id,
        sku: loyv.sku || null,
        price_override: loyv.price != null ? parseFloat(loyv.price) : null,
        status: 'active',
        loyverse_id: loyv.variant_id,
      } as any, { transaction: t });
    }
  }

  // Identify dashboard-only variants (not matched to any Loyverse variant)
  const dashboardOnlyVariants = existingVariants.filter((v: any) => !matchedDashVarIds.has(v.id));

  if (!product.has_variants) {
    product.has_variants = true;
    await product.save({ transaction: t });
  }

  return { variantLoyChanges, dashboardOnlyVariants };
}

// ---------------------------------------------------------------------------
// GET /api/loyverse-sync/preview
// ---------------------------------------------------------------------------

export const getLoyverseSyncPreview = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const showIgnored = req.query['showIgnored'] === 'true';

    const brand = await Brand.findByPk(brandId);
    if (!brand) return res.status(404).json({ error: 'Brand not found' });
    if (!(brand as any).loyverse_enabled) {
      return res.status(400).json({ error: 'Loyverse integration is not enabled for this brand.' });
    }
    const apiKey: string | undefined = (brand as any).loyverse_api_key;
    if (!apiKey) {
      return res.status(400).json({ error: 'Loyverse API key is not configured.' });
    }

    const [loyItemsResult, loyCategoriesResult, externalIgnoreRecords] = await Promise.all([
      fetchAllLoyversePages(apiKey, '/items'),
      fetchAllLoyversePages(apiKey, '/categories'),
      SyncIgnoreExternal.findAll({ where: { brand_id: brandId, integration: 'loyverse' } }),
    ]);

    // Filter out deleted items
    const allLoyItems = loyItemsResult.items.filter((i: any) => !i.deleted_at);
    const allLoyCategories = loyCategoriesResult.items.filter((c: any) => !c.deleted_at);

    const [dashboardProducts, dashboardCategories] = await Promise.all([
      Product.findAll({
        where: { brand_id: brandId, status: { [Op.ne]: 'archived' } } as any,
        include: [
          { model: ProductImage, as: 'images', attributes: ['id', 'path', 'sort_order'], separate: true, order: [['sort_order', 'ASC']] },
          { model: ProductCategory, as: 'categories', attributes: ['id', 'name', 'color', 'loyverse_id'], through: { attributes: [] } },
          { model: ProductVariant, as: 'variants', include: [{ model: ProductAttributeValue, as: 'attributeValues', through: { attributes: [] }, include: [{ model: ProductAttribute, as: 'attribute', attributes: ['name'] }] }] },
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

    // Filter or annotate depending on showIgnored
    const filteredDashProducts = showIgnored
      ? allDashProducts.map((p: any) => ({ ...p, is_ignored: p.ignore_loyverse_sync === true }))
      : allDashProducts.filter((p: any) => !p.ignore_loyverse_sync);

    const filteredDashCategories = showIgnored
      ? allDashCategories.map((c: any) => ({ ...c, is_ignored: c.ignore_loyverse_sync === true }))
      : allDashCategories.filter((c: any) => !c.ignore_loyverse_sync);

    const filteredLoyItems = showIgnored
      ? allLoyItems.map((p: any) => ({ ...p, is_ignored: ignoredExternalProductIds.has(String(p.id)) }))
      : allLoyItems.filter((p: any) => !ignoredExternalProductIds.has(String(p.id)));

    const filteredLoyCategories = showIgnored
      ? allLoyCategories.map((c: any) => ({ ...c, is_ignored: ignoredExternalCategoryIds.has(String(c.id)) }))
      : allLoyCategories.filter((c: any) => !ignoredExternalCategoryIds.has(String(c.id)));

    const warnings: string[] = [];
    if (loyItemsResult.truncated) {
      warnings.push(`Only the first ${LOYVERSE_PAGE_LIMIT} Loyverse items were loaded. Some products may not appear in the preview.`);
    }
    if (loyCategoriesResult.truncated) {
      warnings.push(`Only the first ${LOYVERSE_PAGE_LIMIT} Loyverse categories were loaded. Some categories may not appear in the preview.`);
    }

    return res.json({
      warnings,
      products: await excludeLockedFromPreview(brandId, matchProducts(filteredDashProducts, filteredLoyItems), warnings),
      categories: matchCategories(filteredDashCategories, filteredLoyCategories),
    });
  } catch (err: any) {
    console.error('Loyverse sync preview error:', err);
    const isTimeout = err?.message?.includes('timed out');
    if (isTimeout) return res.status(502).json({ error: 'Connection to Loyverse timed out.' });
    return res.status(500).json({ error: 'Failed to fetch Loyverse sync preview.' });
  }
};

// ---------------------------------------------------------------------------
// POST /api/loyverse-sync/sync
// ---------------------------------------------------------------------------

export const executeLoyverseSync = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const brand = await Brand.findByPk(brandId);
    if (!brand) return res.status(404).json({ error: 'Brand not found' });
    if (!(brand as any).loyverse_enabled) {
      return res.status(400).json({ error: 'Loyverse integration is not enabled for this brand.' });
    }
    const apiKey: string | undefined = (brand as any).loyverse_api_key;
    if (!apiKey) {
      return res.status(400).json({ error: 'Loyverse API key is not configured.' });
    }

    const {
      matched_products = [],
      loyverse_products_to_import = [],
      dashboard_products_to_push = [],
      matched_categories = [],
      loyverse_categories_to_import = [],
      dashboard_categories_to_push = [],
      itemsToIgnore = [],
      itemsToUnignore = [],
    } = req.body;

    // Fetch all Loyverse items and categories upfront to avoid per-item GET calls
    const [allLoyItemsResult, allLoyCategoriesResult] = await Promise.all([
      fetchAllLoyversePages(apiKey, '/items'),
      fetchAllLoyversePages(apiKey, '/categories'),
    ]);
    const loyItemsMap = new Map<string, any>(
      allLoyItemsResult.items.filter((i: any) => !i.deleted_at).map((i: any) => [i.id, i]),
    );
    const loyCategoriesMap = new Map<string, any>(
      allLoyCategoriesResult.items.filter((c: any) => !c.deleted_at).map((c: any) => [c.id, c]),
    );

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
    // CATEGORIES — sync first
    // -------------------------------------------------------------------------

    for (const match of matched_categories) {
      try {
        const loyc = loyCategoriesMap.get(match.loyverse_category_id);
        if (!loyc) {
          results.errors.push(`Could not find Loyverse category ${match.loyverse_category_id}`);
          continue;
        }
        const loyChanges: any = { id: loyc.id, name: loyc.name };
        let dashChanged = false;

        await sequelize.transaction(async (t: Transaction) => {
          const dc = await ProductCategory.findOne({ where: { id: match.dashboard_category_id, brand_id: brandId }, transaction: t });
          if (!dc) return;

          const nameStatus = fieldStatus(dc.name, loyc.name);
          if (nameStatus === 'fill_dashboard') { dc.name = loyc.name; dashChanged = true; }
          else if (nameStatus === 'fill_loyverse' || nameStatus === 'conflict') { loyChanges.name = dc.name; }

          if (!(dc as any).loyverse_id) { (dc as any).loyverse_id = loyc.id; dashChanged = true; }
          if (dashChanged) await dc.save({ transaction: t });
        });

        if (Object.keys(loyChanges).length > 1) {
          const pushResult = await loyverseRequest(apiKey, 'POST', '/categories', loyChanges);
          if (pushResult.status === 404) {
            console.warn(`[loyverseSync] Loyverse category ${loyChanges.id} no longer exists — clearing loyverse_id from category #${match.dashboard_category_id}`);
            await ProductCategory.update({ loyverse_id: null } as any, { where: { id: match.dashboard_category_id, brand_id: brandId } });
            results.errors.push(`Loyverse category ${loyChanges.id} not found — cleared link from category #${match.dashboard_category_id}`);
          } else if (pushResult.status < 200 || pushResult.status >= 300) {
            const msg = pushResult.body?.message || pushResult.body?.error || JSON.stringify(pushResult.body);
            results.errors.push(`Failed to push changes to Loyverse category ${loyChanges.id}: HTTP ${pushResult.status} — ${msg}`);
          }
        }
        results.categories_synced++;
      } catch (e: any) {
        if (e instanceof LoyverseRateLimitError) { (e as any).partialResults = results; throw e; }
        results.errors.push(`Error syncing category #${match.dashboard_category_id}: ${e.message}`);
      }
    }

    for (const loyCatId of loyverse_categories_to_import) {
      try {
        const loyc = loyCategoriesMap.get(loyCatId);
        if (!loyc) {
          results.errors.push(`Could not find Loyverse category ${loyCatId}`);
          continue;
        }
        await sequelize.transaction(async (t: Transaction) => {
          const existing = await ProductCategory.findOne({
            where: { brand_id: brandId, loyverse_id: loyc.id } as any,
            transaction: t,
          });
          if (existing) {
            await (existing as any).update({ name: loyc.name, deleted_at: null }, { transaction: t });
          } else {
            await ProductCategory.create({
              brand_id: brandId,
              name: loyc.name,
              loyverse_id: loyc.id,
            } as any, { transaction: t });
          }
        });
        results.categories_imported++;
      } catch (e: any) {
        if (e instanceof LoyverseRateLimitError) { (e as any).partialResults = results; throw e; }
        results.errors.push(`Error importing Loyverse category ${loyCatId}: ${e.message}`);
      }
    }

    for (const catId of dashboard_categories_to_push) {
      try {
        const dc = await ProductCategory.findOne({ where: { id: catId, brand_id: brandId } });
        if (!dc) continue;
        const payload: any = { name: dc.name };
        const result = await loyverseRequest(apiKey, 'POST', '/categories', payload);
        if (result.status >= 200 && result.status < 300) {
          await sequelize.transaction(async (t: Transaction) => {
            (dc as any).loyverse_id = result.body.id;
            await dc.save({ transaction: t });
          });
          results.categories_pushed++;
        } else {
          results.errors.push(`Failed to push category "${dc.name}": HTTP ${result.status}`);
        }
      } catch (e: any) {
        if (e instanceof LoyverseRateLimitError) { (e as any).partialResults = results; throw e; }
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
          { model: ProductImage, as: 'images', attributes: ['id', 'path', 'sort_order'], separate: true, order: [['sort_order', 'ASC']] },
          { model: ProductCategory, as: 'categories', attributes: ['id', 'name', 'color', 'loyverse_id'], through: { attributes: [] } },
          { model: ProductVariant, as: 'variants', include: [{ model: ProductAttributeValue, as: 'attributeValues', through: { attributes: [] }, include: [{ model: ProductAttribute, as: 'attribute', attributes: ['name'] }] }] },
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
        const loyItem = loyItemsMap.get(match.loyverse_item_id);
        if (!loyItem) {
          results.errors.push(`Could not find Loyverse item ${match.loyverse_item_id}`);
          continue;
        }
        const loyChanges: any = { id: loyItem.id, item_name: loyTruncate(loyItem.item_name ?? '', LOY_MAX_NAME_LEN) };
        let dp: any;

        await sequelize.transaction(async (t: Transaction) => {
          dp = await Product.findOne({ where: { id: match.dashboard_product_id, brand_id: brandId }, transaction: t });
          if (!dp) return;

          let dashChanged = false;

          const nameStatus = fieldStatus(dp.name, loyItem.item_name);
          if (nameStatus === 'fill_dashboard') { dp.name = loyItem.item_name; dashChanged = true; }
          else if (nameStatus === 'fill_loyverse' || nameStatus === 'conflict') { loyChanges.item_name = loyTruncate(dp.name ?? '', LOY_MAX_NAME_LEN); }

          const loySku = getLoyverseItemSku(loyItem);
          const skuStatus = fieldStatus(dp.sku, loySku);
          if (skuStatus === 'fill_dashboard') { dp.sku = loySku; dashChanged = true; }
          else if (skuStatus === 'fill_loyverse' || skuStatus === 'conflict') { loyChanges.reference_id = dp.sku; }

          const loyPrice = getLoyverseItemPrice(loyItem);
          const dpPriceStr = dp.price != null ? parseFloat(String(dp.price)).toFixed(2) : null;
          const loyPriceStr = loyPrice != null ? loyPrice.toFixed(2) : null;
          const priceStatus = fieldStatus(dpPriceStr, loyPriceStr);
          if (priceStatus === 'fill_dashboard') { dp.price = loyPrice; dashChanged = true; }
          // price conflicts/fills to loyverse handled in variant sync below

          const descStatus = fieldStatus(dp.description ? normalizeDescription(dp.description) : null, loyItem.description ? normalizeDescription(loyItem.description) : null);
          if (descStatus === 'fill_dashboard') { dp.description = loyItem.description ?? null; dashChanged = true; }
          else if (descStatus === 'fill_loyverse' || descStatus === 'conflict') { loyChanges.description = dp.description ? toPlainText(dp.description) : ''; }

          if (!(dp as any).loyverse_id) { (dp as any).loyverse_id = loyItem.id; dashChanged = true; }
          if (!(dp as any).sync_to_loyverse) { (dp as any).sync_to_loyverse = true; dashChanged = true; }

          // Barcode (simple products only): two-way sync via fieldStatus. Dashboard wins on conflict.
          const loyRealVariantsExec = (loyItem.variants ?? []).filter((v: any) => !!v.option1_value);
          if (loyRealVariantsExec.length === 0 && !dp.has_variants) {
            const loyStubVariant = (loyItem.variants ?? []).find((v: any) => !v.option1_value);
            const loyBarcode = loyStubVariant?.barcode ?? null;
            const barcodeStatus = fieldStatus((dp as any).barcode ?? null, loyBarcode);
            if (barcodeStatus === 'fill_dashboard') { (dp as any).barcode = loyBarcode; dashChanged = true; }
            else if (barcodeStatus === 'fill_loyverse' || barcodeStatus === 'conflict') { (dp as any).__barcodeToLoyverse = (dp as any).barcode; }
          }

          // Track stock: dashboard always wins on conflict.
          const dpTrackStr = dp.track_inventory === true ? 'true' : null;
          const loyTrackStr = loyItem.track_stock === true ? 'true' : null;
          const trackStockStatus = fieldStatus(dpTrackStr, loyTrackStr);
          if (trackStockStatus === 'fill_dashboard') { dp.track_inventory = true; dashChanged = true; }
          else if (trackStockStatus === 'fill_loyverse' || trackStockStatus === 'conflict') { loyChanges.track_stock = dp.track_inventory === true; }

          if (dashChanged) await dp.save({ transaction: t });

          // Images fill
          const existingImages = await ProductImage.findAll({ where: { product_id: dp.id }, transaction: t });
          if (existingImages.length === 0 && loyItem.image_url) {
            (dp as any).__loyImageToDownload = loyItem.image_url;
          } else if (existingImages.length > 0 && !loyItem.image_url) {
            const img = existingImages.slice().sort((a: any, b: any) => a.sort_order - b.sort_order)[0];
            (dp as any).__loyImageToPush = (img as any).path;
          }

          // Variant sync — returns variant-level changes and dashboard-only variants
          (dp as any).__variantSyncResult = await syncVariantsBidirectional(dp, loyItem, apiKey, t);
        });

        if (!dp) continue;

        // Always include variants in the payload — Loyverse treats a missing variants
        // field as "clear all variants". Merge any variant-level field changes on top
        // of the existing variants from loyItem, append dashboard-only variants as new,
        // and omit Loyverse-only variants that were deleted from the dashboard.
        const { variantLoyChanges = [], dashboardOnlyVariants = [] } = (dp as any).__variantSyncResult ?? {};
        const existingLoyVariants: any[] = loyItem.variants ?? [];

        // Build a set of Loyverse variant IDs that are matched to dashboard variants
        const allDashVariants = await ProductVariant.findAll({ where: { product_id: dp.id } });
        const matchedLoyIds = new Set<string>(
          (allDashVariants as any[]).filter((v: any) => v.loyverse_id).map((v: any) => v.loyverse_id),
        );

        // Sanitize a Loyverse variant before including it in a push payload.
        // - Strips low_stock from stores when the item does not track stock (Loyverse rejects it).
        // - Strips purchase_cost from the variant when the item does not track stock (Loyverse rejects it).
        // itemTrackStock: the track_stock value being sent on the item payload (loyChanges.track_stock),
        // or the existing item's track_stock if we're not changing it.
        // Use === true so that null (Loyverse "not tracking") and undefined both resolve to false/true correctly.
        // ?? only skips null/undefined, so `null ?? true` would incorrectly give true.
        const rawTrackStock = loyChanges.track_stock ?? existingLoyVariants[0]?.track_stock;
        const itemTrackStock: boolean = rawTrackStock === true;
        const sanitizeLoyVariant = (lv: any) => {
          const { purchase_cost, ...lvNoCost } = lv;
          const result: any = itemTrackStock ? { ...lv } : { ...lvNoCost };
          result.stores = (lv.stores ?? []).map((s: any) => {
            if (!itemTrackStock) { const { low_stock, ...rest } = s; return rest; }
            return s;
          });
          return result;
        };

        // Start with matched Loyverse variants (preserve stores/stock), apply field changes.
        // Exclude stub variants (no option1_value) — these are Loyverse default simple-product
        // placeholders that will be replaced when dashboard variants are pushed.
        const mergedVariants = existingLoyVariants
          .filter((lv: any) => matchedLoyIds.has(lv.variant_id) && lv.option1_value)
          .map((lv: any) => {
            const changes = variantLoyChanges.find((vc: any) => vc.variant_id === lv.variant_id);
            return sanitizeLoyVariant(changes ? { ...lv, ...changes } : lv);
          });

        // Append dashboard-only variants as new Loyverse variants
        for (const dv of dashboardOnlyVariants as any[]) {
          const attrs: any[] = await ProductVariantAttribute.findAll({
            where: { variant_id: dv.id },
            include: [{ model: ProductAttributeValue, as: 'attributeValue', include: [{ model: ProductAttribute, as: 'attribute', attributes: ['name'] }] }],
          } as any);
          const attrVals = attrs.map((a: any) => a.attributeValue);
          const newVar: any = {
            default_pricing_type: 'FIXED',
            default_price: dv.price_override ?? (dp as any).price ?? 0,
          };
          if (dv.sku) newVar.sku = dv.sku;
          newVar.option1_value = attrVals[0]?.value ?? dv.sku ?? String(mergedVariants.length + 1);
          if (attrVals[1]) newVar.option2_value = attrVals[1].value;
          if (attrVals[2]) newVar.option3_value = attrVals[2].value;
          // Skip if a variant with the same option values already exists — Loyverse rejects duplicates.
          const isDuplicate = mergedVariants.some((mv: any) =>
            mv.option1_value === newVar.option1_value &&
            (mv.option2_value ?? null) === (newVar.option2_value ?? null) &&
            (mv.option3_value ?? null) === (newVar.option3_value ?? null),
          );
          if (!isDuplicate) mergedVariants.push(newVar);
        }

        // Guard: never send variants:[] — Loyverse rejects empty variant arrays.
        // If mergedVariants is empty (no dashboard variants have loyverse_ids yet and no new
        // dashboard-only variants), fall back to the existing Loyverse variants as-is so we
        // don't accidentally wipe all variants from the item.
        const finalVariants = mergedVariants.length > 0
          ? deduplicateVariantSkus(mergedVariants)
          : existingLoyVariants.map(sanitizeLoyVariant);

        // Always include track_stock — Loyverse /items POST is a full-replace, not a PATCH.
        // Omitting it resets the item to track_stock: false even when nothing changed.
        if (loyChanges.track_stock === undefined) {
          loyChanges.track_stock = loyItem.track_stock ?? false;
        }

        // Always include category_id — same full-replace reason.
        // Find the first linked category that has a Loyverse ID; fall back to the existing
        // Loyverse category so we don't silently uncategorise the item.
        if (loyChanges.category_id === undefined) {
          const linkedCatRow = await ProductProductCategory.findOne({
            where: { product_id: dp.id },
            include: [{ model: ProductCategory, as: 'category', where: { brand_id: brandId }, required: true }],
          } as any);
          const loyLinkedCatId = (linkedCatRow as any)?.category?.loyverse_id ?? null;
          loyChanges.category_id = loyLinkedCatId ?? loyItem.category_id ?? null;
        }

        // Always include description — Loyverse /items POST is a full-replace: omitting clears it.
        if (loyChanges.description === undefined) {
          loyChanges.description = loyItem.description ?? '';
        }

        // Always include reference_id (SKU) — same full-replace reason.
        if (loyChanges.reference_id === undefined) {
          loyChanges.reference_id = loyItem.reference_id ?? null;
        }

        loyChanges.variants = finalVariants;

        // Inject dashboard barcode into simple product stub variant if needed
        if ((dp as any).__barcodeToLoyverse) {
          const stubIdx = (loyChanges.variants as any[]).findIndex((v: any) => !v.option1_value);
          if (stubIdx >= 0) {
            (loyChanges.variants as any[])[stubIdx] = { ...(loyChanges.variants as any[])[stubIdx], barcode: (dp as any).__barcodeToLoyverse };
          }
        }

        // Loyverse requires option1_name on the item payload whenever any variant has option1_value.
        // Always set option names when pushing variants, not just when adding new ones.
        if (finalVariants.some((v: any) => v.option1_value)) {
          const firstDashVariant = (allDashVariants as any[]).find((v: any) => v.id);
          if (firstDashVariant) {
            const attrs: any[] = await ProductVariantAttribute.findAll({
              where: { variant_id: firstDashVariant.id },
              include: [{ model: ProductAttributeValue, as: 'attributeValue', include: [{ model: ProductAttribute, as: 'attribute', attributes: ['name'] }] }],
            } as any);
            const attrNames = attrs.map((a: any) => a.attributeValue?.attribute?.name);
            if (attrNames[0]) loyChanges.option1_name = attrNames[0];
            if (attrNames[1]) loyChanges.option2_name = attrNames[1];
            if (attrNames[2]) loyChanges.option3_name = attrNames[2];
          }
          // Fall back to existing Loyverse option names if dashboard attrs are unavailable
          // (e.g. the item was matched as simple and syncVariantsBidirectional returned early)
          if (!loyChanges.option1_name && loyItem.option1_name) loyChanges.option1_name = loyItem.option1_name;
          if (!loyChanges.option2_name && loyItem.option2_name) loyChanges.option2_name = loyItem.option2_name;
          if (!loyChanges.option3_name && loyItem.option3_name) loyChanges.option3_name = loyItem.option3_name;
        }

        // If we're about to push option-valued variants to an item that currently has only
        // stub variants (no option1_value), Loyverse will reject with "cannot add or delete
        // options for an existing item with variants". You cannot delete the last variant of
        // an item either. Auto-deleting the item is risky (sales history may lose attribution),
        // so surface a clear actionable error instead and let the user resolve it manually.
        if (
          finalVariants.some((v: any) => v.option1_value) &&
          existingLoyVariants.length > 0 &&
          existingLoyVariants.every((lv: any) => !lv.option1_value)
        ) {
          results.errors.push(
            `Product "${(dp as any).name}" (Loyverse item ${loyItem.id}) has a stub variant on Loyverse that blocks adding option-valued variants. ` +
            `To fix: open this item in Loyverse Back Office, delete the existing stub variant, then run Sync Now again.`,
          );
          continue;
        }

        // Push field changes to Loyverse
        if (Object.keys(loyChanges).length > 1) {
          const pushResult = await loyverseRequest(apiKey, 'POST', '/items', loyChanges);
          if (pushResult.status === 404) {
            console.warn(`[loyverseSync] Loyverse item ${loyChanges.id} no longer exists — clearing loyverse_id from product #${dp.id}`);
            await Product.update({ loyverse_id: null } as any, { where: { id: dp.id } });
            results.errors.push(`Loyverse item ${loyChanges.id} not found — cleared link from product #${dp.id}`);
          } else if (pushResult.status < 200 || pushResult.status >= 300) {
            const msg = pushResult.body?.message || pushResult.body?.error || JSON.stringify(pushResult.body);
            results.errors.push(`Failed to push changes to Loyverse item ${loyChanges.id}: HTTP ${pushResult.status} — ${msg}`);
          } else if (dashboardOnlyVariants.length > 0 && Array.isArray(pushResult.body?.variants)) {
            // Map returned variant IDs for newly pushed dashboard variants
            for (const rv of pushResult.body.variants) {
              if (!rv.variant_id || matchedLoyIds.has(rv.variant_id)) continue;
              // Match by SKU to find the dashboard variant
              if (rv.sku) {
                const match = (dashboardOnlyVariants as any[]).find((dv: any) => dv.sku && dv.sku === rv.sku);
                if (match) await ProductVariant.update({ loyverse_id: rv.variant_id }, { where: { id: match.id } });
              }
            }
          }
        }

        // Push image to Loyverse if dashboard has one and Loyverse doesn't
        if (dp.__loyImageToPush) {
          await uploadImageToLoyverse(apiKey, loyChanges.id, dp.__loyImageToPush).catch(() => {});
        }

        // Push inventory levels if the product tracks stock.
        if ((dp as any).track_inventory && (dp as any).loyverse_id) {
          const syncLocId = await getSyncLocationId((dp as any).loyverse_inventory_location_id, brandId);
          const storeId: string | undefined = (brand as any).loyverse_store_id;
          if (syncLocId != null && storeId) {
            const isSimple = (loyItem.variants?.length ?? 0) <= 1;
            const inventoryLevels: any[] = [];

            if (isSimple) {
              // Simple product — no variant rows on the dashboard side.
              // GET the Loyverse item to reliably obtain the single variant ID.
              const fetchResult = await loyverseRequest(apiKey, 'GET', `/items/${(dp as any).loyverse_id}`);
              const loyVariantId: string | undefined = fetchResult.body?.variants?.[0]?.variant_id;
              if (loyVariantId) {
                const qty = await getInventoryQty(dp.id, syncLocId, null);
                inventoryLevels.push({ variant_id: loyVariantId, store_id: storeId, stock_after: qty });
              }
            } else {
              // Multi-variant product — look up variant rows
              const dpVariants = await ProductVariant.findAll({ where: { product_id: dp.id } });
              for (const v of dpVariants) {
                const loyVariantId: string | null = (v as any).loyverse_id ?? null;
                if (!loyVariantId) continue;
                const qty = await getInventoryQty(dp.id, syncLocId, (v as any).id);
                inventoryLevels.push({ variant_id: loyVariantId, store_id: storeId, stock_after: qty });
              }
            }

            if (inventoryLevels.length > 0) {
              await loyverseRequest(apiKey, 'POST', '/inventory', { inventory_levels: inventoryLevels });
            }
          }
        }

        // Download Loyverse image to S3
        if (dp && (dp as any).__loyImageToDownload) {
          const stored = await downloadImageToS3((dp as any).__loyImageToDownload, brandId, dp.id);
          if (stored) {
            const sortBase = (await ProductImage.max<number, ProductImage>('sort_order', { where: { product_id: dp.id } })) ?? -1;
            await ProductImage.create({ product_id: dp.id, path: stored.url, file_size: stored.size, sort_order: (sortBase as number) + 1 } as any);
          }
        }

        results.products_synced++;
      } catch (e: any) {
        if (e instanceof LoyverseRateLimitError) { (e as any).partialResults = results; throw e; }
        results.errors.push(`Error syncing product #${match.dashboard_product_id}: ${e.message}`);
      }
    }

    // Import Loyverse-only items
    // Imports create products, so they stop once the plan's merch product limit is reached
    const reportLimitReached = (index: number, limit: number) => {
      results.errors.push(`Skipped importing ${loyverse_products_to_import.length - index} product(s): your plan's limit of ${limit} merch products has been reached. Upgrade your plan or delete products to free up slots.`);
    };
    for (const [index, loyItemId] of loyverse_products_to_import.entries()) {
      try {
        // Early check, so nothing is fetched for a product that cannot be saved
        const slots = await getRemainingProductSlots(brandId);
        if (slots && slots.remaining <= 0) {
          reportLimitReached(index, slots.limit);
          break;
        }
        const loyItem = loyItemsMap.get(loyItemId);
        if (!loyItem) {
          results.errors.push(`Could not find Loyverse item ${loyItemId}`);
          continue;
        }
        const isMultiVariant = (loyItem.variants?.length ?? 0) > 1;

        let created: any;
        await sequelize.transaction(async (t: Transaction) => {
          await claimProductSlot(brandId, t);
          created = await Product.create({
            brand_id: brandId,
            name: loyItem.item_name,
            description: loyItem.description ?? null,
            sku: getLoyverseItemSku(loyItem),
            price: getLoyverseItemPrice(loyItem),
            status: 'active',
            has_variants: isMultiVariant,
            loyverse_id: loyItem.id,
            sync_to_loyverse: true,
          } as any, { transaction: t });

          // Link category if matched
          if (loyItem.category_id) {
            const dbCat = await ProductCategory.findOne({
              where: { brand_id: brandId, loyverse_id: loyItem.category_id, deleted_at: { [Op.is as any]: null } } as any,
              transaction: t,
            });
            if (dbCat) {
              await ProductProductCategory.create({
                product_id: created.id,
                category_id: (dbCat as any).id,
              } as any, { transaction: t });
            }
          }

          await syncVariantsFromLoyverse(created, loyItem, t);
        });

        // Download image
        if (loyItem.image_url) {
          const stored = await downloadImageToS3(loyItem.image_url, brandId, created.id);
          if (stored) {
            await ProductImage.create({ product_id: created.id, path: stored.url, file_size: stored.size, sort_order: 0 } as any);
          }
        }

        results.products_imported++;
      } catch (e: any) {
        if (e instanceof ProductLimitReachedError) {
          reportLimitReached(index, e.limit);
          break;
        }
        if (e instanceof LoyverseRateLimitError) { (e as any).partialResults = results; throw e; }
        results.errors.push(`Error importing Loyverse item ${loyItemId}: ${e.message}`);
      }
    }

    // Push dashboard-only products to Loyverse
    for (const productId of syncablePushes) {
      try {
        const dp = await fetchProductWithDetails(productId);
        if (!dp) continue;
        const dpJson = (dp as any).toJSON();

        const payload = buildLoyverseItemPayload(dpJson);
        const result = await loyverseRequest(apiKey, 'POST', '/items', payload);
        if (result.status < 200 || result.status >= 300) {
          const msg = result.body?.message || result.body?.error || JSON.stringify(result.body);
          results.errors.push(`Failed to create Loyverse item for "${dp.name}": HTTP ${result.status} — ${msg}`);
          continue;
        }

        const loyItem = result.body;

        await sequelize.transaction(async (t: Transaction) => {
          (dp as any).loyverse_id = loyItem.id;
          (dp as any).sync_to_loyverse = true;
          await dp.save({ transaction: t });

          // Map dashboard variants to Loyverse variant IDs
          const loyVariants: any[] = loyItem.variants ?? [];
          // Use dpJson.variants (includes attributeValues, same order as sent to Loyverse)
          // so matchLoyverseVariant can use option1_value as the match key.
          const dpJsonVariants: any[] = dpJson.variants ?? [];
          await ProductVariant.update({ loyverse_id: null }, { where: { product_id: dp.id }, transaction: t });
          for (let i = 0; i < loyVariants.length; i++) {
            const loyv = loyVariants[i];
            const dashVariant = matchLoyverseVariant(loyv, dpJsonVariants, i);
            if (dashVariant) {
              await ProductVariant.update({ loyverse_id: loyv.variant_id }, { where: { id: dashVariant.id }, transaction: t });
              dashVariant.loyverse_id = loyv.variant_id;
            }
          }
        });

        // Push first image to Loyverse
        const firstImage = (dpJson.images ?? []).slice().sort((a: any, b: any) => a.sort_order - b.sort_order)[0];
        if (firstImage?.path) {
          await uploadImageToLoyverse(apiKey, loyItem.id, firstImage.path).catch(() => {});
        }

        // Push inventory levels if the product tracks stock.
        // Use store IDs from the Loyverse item response (more reliable than brand.loyverse_store_id).
        if ((dp as any).track_inventory && (dp as any).loyverse_id) {
          const syncLocId = await getSyncLocationId((dp as any).loyverse_inventory_location_id, brandId);
          if (syncLocId != null) {
            const loyStoreIds: string[] = [];
            for (const loyv of (loyItem.variants ?? [])) {
              for (const s of (loyv.stores ?? [])) {
                if (s.store_id && !loyStoreIds.includes(s.store_id)) loyStoreIds.push(s.store_id);
              }
            }
            if (loyStoreIds.length > 0) {
              const freshVariants = await ProductVariant.findAll({ where: { product_id: dp.id } });
              const inventoryLevels: any[] = [];
              for (const v of freshVariants) {
                const loyVariantId: string | null = (v as any).loyverse_id ?? null;
                if (!loyVariantId) continue;
                const qty = await getInventoryQty(dp.id, syncLocId, (v as any).id);
                for (const sid of loyStoreIds) {
                  inventoryLevels.push({ variant_id: loyVariantId, store_id: sid, stock_after: qty });
                }
              }
              if (inventoryLevels.length > 0) {
                const invResult = await loyverseRequest(apiKey, 'POST', '/inventory', { inventory_levels: inventoryLevels });
                console.log(`[executeLoyverseSync] inventory push status: ${invResult.status}, body:`, JSON.stringify(invResult.body));
              }
            }
          }
        }

        results.products_pushed++;
      } catch (e: any) {
        if (e instanceof LoyverseRateLimitError) { (e as any).partialResults = results; throw e; }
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
              await Product.update({ ignore_loyverse_sync: true }, { where: { id: numId, brand_id: brandId } });
            } else {
              await ProductCategory.update({ ignore_loyverse_sync: true }, { where: { id: numId, brand_id: brandId } });
            }
          }
        } else {
          await SyncIgnoreExternal.findOrCreate({
            where: { brand_id: brandId, integration: 'loyverse', item_type: item.item_type, external_id: String(item.item_id) },
          });
        }
      }

      for (const item of itemsToUnignore as IgnoreItem[]) {
        if (item.source === 'dashboard') {
          const numId = parseInt(String(item.item_id), 10);
          if (!isNaN(numId)) {
            if (item.item_type === 'product') {
              await Product.update({ ignore_loyverse_sync: false }, { where: { id: numId, brand_id: brandId } });
            } else {
              await ProductCategory.update({ ignore_loyverse_sync: false }, { where: { id: numId, brand_id: brandId } });
            }
          }
        } else {
          await SyncIgnoreExternal.destroy({
            where: { brand_id: brandId, integration: 'loyverse', item_type: item.item_type, external_id: String(item.item_id) },
          });
        }
      }
    } catch (ignoreErr) {
      console.error('[executeLoyverseSync] Failed to persist ignore/unignore changes:', ignoreErr);
      ignoreError = 'Sync completed, but some ignore list changes could not be saved. Please try again.';
    }

    return res.json({ success: true, results, ignoreError });
  } catch (err: any) {
    if (err instanceof LoyverseRateLimitError) {
      // Return partial results alongside the rate-limit info so the UI can show
      // what succeeded before the limit was hit.
      const partialResults = (err as any).partialResults ?? null;
      return res.status(429).json({
        error: err.message,
        retry_after: err.retryAfter,
        results: partialResults,
      });
    }
    console.error('Loyverse sync execute error:', err);
    sendWebhookErrorNotification({
      brandId: req.user.brand_id,
      source: 'Loyverse Sync',
      error: err,
    }).catch(() => {});
    return res.status(500).json({ error: 'Failed to execute Loyverse sync.' });
  }
};

// ---------------------------------------------------------------------------
// PUT /api/loyverse-sync/products/:id/settings
// ---------------------------------------------------------------------------

export const updateProductLoyverseSettings = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const productId = parseInt(req.params.id as string, 10);
    const { sync_to_loyverse, loyverse_inventory_location_id, track_inventory, delete_from_channel } = req.body;

    const product = await Product.findOne({ where: { id: productId, brand_id: brandId } });
    if (!product) return res.status(404).json({ error: 'Product not found' });

    // If turning off sync AND delete_from_channel is requested, delete from Loyverse first.
    // On failure nothing is saved, so the product keeps its link and the delete can be retried.
    if (sync_to_loyverse === false && delete_from_channel === true && (product as any).loyverse_id) {
      const brand = await Brand.findByPk(brandId);
      const { loyverse_enabled, loyverse_api_key } = (brand ?? {}) as any;
      if (!loyverse_enabled || !loyverse_api_key) {
        return res.status(400).json({ error: 'Loyverse is not connected, so the product cannot be deleted from it.' });
      }
      try {
        const result = await loyverseRequest(loyverse_api_key, 'DELETE', `/items/${(product as any).loyverse_id}`);
        // 404: the item is already gone
        if (result.status !== 404 && (result.status < 200 || result.status >= 300)) {
          throw new Error(`HTTP ${result.status}`);
        }
      } catch (delErr) {
        console.warn('[updateProductLoyverseSettings] delete from Loyverse failed:', delErr);
        return res.status(502).json({ error: 'Could not delete the product from Loyverse. Please try again.' });
      }
      (product as any).loyverse_id = null;
    }

    const syncBeingSwitchedOn = sync_to_loyverse === true && !(product as any).sync_to_loyverse;
    if (typeof sync_to_loyverse === 'boolean') {
      (product as any).sync_to_loyverse = sync_to_loyverse;
    }
    const trackInventoryBeingSwitchedOn = typeof track_inventory === 'boolean' && track_inventory === true && !product.track_inventory;
    const trackInventoryBeingSwitchedOff = typeof track_inventory === 'boolean' && track_inventory === false && !!product.track_inventory;
    if (typeof track_inventory === 'boolean') {
      product.track_inventory = track_inventory;
    }
    const loyLocationChanged = 'loyverse_inventory_location_id' in req.body;
    if (loyLocationChanged) {
      const locationId = loyverse_inventory_location_id != null
        ? parseInt(loyverse_inventory_location_id, 10)
        : null;
      if (locationId != null) {
        const location = await Location.findOne({ where: { id: locationId, brand_id: brandId } });
        if (!location) return res.status(400).json({ error: 'Invalid location.' });
      }
      (product as any).loyverse_inventory_location_id = locationId;
    }
    await product.save();

    // When track_inventory is toggled OR the inventory location changes while
    // track_inventory is already on, push to Loyverse immediately.
    const shouldPushToLoyverse = (product as any).loyverse_id && (product as any).sync_to_loyverse && (
      trackInventoryBeingSwitchedOn || trackInventoryBeingSwitchedOff ||
      (loyLocationChanged && product.track_inventory)
    );
    console.log(`[updateProductLoyverseSettings] product #${productId} shouldPush=${shouldPushToLoyverse} loyverse_id=${(product as any).loyverse_id} sync_to_loyverse=${(product as any).sync_to_loyverse} trackOnSwitched=${trackInventoryBeingSwitchedOn} trackOffSwitched=${trackInventoryBeingSwitchedOff} loyLocationChanged=${loyLocationChanged}`);
    if (shouldPushToLoyverse) {
      try {
        const brand = await Brand.findByPk(brandId);
        if (brand && (brand as any).loyverse_enabled) {
          const apiKey: string | undefined = (brand as any).loyverse_api_key;
          const storeId: string | undefined = (brand as any).loyverse_store_id;
          if (apiKey) {
            // Always push track_stock when toggling; on location change keep it on.
            // Loyverse requires a full item payload (including variants) on every POST.
            const trackStock = !trackInventoryBeingSwitchedOff;
            const fullProduct = await Product.findOne({
              where: { id: productId, brand_id: brandId },
              include: [
                { model: ProductCategory, as: 'categories', attributes: ['id', 'loyverse_id'], through: { attributes: [] } },
                { model: ProductVariant, as: 'variants', include: [{ model: ProductAttributeValue, as: 'attributeValues', through: { attributes: [] }, include: [{ model: ProductAttribute, as: 'attribute', attributes: ['name'] }] }] },
              ],
            } as any);
            const fullProductJson = fullProduct ? (fullProduct as any).toJSON() : (product as any);
            const itemPayload = { ...buildLoyverseItemPayload(fullProductJson, (product as any).loyverse_id), track_stock: trackStock };
            const itemPushResult = await loyverseRequest(apiKey, 'POST', '/items', itemPayload);
            console.log(`[updateProductLoyverseSettings] track_stock=${trackStock} push status=${itemPushResult.status} body=${JSON.stringify(itemPushResult.body?.id ?? itemPushResult.body?.errors ?? itemPushResult.body)}`);

            // If tracking is on (or being turned on), push current quantities from the new location.
            // Use store IDs from the Loyverse item response (avoids stale brand.loyverse_store_id).
            if (trackStock && itemPushResult.status >= 200 && itemPushResult.status < 300) {
              const syncLocId = await getSyncLocationId((product as any).loyverse_inventory_location_id, brandId);
              if (syncLocId != null) {
                const loyItemVariants: any[] = itemPushResult.body?.variants ?? [];
                const storeIds: string[] = [];
                for (const v of loyItemVariants) {
                  for (const s of (v.stores ?? [])) {
                    if (s.store_id && !storeIds.includes(s.store_id)) storeIds.push(s.store_id);
                  }
                }

                if (storeIds.length > 0) {
                  const localVariants = await ProductVariant.findAll({ where: { product_id: product.id } });
                  const inventoryLevels: any[] = [];

                  if (localVariants.length > 0) {
                    for (const v of localVariants) {
                      const loyVariantId: string | null = (v as any).loyverse_id ?? null;
                      if (!loyVariantId) continue;
                      const qty = await getInventoryQty(product.id, syncLocId, (v as any).id);
                      for (const sid of storeIds) {
                        inventoryLevels.push({ variant_id: loyVariantId, store_id: sid, stock_after: qty });
                      }
                    }
                  } else {
                    // Simple product with no local variant rows — query inventory with variant_id = null
                    const firstLoyVariantId: string | null = loyItemVariants[0]?.variant_id ?? null;
                    if (firstLoyVariantId) {
                      const qty = await getInventoryQty(product.id, syncLocId, null);
                      for (const sid of storeIds) {
                        inventoryLevels.push({ variant_id: firstLoyVariantId, store_id: sid, stock_after: qty });
                      }
                    }
                  }

                  if (inventoryLevels.length > 0) {
                    await loyverseRequest(apiKey, 'POST', '/inventory', { inventory_levels: inventoryLevels });
                  }
                }
              }
            }
          }
        }
      } catch (pushErr) {
        console.warn('[updateProductLoyverseSettings] push to Loyverse failed (non-fatal):', pushErr);
      }
    }

    // When sync is re-enabled, push the primary image immediately (best-effort)
    if (syncBeingSwitchedOn && (product as any).loyverse_id) {
      pushProductImagesToLoyverse(productId);
    }

    return res.json({
      id: product.id,
      sync_to_loyverse: (product as any).sync_to_loyverse,
      track_inventory: product.track_inventory,
      loyverse_id: (product as any).loyverse_id ?? null,
      loyverse_inventory_location_id: (product as any).loyverse_inventory_location_id ?? null,
    });
  } catch (err) {
    console.error('Update product Loyverse settings error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

// ---------------------------------------------------------------------------
// GET /api/loyverse-sync/products/:id/match
// ---------------------------------------------------------------------------

export const matchProductAgainstLoyverse = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const productId = parseInt(req.params.id as string, 10);

    const brand = await Brand.findByPk(brandId);
    if (!brand) return res.status(404).json({ error: 'Brand not found' });
    if (!(brand as any).loyverse_enabled) return res.status(400).json({ error: 'Loyverse is not enabled for this brand.' });
    const apiKey: string | undefined = (brand as any).loyverse_api_key;
    if (!apiKey) return res.status(400).json({ error: 'Loyverse API key is not configured.' });

    const product = await Product.findOne({ where: { id: productId, brand_id: brandId } });
    if (!product) return res.status(404).json({ error: 'Product not found' });

    const loyResult = await fetchAllLoyversePages(apiKey, '/items');
    const loyItems = loyResult.items.filter((i: any) => !i.deleted_at);

    let match: { loyverse_id: string; loyverse_name: string; loyverse_sku: string | null; match_type: string } | null = null;

    if (product.sku) {
      const bySku = loyItems.find((l: any) => {
        const loySku = getLoyverseItemSku(l);
        return loySku && loySku === product.sku;
      });
      if (bySku) {
        match = { loyverse_id: bySku.id, loyverse_name: bySku.item_name, loyverse_sku: getLoyverseItemSku(bySku), match_type: 'sku' };
      }
    }

    if (!match && product.name) {
      let best: { item: any; score: number } | null = null;
      for (const l of loyItems) {
        const score = nameSimilarity(product.name, l.item_name ?? '');
        if (score >= NAME_SIMILARITY_THRESHOLD && (!best || score > best.score)) {
          best = { item: l, score };
        }
      }
      if (best) {
        match = { loyverse_id: best.item.id, loyverse_name: best.item.item_name, loyverse_sku: getLoyverseItemSku(best.item), match_type: 'name' };
      }
    }

    return res.json({ match });
  } catch (err: any) {
    console.error('Match product against Loyverse error:', err);
    const isTimeout = err?.message?.includes('timed out');
    if (isTimeout) return res.status(502).json({ error: 'Connection to Loyverse timed out.' });
    return res.status(500).json({ error: 'Failed to match product against Loyverse.' });
  }
};

// ---------------------------------------------------------------------------
// POST /api/loyverse-sync/products/:id/push
// ---------------------------------------------------------------------------

export const pushProductToLoyverse = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const productId = parseInt(req.params.id as string, 10);
    const { loyverse_item_id: loyIdOverride } = req.body ?? {};

    const brand = await Brand.findByPk(brandId);
    if (!brand) return res.status(404).json({ error: 'Brand not found' });
    if (!(brand as any).loyverse_enabled) return res.status(400).json({ error: 'Loyverse is not enabled for this brand.' });
    const apiKey: string | undefined = (brand as any).loyverse_api_key;
    if (!apiKey) return res.status(400).json({ error: 'Loyverse API key is not configured.' });

    const product = await Product.findOne({
      where: { id: productId, brand_id: brandId },
      include: [
        { model: ProductImage, as: 'images', attributes: ['id', 'path', 'sort_order'], separate: true, order: [['sort_order', 'ASC']] },
        { model: ProductCategory, as: 'categories', attributes: ['id', 'name', 'color', 'loyverse_id'], through: { attributes: [] } },
        { model: ProductVariant, as: 'variants', include: [{ model: ProductAttributeValue, as: 'attributeValues', through: { attributes: [] }, include: [{ model: ProductAttribute, as: 'attribute', attributes: ['name'] }] }] },
      ],
    } as any);
    if (!product) return res.status(404).json({ error: 'Product not found' });

    const dpJson = (product as any).toJSON();
    const targetLoyId: string | null = loyIdOverride ?? (product as any).loyverse_id ?? null;

    // For simple products with no local variant rows, buildLoyverseItemPayload cannot
    // include a variant_id (it has nothing to read it from). Without a variant_id,
    // Loyverse creates a brand-new variant on every POST, which (a) loses the existing
    // stock count and (b) has no stores attached so the inventory push is skipped.
    // Fix: if the item already exists in Loyverse, GET it first to retrieve the
    // existing variant_id and patch it into dpJson so the builder can include it.
    const hasNoLocalVariants = !dpJson.has_variants && (!dpJson.variants || dpJson.variants.length === 0);
    if (hasNoLocalVariants && targetLoyId) {
      const existingItem = await loyverseRequest(apiKey, 'GET', `/items/${targetLoyId}`);
      if (existingItem.status === 200 && existingItem.body?.variants?.length > 0) {
        const existingVariantId: string = existingItem.body.variants[0].variant_id;
        dpJson.variants = [{ loyverse_id: existingVariantId }];
        console.log(`[pushProductToLoyverse] resolved existing Loyverse variant_id for simple product: ${existingVariantId}`);
      }
    }

    const payload = buildLoyverseItemPayload(dpJson, targetLoyId);
    console.log(`[pushProductToLoyverse] product #${productId} payload:`, JSON.stringify(payload));

    const result = await loyverseRequest(apiKey, 'POST', '/items', payload);
    console.log(`[pushProductToLoyverse] Loyverse response status: ${result.status}, body:`, JSON.stringify(result.body));

    if (result.status < 200 || result.status >= 300) {
      const msg = result.body?.message || result.body?.error || JSON.stringify(result.body);
      if (result.status === 404 && targetLoyId) {
        console.warn(`[loyverseSync] Loyverse item ${targetLoyId} no longer exists — clearing loyverse_id from product #${productId}`);
        await Product.update({ loyverse_id: null } as any, { where: { id: productId, brand_id: brandId } });
      }
      return res.status(502).json({ error: `Loyverse returned HTTP ${result.status}: ${msg}` });
    }

    let loyItem = result.body;
    (product as any).loyverse_id = loyItem.id;
    (product as any).sync_to_loyverse = true;
    await product.save();

    // Re-fetch the item from Loyverse — the POST response often returns variants with empty
    // stores arrays, which causes the inventory push to be skipped. A subsequent GET returns
    // the fully-populated item with stores attached.
    const refetchResult = await loyverseRequest(apiKey, 'GET', `/items/${loyItem.id}`);
    if (refetchResult.status === 200 && refetchResult.body?.variants?.length > 0) {
      loyItem = refetchResult.body;
    }

    // Map dashboard variants to the Loyverse variant IDs returned by the API.
    // Use dpJson.variants (plain JSON, includes attributeValues) — same array that was passed
    // to buildLoyverseItemPayload — so matchLoyverseVariant can use option1_value as a key.
    const dpVariants: any[] = dpJson.variants ?? [];
    const loyVariants: any[] = loyItem.variants ?? [];
    console.log(`[pushProductToLoyverse] local variants:`, JSON.stringify(dpVariants.map((v: any) => ({ id: v.id, sku: v.sku, loyverse_id: v.loyverse_id }))));
    console.log(`[pushProductToLoyverse] loyverse returned variants:`, JSON.stringify(loyVariants));

    for (let i = 0; i < loyVariants.length; i++) {
      const loyv = loyVariants[i];
      const dv = matchLoyverseVariant(loyv, dpVariants, i);
      if (dv && dv.loyverse_id !== loyv.variant_id) {
        await ProductVariant.update({ loyverse_id: loyv.variant_id }, { where: { id: dv.id } });
        dv.loyverse_id = loyv.variant_id;
      }
    }

    // Push primary image (or first by sort_order if none marked primary)
    const sortedImages = (dpJson.images ?? []).slice().sort((a: any, b: any) => a.sort_order - b.sort_order);
    const primaryImage = sortedImages.find((img: any) => img.is_primary) ?? sortedImages[0];
    if (primaryImage?.path) {
      await uploadImageToLoyverse(apiKey, loyItem.id, primaryImage.path).catch(() => {
        console.warn(`[pushProductToLoyverse] image upload failed for product #${productId}`);
      });
    }

    // Push inventory levels if the product tracks stock.
    // Use store IDs from the Loyverse item response (more reliable than brand.loyverse_store_id).
    console.log(`[pushProductToLoyverse] track_inventory=${(product as any).track_inventory}, loyverse_inventory_location_id=${(product as any).loyverse_inventory_location_id}`);
    if ((product as any).track_inventory && loyVariants.length > 0) {
      const syncLocId = await getSyncLocationId((product as any).loyverse_inventory_location_id, brandId);
      console.log(`[pushProductToLoyverse] resolved syncLocId=${syncLocId}`);
      if (syncLocId != null) {
        const inventoryLevels: any[] = [];

        // Collect all store IDs from the loyItem variant stores.
        // For newly created items, stores may not be attached yet — fall back to brand.loyverse_store_id.
        const loyStoreIds: string[] = [];
        for (const loyv of loyVariants) {
          for (const s of (loyv.stores ?? [])) {
            if (s.store_id && !loyStoreIds.includes(s.store_id)) loyStoreIds.push(s.store_id);
          }
        }
        if (loyStoreIds.length === 0 && (brand as any).loyverse_store_id) {
          loyStoreIds.push((brand as any).loyverse_store_id);
        }
        console.log(`[pushProductToLoyverse] store IDs:`, loyStoreIds);

        if (dpVariants.length > 0) {
          // Product has local variants — look up inventory per variant per store
          for (const v of dpVariants) {
            const loyVariantId: string | null = (v as any).loyverse_id ?? null;
            if (!loyVariantId) continue;
            const qty = await getInventoryQty(productId, syncLocId, (v as any).id);
            for (const sid of loyStoreIds) {
              inventoryLevels.push({ variant_id: loyVariantId, store_id: sid, stock_after: qty });
            }
          }
        } else {
          // Simple product with no local variant rows — inventory stored with variant_id = null
          const qty = await getInventoryQty(productId, syncLocId, null);
          for (const sid of loyStoreIds) {
            inventoryLevels.push({ variant_id: loyVariants[0].variant_id, store_id: sid, stock_after: qty });
          }
        }

        console.log(`[pushProductToLoyverse] inventory levels to push:`, JSON.stringify(inventoryLevels));
        if (inventoryLevels.length > 0) {
          const invResult = await loyverseRequest(apiKey, 'POST', '/inventory', { inventory_levels: inventoryLevels });
          console.log(`[pushProductToLoyverse] inventory push status: ${invResult.status}, body:`, JSON.stringify(invResult.body));
        }
      }
    }

    return res.json({
      loyverse_id: (product as any).loyverse_id,
      sync_to_loyverse: (product as any).sync_to_loyverse,
    });
  } catch (err: any) {
    console.error('Push product to Loyverse error:', err);
    sendWebhookErrorNotification({
      brandId: req.user.brand_id,
      source: 'Loyverse Push',
      error: err,
    }).catch(() => {});
    const isTimeout = err?.message?.includes('timed out');
    if (isTimeout) return res.status(502).json({ error: 'Connection to Loyverse timed out.' });
    return res.status(500).json({ error: 'Failed to push product to Loyverse.' });
  }
};
