import Product from '../models/Product';
import ProductInventory from '../models/ProductInventory';
import ProductVariant from '../models/ProductVariant';
import { sequelize } from '../config/database';
import { getEffectiveLimitsForBrand } from '../services/subscriptionService';
import { Op, Transaction } from 'sequelize';

/**
 * Returns the Set of product IDs that are locked (over the plan's merch product limit)
 * for the given brand. Products are ordered by id DESC (newest first); the first N
 * (up to productLimit) are within the limit, and anything beyond that is locked.
 * i.e. newest products are protected; oldest products beyond the limit are locked.
 * Archived products are excluded from the count (archiving is the escape hatch
 * to free up slots).
 */
export const getLockedProductIds = async (brandId: number): Promise<Set<number>> => {
  const limits = await getEffectiveLimitsForBrand(brandId);
  const productLimit = limits?.limit_merch_products ?? null;
  if (productLimit === null) return new Set();

  const products = await Product.findAll({
    where: { brand_id: brandId, status: { [Op.ne]: 'archived' } },
    attributes: ['id'],
    order: [['id', 'DESC']], // newest products first; oldest beyond the limit are locked
    raw: true,
  });

  const lockedIds = new Set<number>();
  (products as any[]).slice(productLimit).forEach((p) => lockedIds.add(p.id));
  return lockedIds;
};

/**
 * Returns true if the given product is locked (over plan limit) for the given brand.
 */
export const isProductLocked = async (productId: number, brandId: number): Promise<boolean> => {
  const lockedIds = await getLockedProductIds(brandId);
  return lockedIds.has(productId);
};

export interface ProductSlots {
  limit: number;
  remaining: number;
}

/**
 * Returns how many more products the brand can add under its plan, or null when unlimited.
 * Only an early check: the count can change before the product is saved. See claimProductSlot.
 */
export const getRemainingProductSlots = async (
  brandId: number,
  transaction?: Transaction,
): Promise<ProductSlots | null> => {
  const limits = await getEffectiveLimitsForBrand(brandId, transaction);
  const limit = limits?.limit_merch_products ?? null;
  if (limit === null) return null;
  const count = await Product.count({
    where: { brand_id: brandId, status: { [Op.ne]: 'archived' } },
    transaction,
  });
  return { limit, remaining: Math.max(0, limit - count) };
};

export class ProductLimitReachedError extends Error {
  constructor(public limit: number) {
    super(`Merch product limit of ${limit} reached`);
    this.name = 'ProductLimitReachedError';
  }
}

const PRODUCT_SLOT_LOCK = 7301; // namespace of the per-brand advisory lock

/**
 * Checks the merch product limit inside the transaction that creates the product, and throws
 * ProductLimitReachedError when it is full. The lock makes the brand's other creations wait until
 * this one commits, so two of them cannot take the same slot. Every code path that creates
 * products (form, channel imports) must call this right before Product.create.
 */
export const claimProductSlot = async (brandId: number, transaction: Transaction): Promise<void> => {
  await sequelize.query('SELECT pg_advisory_xact_lock(:namespace, :brandId)', {
    replacements: { namespace: PRODUCT_SLOT_LOCK, brandId },
    transaction,
  });
  const slots = await getRemainingProductSlots(brandId, transaction);
  if (slots && slots.remaining <= 0) throw new ProductLimitReachedError(slots.limit);
};

/**
 * Returns the reason a product cannot be modified (archived or locked), or null if it is editable.
 */
export const getProductWriteBlock = async (
  product: Pick<Product, 'id' | 'brand_id' | 'status'>,
): Promise<{ status: number; error: string } | null> => {
  if (product.status === 'archived') {
    return { status: 400, error: 'Deleted products cannot be edited.' };
  }
  if (await isProductLocked(product.id, product.brand_id)) {
    return {
      status: 403,
      error: 'This product is locked due to plan limits and cannot be modified. Delete another product or upgrade your plan.',
    };
  }
  return null;
};

/**
 * Splits out the product IDs a bulk channel sync must not touch.
 * Locked products are reported back to the user; archived ones are dropped silently
 * because they no longer appear anywhere in the UI.
 */
export const getUnsyncableProductIds = async (
  brandId: number,
): Promise<{ locked: Set<number>; archived: Set<number> }> => {
  const [locked, archivedRows] = await Promise.all([
    getLockedProductIds(brandId),
    Product.findAll({ where: { brand_id: brandId, status: 'archived' }, attributes: ['id'], raw: true }),
  ]);
  return { locked, archived: new Set((archivedRows as any[]).map((p) => p.id)) };
};

/**
 * Archives a product and unlinks it from external channels. Without unlinking, webhooks and
 * syncs could still match the hidden product, and a re-imported listing would share its IDs.
 * Its stock is removed too: it could not be moved out later, which would block deleting the location.
 */
export const archiveProduct = async (product: Product): Promise<void> => {
  await sequelize.transaction(async (transaction) => {
    await product.update({
      status: 'archived',
      sync_to_woocommerce: false,
      woocommerce_id: null,
      sync_to_loyverse: false,
      loyverse_id: null,
      sync_to_lazada: false,
      lazada_id: null,
      lazada_sku_id: null,
    } as any, { transaction });
    await ProductVariant.update(
      { woocommerce_id: null, loyverse_id: null, lazada_sku_id: null } as any,
      { where: { product_id: product.id }, transaction },
    );
    await ProductInventory.destroy({ where: { product_id: product.id }, transaction });
  });
};

/**
 * Removes locked products from a sync preview and adds a warning. Runs after matching so that a
 * locked product's external listing is not mistaken for an unlinked one that can be imported.
 */
export const excludeLockedFromPreview = async <
  T extends { matched: Array<{ dashboard_product: any }>; only_on_dashboard: any[] },
>(brandId: number, preview: T, warnings: string[]): Promise<T> => {
  const locked = await getLockedProductIds(brandId);
  if (locked.size === 0) return preview;

  const matched = preview.matched.filter((m) => !locked.has(m.dashboard_product.id));
  const only_on_dashboard = preview.only_on_dashboard.filter((p) => !locked.has(p.id));
  const hidden =
    preview.matched.length - matched.length + preview.only_on_dashboard.length - only_on_dashboard.length;
  if (hidden > 0) {
    warnings.push(`${hidden} locked product(s) are not shown: your plan's merch product limit has been reached, so they cannot be synced.`);
  }
  return { ...preview, matched, only_on_dashboard };
};
