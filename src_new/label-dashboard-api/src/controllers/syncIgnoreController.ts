import { Request, Response } from 'express';
import { Op } from 'sequelize';
import { Product, ProductCategory, SyncIgnoreExternal } from '../models/index';

interface AuthRequest extends Request {
  user: { id: number; brand_id: number; is_admin: boolean };
}

type Integration = 'woocommerce' | 'loyverse';
type ItemType = 'product' | 'category';

// ---------------------------------------------------------------------------
// POST /api/woocommerce-sync/ignore  (or loyverse-sync/ignore)
// Body: { item_type: 'product'|'category', source: 'dashboard'|'external', item_id: string|number }
// ---------------------------------------------------------------------------

function makeIgnoreHandler(integration: Integration) {
  return async (req: AuthRequest, res: Response) => {
    const brandId = req.user.brand_id;
    const { item_type, source, item_id } = req.body as {
      item_type: ItemType;
      source: 'dashboard' | 'external';
      item_id: string | number;
    };

    if (!item_type || !['product', 'category'].includes(item_type)) {
      return res.status(400).json({ error: 'item_type must be "product" or "category".' });
    }
    if (!source || !['dashboard', 'external'].includes(source)) {
      return res.status(400).json({ error: 'source must be "dashboard" or "external".' });
    }
    if (item_id == null || item_id === '') {
      return res.status(400).json({ error: 'item_id is required.' });
    }

    try {
      if (source === 'dashboard') {
        const numericId = parseInt(String(item_id), 10);
        if (isNaN(numericId)) return res.status(400).json({ error: 'item_id must be a number for dashboard items.' });

        if (item_type === 'product') {
          const product = await Product.findOne({ where: { id: numericId, brand_id: brandId } });
          if (!product) return res.status(404).json({ error: 'Product not found.' });
          const field = integration === 'woocommerce' ? 'ignore_woocommerce_sync' : 'ignore_loyverse_sync';
          await product.update({ [field]: true });
        } else {
          const category = await ProductCategory.findOne({ where: { id: numericId, brand_id: brandId } });
          if (!category) return res.status(404).json({ error: 'Category not found.' });
          const field = integration === 'woocommerce' ? 'ignore_woocommerce_sync' : 'ignore_loyverse_sync';
          await category.update({ [field]: true });
        }
      } else {
        // external item — store in sync_ignore_external
        await SyncIgnoreExternal.findOrCreate({
          where: {
            brand_id: brandId,
            integration,
            item_type,
            external_id: String(item_id),
          },
        });
      }

      return res.json({ success: true });
    } catch (err) {
      console.error(`${integration} ignore error:`, err);
      return res.status(500).json({ error: 'Failed to add item to ignore list.' });
    }
  };
}

// ---------------------------------------------------------------------------
// DELETE /api/woocommerce-sync/ignore  (or loyverse-sync/ignore)
// Body: { item_type: 'product'|'category', source: 'dashboard'|'external', item_id: string|number }
// ---------------------------------------------------------------------------

function makeUnignoreHandler(integration: Integration) {
  return async (req: AuthRequest, res: Response) => {
    const brandId = req.user.brand_id;
    const { item_type, source, item_id } = req.body as {
      item_type: ItemType;
      source: 'dashboard' | 'external';
      item_id: string | number;
    };

    if (!item_type || !['product', 'category'].includes(item_type)) {
      return res.status(400).json({ error: 'item_type must be "product" or "category".' });
    }
    if (!source || !['dashboard', 'external'].includes(source)) {
      return res.status(400).json({ error: 'source must be "dashboard" or "external".' });
    }
    if (item_id == null || item_id === '') {
      return res.status(400).json({ error: 'item_id is required.' });
    }

    try {
      if (source === 'dashboard') {
        const numericId = parseInt(String(item_id), 10);
        if (isNaN(numericId)) return res.status(400).json({ error: 'item_id must be a number for dashboard items.' });

        if (item_type === 'product') {
          const product = await Product.findOne({ where: { id: numericId, brand_id: brandId } });
          if (!product) return res.status(404).json({ error: 'Product not found.' });
          const field = integration === 'woocommerce' ? 'ignore_woocommerce_sync' : 'ignore_loyverse_sync';
          await product.update({ [field]: false });
        } else {
          const category = await ProductCategory.findOne({ where: { id: numericId, brand_id: brandId } });
          if (!category) return res.status(404).json({ error: 'Category not found.' });
          const field = integration === 'woocommerce' ? 'ignore_woocommerce_sync' : 'ignore_loyverse_sync';
          await category.update({ [field]: false });
        }
      } else {
        await SyncIgnoreExternal.destroy({
          where: {
            brand_id: brandId,
            integration,
            item_type,
            external_id: String(item_id),
          },
        });
      }

      return res.json({ success: true });
    } catch (err) {
      console.error(`${integration} unignore error:`, err);
      return res.status(500).json({ error: 'Failed to remove item from ignore list.' });
    }
  };
}

export const ignoreWoocommerceItem = makeIgnoreHandler('woocommerce');
export const unignoreWoocommerceItem = makeUnignoreHandler('woocommerce');
export const ignoreLoyverseItem = makeIgnoreHandler('loyverse');
export const unignoreLoyverseItem = makeUnignoreHandler('loyverse');
