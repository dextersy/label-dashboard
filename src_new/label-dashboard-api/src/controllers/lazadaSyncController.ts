/**
 * lazadaSyncController.ts
 *
 * User-initiated Lazada sync: preview → execute, plus per-product link/push/settings.
 * The actual pushes live in utils/lazadaSync.ts.
 */

import { Request, Response } from 'express';
import { Brand, Location, Product, ProductImage, ProductVariant } from '../models/index';
import {
  fetchAllLazadaItems,
  isLazadaConnected,
  LazadaApiError,
  lazadaRequest,
  LAZADA_MAX_ITEMS,
} from '../utils/lazadaClient';
import {
  createLazadaListing,
  getLazadaListingBlockers,
  LazadaSyncError,
  pairLazadaSkus,
  pushProductToLinkedLazadaListing,
  removeLazadaListing,
  syncLazadaListing,
} from '../utils/lazadaSync';
import { excludeLockedFromPreview, getUnsyncableProductIds } from '../utils/productUtils';

interface AuthRequest extends Request {
  user: { id: number; brand_id: number; is_admin: boolean };
}

const NAME_SIMILARITY_THRESHOLD = 0.8;

type MatchType = 'lazada_id' | 'sku' | 'name';

interface FieldSummary {
  conflicts: string[];
  fills_to_dashboard: string[];
  fills_to_lazada: string[];
}

function sendError(res: Response, context: string, err: any): Response {
  if (err instanceof LazadaSyncError) return res.status(422).json({ error: err.message });
  if (err instanceof LazadaApiError) {
    console.warn(`[lazadaSync] ${context}: ${err.code} ${err.message}`);
    return res.status(502).json({ error: `Lazada: ${err.message}` });
  }
  console.error(`[lazadaSync] ${context} error:`, err);
  return res.status(500).json({ error: 'Internal server error' });
}

/** Error text for a per-item result list; internal errors are logged, not exposed. */
function itemError(context: string, err: any): string {
  if (err instanceof LazadaSyncError || err instanceof LazadaApiError) return err.message;
  console.error(`[lazadaSync] ${context} error:`, err);
  return 'Unexpected error';
}

async function requireConnection(brandId: number): Promise<void> {
  if (!isLazadaConnected(await Brand.findByPk(brandId))) {
    throw new LazadaSyncError('Lazada is not connected. Connect it in Admin > Integrations first.');
  }
}

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

function normalizeName(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim();
}

function levenshtein(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = a[i - 1] === b[j - 1]
        ? previous[j - 1]
        : 1 + Math.min(previous[j], current[j - 1], previous[j - 1]);
    }
    previous = current;
  }
  return previous[b.length];
}

function nameSimilarity(a: string, b: string): number {
  const [na, nb] = [normalizeName(a), normalizeName(b)];
  const maxLen = Math.max(na.length, nb.length);
  return maxLen === 0 ? 0 : 1 - levenshtein(na, nb) / maxLen;
}

/** Seller SKUs a dashboard product is known by: its own, or its variants'. */
function dashboardSkus(product: any): string[] {
  const skus = product.has_variants ? (product.variants ?? []).map((v: any) => v.sku) : [product.sku];
  return skus.filter(Boolean);
}

/** 3-pass match (linked ID → exact SKU → similar name). Each listing is matched at most once. */
export function matchLazadaProducts(products: any[], items: any[]) {
  const matched: Array<{ dashboard_product: any; lazada_item: any; match_type: MatchType }> = [];
  const freeItems = new Map<string, any>(items.map((i) => [String(i.item_id), i]));
  let remaining = products;

  const pass = (match_type: MatchType, find: (product: any) => any) => {
    remaining = remaining.filter((dashboard_product) => {
      const lazada_item = find(dashboard_product);
      if (!lazada_item) return true;
      freeItems.delete(String(lazada_item.item_id));
      matched.push({ dashboard_product, lazada_item, match_type });
      return false;
    });
  };

  pass('lazada_id', (p) => (p.lazada_id ? freeItems.get(p.lazada_id) : undefined));
  pass('sku', (p) => {
    const skus = new Set(dashboardSkus(p));
    return [...freeItems.values()].find((i) => (i.skus ?? []).some((s: any) => skus.has(s.SellerSku)));
  });
  pass('name', (p) => {
    let best: any;
    let bestScore = NAME_SIMILARITY_THRESHOLD;
    for (const item of freeItems.values()) {
      const score = nameSimilarity(p.name, item.attributes?.name ?? '');
      if (score > bestScore) { best = item; bestScore = score; }
    }
    return best;
  });

  return { matched, only_on_dashboard: remaining, only_on_lazada: [...freeItems.values()] };
}

// ---------------------------------------------------------------------------
// Field summary
// ---------------------------------------------------------------------------

/** Dashboard and Lazada both store HTML; compare the visible text only. */
function plainText(html: any): string | null {
  if (html == null) return null;
  return String(html)
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ').trim() || null;
}

/** Missing and zero both mean "not set" for prices and package sizes. */
function positive(value: any, decimals: number): string | null {
  const n = parseFloat(String(value ?? ''));
  return n > 0 ? n.toFixed(decimals) : null;
}

function computeProductFieldSummary(dp: any, item: any): FieldSummary {
  const summary: FieldSummary = { conflicts: [], fills_to_dashboard: [], fills_to_lazada: [] };
  const compare = (field: string, dash: string | null, lazada: string | null) => {
    if (dash === lazada) return;
    const bucket = !dash ? summary.fills_to_dashboard : !lazada ? summary.fills_to_lazada : summary.conflicts;
    if (!bucket.includes(field)) bucket.push(field);
  };

  compare('name', dp.name?.trim() || null, item.attributes?.name?.trim() || null);
  compare('description', plainText(dp.description), plainText(item.attributes?.description));

  const links = pairLazadaSkus(dp, dp.variants ?? [], item);
  for (const { sku, variant } of links) {
    compare('price', positive(variant?.price_override ?? dp.price, 2), positive(sku.price, 2));
  }
  const firstSku = links[0]?.sku;
  if (firstSku) {
    compare('weight', positive(dp.weight, 3), positive(firstSku.package_weight, 3));
    for (const side of ['package_length', 'package_width', 'package_height']) {
      compare('dimensions', positive(dp[side], 2), positive(firstSku[side], 2));
    }
    if (!dp.has_variants && !dp.sku && firstSku.SellerSku) summary.fills_to_dashboard.push('sku');
  }
  return summary;
}

/** Only what the UI needs from a listing. */
function toListItem(item: any) {
  return {
    item_id: String(item.item_id),
    name: item.attributes?.name ?? '',
    seller_skus: (item.skus ?? []).map((s: any) => s.SellerSku).filter(Boolean),
  };
}

// ---------------------------------------------------------------------------
// GET /api/lazada-sync/preview
// ---------------------------------------------------------------------------

export const getLazadaPreview = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    await requireConnection(brandId);

    const [products, { items, truncated }] = await Promise.all([
      Product.findAll({
        where: { brand_id: brandId, status: 'active' },
        include: [
          {
            model: ProductImage, as: 'images', attributes: ['id', 'path', 'sort_order', 'is_primary'],
            separate: true, order: [['is_primary', 'DESC'], ['sort_order', 'ASC']],
          },
          { model: ProductVariant, as: 'variants', attributes: ['id', 'sku', 'price_override', 'lazada_sku_id'] },
        ],
      }),
      fetchAllLazadaItems(brandId),
    ]);

    const warnings = truncated
      ? [`Only the first ${LAZADA_MAX_ITEMS} Lazada listings were loaded. Products shown as missing may already be listed.`]
      : [];
    const result = await excludeLockedFromPreview(
      brandId, matchLazadaProducts(products.map((p) => p.toJSON()), items), warnings,
    );
    return res.json({
      warnings,
      products: {
        matched: result.matched.map((m) => ({
          dashboard_product: m.dashboard_product,
          lazada_item: toListItem(m.lazada_item),
          match_type: m.match_type,
          is_linked: m.match_type === 'lazada_id' && m.dashboard_product.sync_to_lazada === true,
          field_summary: computeProductFieldSummary(m.dashboard_product, m.lazada_item),
        })),
        only_on_dashboard: result.only_on_dashboard.map((p) => ({ ...p, blockers: getLazadaListingBlockers(p) })),
        only_on_lazada: result.only_on_lazada.map(toListItem),
      },
    });
  } catch (err) {
    return sendError(res, 'preview', err);
  }
};

// ---------------------------------------------------------------------------
// POST /api/lazada-sync/sync
// ---------------------------------------------------------------------------

export const executeLazadaSync = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    await requireConnection(brandId);

    const matched: any[] = Array.isArray(req.body.matched_products) ? req.body.matched_products : [];
    const toPush: any[] = Array.isArray(req.body.dashboard_products_to_push) ? req.body.dashboard_products_to_push : [];
    const results = { products_synced: 0, products_pushed: 0, errors: [] as string[] };

    // Locked (over plan limit) and archived products must not be synced or pushed
    const unsyncable = await getUnsyncableProductIds(brandId);
    const lockedCount = [...matched.map((m: any) => m.dashboard_product_id), ...toPush]
      .filter((id) => unsyncable.locked.has(Number(id))).length;
    if (lockedCount > 0) {
      results.errors.push(`Skipped ${lockedCount} locked product(s): your plan's merch product limit has been reached. Upgrade your plan or delete other products to unlock them.`);
    }
    const isSyncable = (id: any) => !unsyncable.locked.has(Number(id)) && !unsyncable.archived.has(Number(id));

    for (const pair of matched.filter((m) => isSyncable(m?.dashboard_product_id))) {
      const product = await Product.findOne({ where: { id: Number(pair?.dashboard_product_id) || 0, brand_id: brandId } });
      if (!product || !/^\d+$/.test(String(pair?.lazada_item_id))) continue;
      try {
        await syncLazadaListing(product, String(pair.lazada_item_id));
        results.products_synced++;
      } catch (err) {
        results.errors.push(`${product.name}: ${itemError(`sync product ${product.id}`, err)}`);
      }
    }

    for (const productId of toPush.filter(isSyncable)) {
      const product = await Product.findOne({ where: { id: Number(productId) || 0, brand_id: brandId } });
      if (!product) continue;
      try {
        // Already linked since the preview was loaded: update it rather than list it twice.
        if ((product as any).lazada_id) await syncLazadaListing(product, (product as any).lazada_id);
        else await createLazadaListing(product);
        results.products_pushed++;
      } catch (err) {
        results.errors.push(`${product.name}: ${itemError(`push product ${product.id}`, err)}`);
      }
    }

    return res.json({ success: results.errors.length === 0, results });
  } catch (err) {
    return sendError(res, 'sync', err);
  }
};

// ---------------------------------------------------------------------------
// PUT /api/lazada-sync/products/:id/settings
// ---------------------------------------------------------------------------

export const updateProductLazadaSettings = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const productId = parseInt(req.params.id as string, 10);
    const product: any = await Product.findOne({ where: { id: productId, brand_id: brandId } });
    if (!product) return res.status(404).json({ error: 'Product not found' });

    const {
      sync_to_lazada, lazada_inventory_location_id, lazada_category_id,
      lazada_is_preorder, lazada_days_to_ship, delete_from_channel,
    } = req.body;
    const updates: Record<string, any> = {};

    if (sync_to_lazada !== undefined) updates.sync_to_lazada = !!sync_to_lazada;
    if (lazada_inventory_location_id !== undefined) {
      if (lazada_inventory_location_id !== null) {
        const location = await Location.findOne({ where: { id: Number(lazada_inventory_location_id) || 0, brand_id: brandId } });
        if (!location) return res.status(400).json({ error: 'Location not found' });
      }
      updates.lazada_inventory_location_id = lazada_inventory_location_id;
    }
    if (lazada_category_id !== undefined) {
      if (lazada_category_id !== null && !/^\d{1,32}$/.test(String(lazada_category_id))) {
        return res.status(400).json({ error: 'Invalid Lazada category' });
      }
      updates.lazada_category_id = lazada_category_id === null ? null : String(lazada_category_id);
    }
    if (lazada_is_preorder !== undefined) updates.lazada_is_preorder = !!lazada_is_preorder;
    if (lazada_days_to_ship !== undefined) updates.lazada_days_to_ship = lazada_days_to_ship;

    const isPreorder = updates.lazada_is_preorder ?? product.lazada_is_preorder;
    const daysToShip = updates.lazada_days_to_ship !== undefined ? updates.lazada_days_to_ship : product.lazada_days_to_ship;
    // The allowed range is set per seller by Lazada, so only basic validity is checked here.
    if (isPreorder && !(Number.isInteger(daysToShip) && daysToShip > 0)) {
      return res.status(400).json({ error: 'Enter the number of days to ship for pre-order items.' });
    }

    // Delete first: if Lazada refuses, keep the link so the listing isn't orphaned.
    if (sync_to_lazada === false && delete_from_channel && product.lazada_id) {
      await requireConnection(brandId);
      await removeLazadaListing(brandId, product.lazada_id);
      updates.lazada_id = null;
      updates.lazada_sku_id = null;
      await ProductVariant.update({ lazada_sku_id: null }, { where: { product_id: productId } });
    }

    await product.update(updates);
    pushProductToLinkedLazadaListing(productId); // no-op unless linked and sync is on

    return res.json({ id: productId, ...updates });
  } catch (err) {
    return sendError(res, 'update settings', err);
  }
};

// ---------------------------------------------------------------------------
// GET /api/lazada-sync/products/:id/match
// ---------------------------------------------------------------------------

export const matchProductAgainstLazada = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    await requireConnection(brandId);
    const product = await Product.findOne({
      where: { id: parseInt(req.params.id as string, 10), brand_id: brandId },
      include: [{ model: ProductVariant, as: 'variants', attributes: ['id', 'sku'] }],
    });
    if (!product) return res.status(404).json({ error: 'Product not found' });

    // Listings already linked to other products aren't candidates.
    const linked = await Product.findAll({ where: { brand_id: brandId }, attributes: ['id', 'lazada_id'] });
    const taken = new Set(linked.filter((p) => p.id !== product.id && p.lazada_id).map((p) => p.lazada_id));
    const { items } = await fetchAllLazadaItems(brandId);

    const [match] = matchLazadaProducts(
      [product.toJSON()],
      items.filter((i) => !taken.has(String(i.item_id))),
    ).matched;
    if (!match) return res.json({ match: null });

    const item = toListItem(match.lazada_item);
    return res.json({
      match: { lazada_id: item.item_id, lazada_name: item.name, lazada_sku: item.seller_skus[0] ?? null, match_type: match.match_type },
    });
  } catch (err) {
    return sendError(res, 'match', err);
  }
};

// ---------------------------------------------------------------------------
// POST /api/lazada-sync/products/:id/push
// ---------------------------------------------------------------------------

/**
 * Body: { lazada_item_id } links to that listing; { create_new: true } lists a new item;
 * neither updates the already-linked listing, or creates one if the product isn't linked.
 */
export const pushProductToLazada = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    await requireConnection(brandId);
    const product: any = await Product.findOne({ where: { id: parseInt(req.params.id as string, 10), brand_id: brandId } });
    if (!product) return res.status(404).json({ error: 'Product not found' });

    const { lazada_item_id, create_new } = req.body;
    if (lazada_item_id != null && !/^\d+$/.test(String(lazada_item_id))) {
      return res.status(400).json({ error: 'Invalid Lazada item ID' });
    }

    const targetId = create_new ? null : (lazada_item_id != null ? String(lazada_item_id) : product.lazada_id);
    if (targetId) await syncLazadaListing(product, targetId);
    else await createLazadaListing(product);

    return res.json({ lazada_id: product.lazada_id, sync_to_lazada: product.sync_to_lazada });
  } catch (err) {
    return sendError(res, 'push', err);
  }
};

// ---------------------------------------------------------------------------
// GET /api/lazada-sync/products/:id/categories
// ---------------------------------------------------------------------------

/** Lazada's suggested categories for a product, based on its name. */
export const getLazadaCategorySuggestions = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    await requireConnection(brandId);
    const product = await Product.findOne({ where: { id: parseInt(req.params.id as string, 10), brand_id: brandId } });
    if (!product) return res.status(404).json({ error: 'Product not found' });

    const body = await lazadaRequest(brandId, 'GET', '/product/category/suggestion/get', { product_name: product.name });
    const suggestions: any[] = body.data?.categorySuggestions ?? [];
    return res.json({
      categories: suggestions
        .filter((c) => c?.categoryId != null)
        .map((c) => ({ id: String(c.categoryId), path: c.categoryPath || c.categoryName || String(c.categoryId) })),
    });
  } catch (err) {
    return sendError(res, 'category suggestions', err);
  }
};
