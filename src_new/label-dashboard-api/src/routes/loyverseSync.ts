import { Router } from 'express';
import {
  getLoyverseSyncPreview,
  executeLoyverseSync,
  updateProductLoyverseSettings,
  matchProductAgainstLoyverse,
  pushProductToLoyverse,
} from '../controllers/loyverseSyncController';
import {
  registerLoyverseWebhook,
  unregisterLoyverseWebhook,
  getLoyverseWebhookStatus,
} from '../controllers/loyverseWebhookController';
import { authenticateToken, requireAdmin } from '../middleware/auth';

const router = Router();

router.use(authenticateToken);

// Brand-level sync (admin only)
router.get('/preview', requireAdmin, getLoyverseSyncPreview as any);
router.post('/sync', requireAdmin, executeLoyverseSync as any);

// Per-product Loyverse settings (admin only); :id = product id
router.put('/products/:id/settings', requireAdmin, updateProductLoyverseSettings as any);
router.get('/products/:id/match', requireAdmin, matchProductAgainstLoyverse as any);
router.post('/products/:id/push', requireAdmin, pushProductToLoyverse as any);

// Webhook registration (admin only)
router.get('/webhooks/status', requireAdmin, getLoyverseWebhookStatus as any);
router.post('/webhooks/register', requireAdmin, registerLoyverseWebhook as any);
router.delete('/webhooks', requireAdmin, unregisterLoyverseWebhook as any);

export default router;
