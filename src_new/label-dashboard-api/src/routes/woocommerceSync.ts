import { Router } from 'express';
import {
  getWoocommerceSyncPreview,
  executeWoocommerceSync,
  updateProductWoocommerceSettings,
} from '../controllers/woocommerceSyncController';
import { authenticateToken, requireAdmin } from '../middleware/auth';

const router = Router();

router.use(authenticateToken);

// Brand-level sync (admin only)
router.get('/preview', requireAdmin, getWoocommerceSyncPreview as any);
router.post('/sync', requireAdmin, executeWoocommerceSync as any);

// Per-product WooCommerce settings (admin only); :id = product id
router.put('/products/:id/settings', requireAdmin, updateProductWoocommerceSettings as any);

export default router;
