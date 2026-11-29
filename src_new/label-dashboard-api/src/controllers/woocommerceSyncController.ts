import { Request, Response } from 'express';
import https from 'https';
import { URL } from 'url';
import Brand from '../models/Brand';
import Product from '../models/Product';
import ProductVariant from '../models/ProductVariant';
import ProductImage from '../models/ProductImage';
import ProductCategory from '../models/ProductCategory';
import ProductProductCategory from '../models/ProductProductCategory';
import ProductAttributeValue from '../models/ProductAttributeValue';
import ProductAttribute from '../models/ProductAttribute';
import ProductVariantAttribute from '../models/ProductVariantAttribute';
import { sequelize } from '../config/database';

interface AuthRequest extends Request {
  user: { id: number; brand_id: number; is_admin: boolean };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function normalizeUrl(raw: string): string {
  let url = raw.trim().replace(/\/$/, '');
  if (!url.startsWith('http://') && !url.startsWith('https://')) {
    url = `https://${url}`;
  }
  return url;
}

function basicAuthHeader(key: string, secret: string): string {
  return `Basic ${Buffer.from(`${key}:${secret}`).toString('base64')}`;
}

function wcRequest(
  urlStr: string,
  auth: string,
  method: 'GET' | 'POST' | 'PUT',
  body?: object,
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const bodyStr = body ? JSON.stringify(body) : undefined;
    const options = {
      hostname: parsed.hostname,
      port: parsed.port || 443,
      path: parsed.pathname + parsed.search,
      method,
      headers: {
        Authorization: auth,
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

    req.on('timeout', () => { req.destroy(); reject(new Error('Request timed out')); });
    req.on('error', reject);
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

/** Fetch all pages from a WooCommerce paginated endpoint (up to 500 items). */
async function fetchAllWcPages(baseUrl: string, auth: string): Promise<any[]> {
  const items: any[] = [];
  let page = 1;
  const perPage = 100;
  while (true) {
    const url = `${baseUrl}?per_page=${perPage}&page=${page}`;
    const result = await wcRequest(url, auth, 'GET');
    if (result.status !== 200 || !Array.isArray(result.body) || result.body.length === 0) break;
    items.push(...result.body);
    if (result.body.length < perPage) break;
    page++;
    if (items.length >= 500) break; // safety cap
  }
  return items;
}

// ---------------------------------------------------------------------------
// Fuzzy name matching (strict-ish)
// Returns a similarity score 0–1 based on normalized Levenshtein distance.
// ---------------------------------------------------------------------------

function normalizeName(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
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
// Match dashboard products against WooCommerce products
// ---------------------------------------------------------------------------

type MatchType = 'woocommerce_id' | 'sku' | 'name';

interface MatchedPair {
  dashboard_product: any;
  wc_product: any;
  match_type: MatchType;
}

function matchProducts(
  dashboardProducts: any[],
  wcProducts: any[],
): {
  matched: MatchedPair[];
  only_on_dashboard: any[];
  only_on_woocommerce: any[];
} {
  const matchedWcIds = new Set<number>();
  const matchedDashboardIds = new Set<number>();
  const matched: MatchedPair[] = [];

  // Pass 1: match by woocommerce_id
  for (const dp of dashboardProducts) {
    if (!dp.woocommerce_id) continue;
    const wc = wcProducts.find((w) => w.id === dp.woocommerce_id);
    if (wc) {
      matched.push({ dashboard_product: dp, wc_product: wc, match_type: 'woocommerce_id' });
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
      matched.push({ dashboard_product: dp, wc_product: wc, match_type: 'sku' });
      matchedWcIds.add(wc.id);
      matchedDashboardIds.add(dp.id);
    }
  }

  // Pass 3: fuzzy name match (strict threshold)
  for (const dp of dashboardProducts) {
    if (matchedDashboardIds.has(dp.id)) continue;
    let bestWc: any = null;
    let bestScore = NAME_SIMILARITY_THRESHOLD;
    for (const wc of wcProducts) {
      if (matchedWcIds.has(wc.id)) continue;
      const score = nameSimilarity(dp.name, wc.name);
      if (score >= bestScore) {
        bestScore = score;
        bestWc = wc;
      }
    }
    if (bestWc) {
      matched.push({ dashboard_product: dp, wc_product: bestWc, match_type: 'name' });
      matchedWcIds.add(bestWc.id);
      matchedDashboardIds.add(dp.id);
    }
  }

  const only_on_dashboard = dashboardProducts.filter((dp) => !matchedDashboardIds.has(dp.id));
  const only_on_woocommerce = wcProducts.filter((w) => !matchedWcIds.has(w.id));

  return { matched, only_on_dashboard, only_on_woocommerce };
}

// ---------------------------------------------------------------------------
// WooCommerce product payload builder
// ---------------------------------------------------------------------------

function dashboardStatusToWc(status: string): string {
  return status === 'active' ? 'publish' : 'draft';
}

function stripHtml(html: string): string {
  return html.replace(/<[^>]*>/g, '');
}

/** Build a WooCommerce product body from a dashboard product (with its variants/images/categories). */
function buildWcProductPayload(product: any, storeUrl: string): object {
  const isVariable = product.has_variants && product.variants?.length > 1;
  const type = isVariable ? 'variable' : 'simple';

  // Categories: map dashboard woocommerce_id if available
  const categories = (product.categories ?? [])
    .filter((c: any) => c.woocommerce_id)
    .map((c: any) => ({ id: c.woocommerce_id }));

  // Images: use full URL if relative
  const images = (product.images ?? []).map((img: any) => {
    const src = img.path.startsWith('http') ? img.path : `${storeUrl}${img.path}`;
    return { src };
  });

  const base: any = {
    name: product.name,
    type,
    status: dashboardStatusToWc(product.status),
    description: product.description ?? '',
    short_description: '',
    sku: product.sku ?? '',
    regular_price: product.price != null ? String(product.price) : '',
    categories,
    images,
  };

  if (isVariable) {
    // Build attributes from variants
    const attrMap = new Map<string, Set<string>>();
    for (const variant of product.variants ?? []) {
      for (const av of variant.attributeValues ?? []) {
        const attrName = av.attribute?.name ?? 'Attribute';
        if (!attrMap.has(attrName)) attrMap.set(attrName, new Set());
        attrMap.get(attrName)!.add(av.value);
      }
    }
    base.attributes = Array.from(attrMap.entries()).map(([name, values]) => ({
      name,
      visible: true,
      variation: true,
      options: Array.from(values),
    }));

    base.variations = (product.variants ?? []).map((v: any) => {
      const attrs = (v.attributeValues ?? []).map((av: any) => ({
        attribute: av.attribute?.name ?? 'Attribute',
        option: av.value,
      }));
      return {
        ...(v.woocommerce_id ? { id: v.woocommerce_id } : {}),
        sku: v.sku ?? '',
        regular_price: v.price_override != null ? String(v.price_override) : (product.price != null ? String(product.price) : ''),
        status: dashboardStatusToWc(v.status),
        attributes: attrs,
      };
    });
  }

  return base;
}

// ---------------------------------------------------------------------------
// syncVariantsFromWc
// Syncs the full attribute/variant structure of a WooCommerce variable product
// into the dashboard. Idempotent — safe to call on both import and update.
//
// WooCommerce data expected:
//   wcProduct.attributes: [{ name: "Color", options: ["Red","Blue"], variation: true }]
//   wcVariations: [{ id: 101, sku: "X-RED", price: "25", status: "publish",
//                    attributes: [{ name: "Color", option: "Red" }] }]
// ---------------------------------------------------------------------------

async function syncVariantsFromWc(
  product: any,         // Dashboard Product instance
  brandId: number,
  wcProduct: any,       // Raw WC product JSON
  wcVariations: any[],  // Raw WC variation JSON array
): Promise<void> {
  // ---- 1. Ensure ProductAttribute + ProductAttributeValue rows exist --------
  // Map: lowercase attribute name → { attribute, valueMap: lowercase value → PAV }
  const attrByName = new Map<string, { attr: any; valueMap: Map<string, any> }>();

  for (const wcAttr of (wcProduct.attributes ?? []).filter((a: any) => a.variation)) {
    const attrName = wcAttr.name?.trim();
    if (!attrName) continue;

    const [attr] = await ProductAttribute.findOrCreate({
      where: { product_id: product.id, name: attrName },
      defaults: { brand_id: brandId, product_id: product.id, name: attrName, sort_order: 0 },
    });

    const valueMap = new Map<string, any>();
    for (const optionValue of (wcAttr.options ?? [])) {
      const val = optionValue?.trim();
      if (!val) continue;
      const [pav] = await ProductAttributeValue.findOrCreate({
        where: { attribute_id: attr.id, value: val },
        defaults: { attribute_id: attr.id, value: val, sort_order: 0 },
      });
      valueMap.set(val.toLowerCase(), pav);
    }

    attrByName.set(attrName.toLowerCase(), { attr, valueMap });
  }

  // ---- 2. Sync each WC variation -------------------------------------------
  const existingVariants: any[] = await ProductVariant.findAll({ where: { product_id: product.id } });

  for (const wcv of wcVariations) {
    // Find existing variant by woocommerce_id, then by SKU
    let variant: any = existingVariants.find((v: any) => v.woocommerce_id === wcv.id);
    if (!variant && wcv.sku) {
      variant = existingVariants.find((v: any) => v.sku && v.sku === wcv.sku);
    }

    if (variant) {
      // Update existing variant fields
      variant.sku = wcv.sku || variant.sku;
      variant.price_override = wcv.price ? parseFloat(wcv.price) : variant.price_override;
      variant.status = wcv.status === 'publish' ? 'active' : 'inactive';
      variant.woocommerce_id = wcv.id;
      await variant.save();
    } else {
      // Create new variant
      variant = await ProductVariant.create({
        product_id: product.id,
        sku: wcv.sku || null,
        price_override: wcv.price ? parseFloat(wcv.price) : null,
        status: wcv.status === 'publish' ? 'active' : 'inactive',
        woocommerce_id: wcv.id,
      });
    }

    // ---- 3. Sync variant attribute assignments --------------------------------
    // Resolve the attribute_value_ids for this variation from WC attribute options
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
      // Load existing attribute assignments for this variant
      const existing = await ProductVariantAttribute.findAll({ where: { variant_id: variant.id } });
      const existingAvIds = existing.map((r: any) => r.attribute_value_id);

      // Add only new assignments (avoid unique constraint errors)
      const toAdd = newAvIds.filter((id) => !existingAvIds.includes(id));
      if (toAdd.length > 0) {
        await ProductVariantAttribute.bulkCreate(
          toAdd.map((avId) => ({ variant_id: variant.id, attribute_value_id: avId })),
          { ignoreDuplicates: true },
        );
      }
    }
  }

  // Ensure has_variants is set
  if (!product.has_variants) {
    product.has_variants = true;
    await product.save();
  }
}

// ---------------------------------------------------------------------------
// GET /api/products/woocommerce/sync-preview
// ---------------------------------------------------------------------------

export const getWoocommerceSyncPreview = async (req: AuthRequest, res: Response) => {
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

    const storeUrl = normalizeUrl(woocommerce_url);
    const auth = basicAuthHeader(woocommerce_consumer_key, woocommerce_consumer_secret);

    // Fetch WooCommerce products
    const wcProducts = await fetchAllWcPages(`${storeUrl}/wp-json/wc/v3/products`, auth);

    // Fetch dashboard products that have sync_to_woocommerce enabled
    const dashboardProducts = await Product.findAll({
      where: { brand_id: brandId, sync_to_woocommerce: true },
      include: [
        { model: ProductImage, as: 'images', attributes: ['id', 'path', 'sort_order'], separate: true, order: [['sort_order', 'ASC']] },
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
    });

    const { matched, only_on_dashboard, only_on_woocommerce } = matchProducts(
      dashboardProducts.map((p) => p.toJSON()),
      wcProducts,
    );

    return res.json({
      matched,
      only_on_dashboard,
      only_on_woocommerce,
      wc_total: wcProducts.length,
      dashboard_total: dashboardProducts.length,
    });
  } catch (err: any) {
    console.error('WooCommerce sync preview error:', err);
    const isTimeout = err?.message?.includes('timed out');
    if (isTimeout) return res.status(502).json({ error: 'Connection to WooCommerce timed out.' });
    return res.status(500).json({ error: 'Failed to fetch WooCommerce sync preview.' });
  }
};

// ---------------------------------------------------------------------------
// POST /api/products/woocommerce/sync
// Body: {
//   pull: boolean,
//   push: boolean,
//   // For pull: list of WC product IDs to import or link
//   wc_products_to_import: number[],       // new WC products to import as dashboard products
//   wc_to_dashboard_matches: { dashboard_product_id: number; wc_product_id: number }[],  // update dashboard from WC
//   // For push: list of dashboard product IDs to push
//   dashboard_products_to_push: number[],  // new/unlinked dashboard products to create on WC
//   dashboard_to_wc_matches: { dashboard_product_id: number; wc_product_id: number }[],  // update WC from dashboard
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

    const storeUrl = normalizeUrl(woocommerce_url);
    const auth = basicAuthHeader(woocommerce_consumer_key, woocommerce_consumer_secret);

    const {
      pull = false,
      push = false,
      wc_products_to_import = [],
      wc_to_dashboard_matches = [],
      dashboard_products_to_push = [],
      dashboard_to_wc_matches = [],
    } = req.body;

    const results = {
      pulled_created: 0,
      pulled_updated: 0,
      pushed_created: 0,
      pushed_updated: 0,
      errors: [] as string[],
    };

    // -------------------------------------------------------------------------
    // PULL: import or update dashboard products from WooCommerce
    // -------------------------------------------------------------------------
    if (pull) {
      // Update matched dashboard products from WC
      for (const match of wc_to_dashboard_matches) {
        try {
          const wcResult = await wcRequest(
            `${storeUrl}/wp-json/wc/v3/products/${match.wc_product_id}`,
            auth,
            'GET',
          );
          if (wcResult.status !== 200) {
            results.errors.push(`Could not fetch WC product #${match.wc_product_id}`);
            continue;
          }
          const wcp = wcResult.body;
          const dp = await Product.findOne({ where: { id: match.dashboard_product_id, brand_id: brandId } });
          if (!dp) continue;
          dp.name = wcp.name ?? dp.name;
          dp.description = wcp.description ? stripHtml(wcp.description) : dp.description;
          dp.sku = wcp.sku || dp.sku;
          dp.price = wcp.price ? parseFloat(wcp.price) : dp.price;
          dp.status = wcp.status === 'publish' ? 'active' : 'inactive';
          dp.woocommerce_id = wcp.id;
          await dp.save();

          // Update variants + attributes if variable product
          if (wcp.type === 'variable') {
            const varDetails = await fetchAllWcPages(
              `${storeUrl}/wp-json/wc/v3/products/${wcp.id}/variations`,
              auth,
            );
            await syncVariantsFromWc(dp, brandId, wcp, varDetails);
          }
          results.pulled_updated++;
        } catch (e: any) {
          results.errors.push(`Error updating product #${match.dashboard_product_id}: ${e.message}`);
        }
      }

      // Import new WC products as dashboard products
      for (const wcId of wc_products_to_import) {
        try {
          const wcResult = await wcRequest(
            `${storeUrl}/wp-json/wc/v3/products/${wcId}`,
            auth,
            'GET',
          );
          if (wcResult.status !== 200) {
            results.errors.push(`Could not fetch WC product #${wcId}`);
            continue;
          }
          const wcp = wcResult.body;
          const created = await Product.create({
            brand_id: brandId,
            name: wcp.name,
            description: wcp.description ? stripHtml(wcp.description) : null,
            sku: wcp.sku || null,
            price: wcp.price ? parseFloat(wcp.price) : null,
            status: wcp.status === 'publish' ? 'active' : 'inactive',
            has_variants: wcp.type === 'variable',
            woocommerce_id: wcp.id,
            sync_to_woocommerce: true,
          });

          // Import categories
          if (Array.isArray(wcp.categories)) {
            for (const wcCat of wcp.categories) {
              const dbCat = await ProductCategory.findOne({
                where: { brand_id: brandId, woocommerce_id: wcCat.id },
              });
              if (dbCat) {
                await ProductProductCategory.create({
                  product_id: created.id,
                  category_id: dbCat.id,
                } as any);
              }
            }
          }

          // Import variants + attributes if variable
          if (wcp.type === 'variable') {
            const varDetails = await fetchAllWcPages(
              `${storeUrl}/wp-json/wc/v3/products/${wcp.id}/variations`,
              auth,
            );
            await syncVariantsFromWc(created, brandId, wcp, varDetails);
          }

          results.pulled_created++;
        } catch (e: any) {
          results.errors.push(`Error importing WC product #${wcId}: ${e.message}`);
        }
      }
    }

    // -------------------------------------------------------------------------
    // PUSH: create or update WooCommerce products from dashboard
    // -------------------------------------------------------------------------
    if (push) {
      const fetchProductWithDetails = async (productId: number) => {
        return Product.findOne({
          where: { id: productId, brand_id: brandId },
          include: [
            { model: ProductImage, as: 'images', attributes: ['id', 'path', 'sort_order'], separate: true, order: [['sort_order', 'ASC']] },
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

      // Update matched WC products from dashboard
      for (const match of dashboard_to_wc_matches) {
        try {
          const dp = await fetchProductWithDetails(match.dashboard_product_id);
          if (!dp) continue;
          const payload = buildWcProductPayload(dp.toJSON(), storeUrl);
          const result = await wcRequest(
            `${storeUrl}/wp-json/wc/v3/products/${match.wc_product_id}`,
            auth,
            'PUT',
            payload,
          );
          if (result.status < 200 || result.status >= 300) {
            results.errors.push(`Failed to update WC product #${match.wc_product_id}: HTTP ${result.status}`);
            continue;
          }
          dp.woocommerce_id = result.body.id;
          await dp.save();

          // After pushing to WC, back-fill woocommerce_ids on variants by SKU
          if (dp.has_variants) {
            const varDetails = await fetchAllWcPages(
              `${storeUrl}/wp-json/wc/v3/products/${result.body.id}/variations`,
              auth,
            );
            const dbVariants = await ProductVariant.findAll({ where: { product_id: dp.id } });
            for (const v of dbVariants) {
              const wcv = varDetails.find(
                (wv: any) => wv.id === v.woocommerce_id || (v.sku && wv.sku === v.sku),
              );
              if (wcv && v.woocommerce_id !== wcv.id) {
                await ProductVariant.update({ woocommerce_id: wcv.id }, { where: { id: v.id } });
              }
            }
          }

          results.pushed_updated++;
        } catch (e: any) {
          results.errors.push(`Error pushing product #${match.dashboard_product_id}: ${e.message}`);
        }
      }

      // Create new WC products from dashboard
      for (const productId of dashboard_products_to_push) {
        try {
          const dp = await fetchProductWithDetails(productId);
          if (!dp) continue;
          const payload = buildWcProductPayload(dp.toJSON(), storeUrl);
          const result = await wcRequest(
            `${storeUrl}/wp-json/wc/v3/products`,
            auth,
            'POST',
            payload,
          );
          if (result.status < 200 || result.status >= 300) {
            results.errors.push(`Failed to create WC product for "${dp.name}": HTTP ${result.status}`);
            continue;
          }
          dp.woocommerce_id = result.body.id;
          await dp.save();

          // After creating on WC, back-fill woocommerce_ids on variants by SKU
          if (dp.has_variants) {
            const varDetails = await fetchAllWcPages(
              `${storeUrl}/wp-json/wc/v3/products/${result.body.id}/variations`,
              auth,
            );
            const dbVariants = await ProductVariant.findAll({ where: { product_id: dp.id } });
            for (const v of dbVariants) {
              const wcv = varDetails.find((wv: any) => v.sku && wv.sku === v.sku);
              if (wcv) {
                await ProductVariant.update({ woocommerce_id: wcv.id }, { where: { id: v.id } });
              }
            }
          }

          results.pushed_created++;
        } catch (e: any) {
          results.errors.push(`Error pushing product "${e.message}"`);
        }
      }
    }

    return res.json({ success: true, results });
  } catch (err: any) {
    console.error('WooCommerce sync execute error:', err);
    return res.status(500).json({ error: 'Failed to execute WooCommerce sync.' });
  }
};

// ---------------------------------------------------------------------------
// PUT /api/products/:id/woocommerce/settings
// ---------------------------------------------------------------------------

export const updateProductWoocommerceSettings = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const productId = parseInt(req.params.id as string, 10);
    const { sync_to_woocommerce } = req.body;

    const product = await Product.findOne({ where: { id: productId, brand_id: brandId } });
    if (!product) return res.status(404).json({ error: 'Product not found' });

    if (typeof sync_to_woocommerce === 'boolean') {
      product.sync_to_woocommerce = sync_to_woocommerce;
    }
    await product.save();

    return res.json({ id: product.id, sync_to_woocommerce: product.sync_to_woocommerce, woocommerce_id: product.woocommerce_id });
  } catch (err) {
    console.error('Update product WooCommerce settings error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
};
