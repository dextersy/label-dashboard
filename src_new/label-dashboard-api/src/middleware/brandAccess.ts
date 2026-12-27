import { Request, Response, NextFunction } from 'express';
import { Brand } from '../models';
import { requireOwnBrand } from './auth';

interface AuthRequest extends Request {
  user?: any;
}

/**
 * Like requireOwnBrand, but also allows a direct sublabel of the caller's brand. Only for routes
 * the parent label manages from its Sublabels page; everything else should use requireOwnBrand.
 */
export const requireOwnOrChildBrand = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const brandId = parseInt(req.params.brandId as string, 10);
    if (Number.isInteger(brandId) && req.user?.brand_id) {
      const child = await Brand.findOne({
        where: { id: brandId, parent_brand: req.user.brand_id }, attributes: ['id'],
      });
      if (child) return next();
    }
    return requireOwnBrand(req, res, next);
  } catch (error) {
    console.error('Brand access check error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};
