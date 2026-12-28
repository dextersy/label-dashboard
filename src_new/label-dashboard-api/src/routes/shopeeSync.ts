import { Router } from 'express';
import {
  getShopeePreview,
  executeShopeeSync,
  updateProductShopeeSettings,
  matchProductAgainstShopee,
  pushProductToShopee,
} from '../controllers/shopeeSyncController';
import {
  registerShopeeWebhook,
  unregisterShopeeWebhook,
  getShopeeWebhookStatus,
} from '../controllers/shopeeWebhookController';
import { authenticateToken, requireAdmin } from '../middleware/auth';
import { requireEditableProduct, requireEditableProductOrSyncDisable } from '../middleware/productLock';

const router = Router();
router.use(authenticateToken);
router.get('/preview', requireAdmin, getShopeePreview as any);
router.post('/sync', requireAdmin, executeShopeeSync as any);
router.put('/products/:id/settings', requireAdmin, requireEditableProductOrSyncDisable, updateProductShopeeSettings as any);
router.get('/products/:id/match', requireAdmin, matchProductAgainstShopee as any);
router.post('/products/:id/push', requireAdmin, requireEditableProduct, pushProductToShopee as any);

// Webhook management
router.get('/webhooks/status', requireAdmin, getShopeeWebhookStatus as any);
router.post('/webhooks/register', requireAdmin, registerShopeeWebhook as any);
router.delete('/webhooks', requireAdmin, unregisterShopeeWebhook as any);

export default router;
