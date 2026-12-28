import { Router } from 'express';
import {
  getWoocommerceSyncPreview,
  executeWoocommerceSync,
  updateProductWoocommerceSettings,
  matchProductAgainstWoocommerce,
  pushProductToWoocommerce,
  getWoocommerceShippingClasses,
} from '../controllers/woocommerceSyncController';
import {
  registerWooCommerceWebhook,
  unregisterWooCommerceWebhook,
  getWooCommerceWebhookStatus,
} from '../controllers/woocommerceWebhookController';
import { authenticateToken, requireAdmin } from '../middleware/auth';
import { requireEditableProduct, requireEditableProductOrSyncDisable } from '../middleware/productLock';

const router = Router();

router.use(authenticateToken);

// Brand-level sync (admin only)
router.get('/preview', requireAdmin, getWoocommerceSyncPreview as any);
router.post('/sync', requireAdmin, executeWoocommerceSync as any);

// Per-product WooCommerce settings (admin only); :id = product id
router.put('/products/:id/settings', requireAdmin, requireEditableProductOrSyncDisable, updateProductWoocommerceSettings as any);
router.get('/products/:id/match', requireAdmin, matchProductAgainstWoocommerce as any);
router.post('/products/:id/push', requireAdmin, requireEditableProduct, pushProductToWoocommerce as any);

// Shipping classes
router.get('/shipping-classes', requireAdmin, getWoocommerceShippingClasses as any);

// Webhook registration (admin only)
router.get('/webhooks/status', requireAdmin, getWooCommerceWebhookStatus as any);
router.post('/webhooks/register', requireAdmin, registerWooCommerceWebhook as any);
router.delete('/webhooks', requireAdmin, unregisterWooCommerceWebhook as any);

export default router;
