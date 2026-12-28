import { Request, Response, NextFunction } from 'express';
import { Product, ProductAttribute } from '../models';
import { getProductWriteBlock } from '../utils/productUtils';

interface AuthRequest extends Request {
  user?: any;
}

async function guard(productId: number, req: AuthRequest, res: Response, next: NextFunction) {
  const product = Number.isInteger(productId)
    ? await Product.findOne({
        where: { id: productId, brand_id: req.user.brand_id },
        attributes: ['id', 'brand_id', 'status'],
      })
    : null;
  // Missing products fall through so the controller returns its own 404/400
  if (!product) return next();

  const block = await getProductWriteBlock(product);
  if (block) return res.status(block.status).json({ error: block.error });
  next();
}

function handleError(error: unknown, res: Response) {
  console.error('Product lock check error:', error);
  res.status(500).json({ error: 'Internal server error' });
}

/** Blocks writes to locked (over plan limit) or archived products. Expects :id = product id. */
export const requireEditableProduct = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    await guard(parseInt(req.params.id as string, 10), req, res, next);
  } catch (error) {
    handleError(error, res);
  }
};

const SYNC_DISABLE_KEYS = ['sync_to_woocommerce', 'sync_to_loyverse', 'delete_from_channel'];

/**
 * Same as requireEditableProduct, but still lets a request through when all it does is turn
 * channel sync off — deleting a locked product removes it from its channels this way.
 */
export const requireEditableProductOrSyncDisable = async (req: AuthRequest, res: Response, next: NextFunction) => {
  const body = req.body ?? {};
  const disablesSync = body.sync_to_woocommerce === false || body.sync_to_loyverse === false;
  const enablesSync = body.sync_to_woocommerce === true || body.sync_to_loyverse === true;
  const onlySyncKeys = Object.keys(body).every((k) => SYNC_DISABLE_KEYS.includes(k));
  if (disablesSync && !enablesSync && onlySyncKeys) return next();
  return requireEditableProduct(req, res, next);
};

/**
 * Attribute routes: resolves the product from body.product_id (create) or from the
 * attribute in :attrId / :id.
 */
export const requireEditableAttributeProduct = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const attributeId = parseInt((req.params.attrId ?? req.params.id) as string, 10);
    if (Number.isInteger(attributeId)) {
      const attribute = await ProductAttribute.findByPk(attributeId, { attributes: ['id', 'product_id'] });
      return await guard(attribute ? (attribute as any).product_id : NaN, req, res, next);
    }
    await guard(parseInt(req.body?.product_id, 10), req, res, next);
  } catch (error) {
    handleError(error, res);
  }
};
