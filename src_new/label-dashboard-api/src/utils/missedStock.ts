import { Op } from 'sequelize';
import BrandPlan from '../models/BrandPlan';
import Location from '../models/Location';
import Plan from '../models/Plan';
import Product from '../models/Product';
import ProductInventory from '../models/ProductInventory';
import { pushInventoryToChannels } from './inventorySync';
import { getLockedProductIds } from './productUtils';

/**
 * Orders still change a locked product's stock, but the push to its other sales channel is skipped
 * and `stock_push_pending` is set instead. This sends the current stock for every such product that
 * is no longer locked, so the other channel stops selling units that are gone.
 * A product whose push fails keeps its flag, and startMissedStockRetry tries it again.
 */
export const pushMissedStock = async (brandId: number): Promise<void> => {
  try {
    const pending = await Product.findAll({
      where: { brand_id: brandId, stock_push_pending: true, status: { [Op.ne]: 'archived' } },
    });
    if (pending.length === 0) return;

    const locked = await getLockedProductIds(brandId);
    const defaultLocation = await Location.findOne({ where: { brand_id: brandId, is_default: true } });

    for (const product of pending) {
      if (locked.has(product.id)) continue;
      // Claim the row so that concurrent triggers do not push it twice
      const [claimed] = await Product.update(
        { stock_push_pending: false },
        { where: { id: product.id, stock_push_pending: true } },
      );
      if (claimed === 0) continue;

      const defaultLocationId = (defaultLocation as any)?.id ?? null;
      const locationIds = new Set(
        [
          product.woocommerce_inventory_location_id ?? defaultLocationId,
          product.loyverse_inventory_location_id ?? defaultLocationId,
          (product as any).shopee_inventory_location_id ?? defaultLocationId,
        ].filter((id): id is number => id != null),
      );
      const rows = await ProductInventory.findAll({
        where: {
          product_id: product.id,
          location_id: { [Op.in]: [...locationIds] },
          variant_id: product.has_variants ? { [Op.ne]: null } : null,
        } as any,
      });
      // pushInventoryToChannels skips the channels that use another location
      let delivered = true;
      for (const row of rows as any[]) {
        const ok = await pushInventoryToChannels(product.id, row.location_id, row.variant_id ?? null, row.quantity);
        delivered = delivered && ok;
      }
      if (!delivered) {
        console.warn(`[missedStock] push failed for product ${product.id}, will retry`);
        await Product.update({ stock_push_pending: true }, { where: { id: product.id } });
      }
    }
  } catch (err) {
    console.error('[missedStock] pushMissedStock error:', err);
  }
};

const pushAllMissedStock = async (): Promise<void> => {
  const rows = await Product.findAll({
    where: { stock_push_pending: true }, attributes: ['brand_id'], group: ['brand_id'], raw: true,
  });
  for (const row of rows as any[]) await pushMissedStock(row.brand_id);
};

const RETRY_INTERVAL_MS = 60 * 60 * 1000; // 1 hour

/** Retries failed pushes at startup and then hourly. Products that are still locked are skipped. */
export const startMissedStockRetry = (): void => {
  const run = () => {
    pushAllMissedStock().catch((err) => console.error('[missedStock] retry error:', err));
  };
  run();
  setInterval(run, RETRY_INTERVAL_MS);
};

/**
 * Runs pushMissedStock whenever a brand's plan or a plan's limits change. Bulk updates
 * (`BrandPlan.update(...)`) do not fire these hooks and must call pushMissedStock themselves.
 */
export const registerMissedStockHooks = (): void => {
  const afterCommit = (options: any, fn: () => Promise<void>) => {
    const run = () => { fn().catch((err) => console.error('[missedStock] hook error:', err)); };
    if (options?.transaction) options.transaction.afterCommit(run);
    else run();
  };

  BrandPlan.addHook('afterUpdate', 'pushMissedStock', (brandPlan: any, options: any) => {
    afterCommit(options, () => pushMissedStock(brandPlan.brand_id));
  });

  Plan.addHook('afterUpdate', 'pushMissedStock', (_plan: any, options: any) => {
    afterCommit(options, pushAllMissedStock);
  });
};
