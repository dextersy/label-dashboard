import Product from '../models/Product';
import { getEffectiveLimitsForBrand } from '../services/subscriptionService';
import { Op } from 'sequelize';

/**
 * Returns the Set of product IDs that are locked (over the plan's merch product limit)
 * for the given brand. Products are ordered newest-first (id DESC) to match the table
 * sort order; the newest products are within the limit and the oldest beyond it are
 * locked. Archived products are excluded from the count (archiving is the escape hatch
 * to free up slots).
 */
export const getLockedProductIds = async (brandId: number): Promise<Set<number>> => {
  const limits = await getEffectiveLimitsForBrand(brandId);
  const productLimit = limits?.limit_merch_products ?? null;
  if (productLimit === null) return new Set();

  const products = await Product.findAll({
    where: { brand_id: brandId, status: { [Op.ne]: 'archived' } },
    attributes: ['id'],
    order: [['id', 'DESC']], // newest first = within limit; oldest beyond = locked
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
