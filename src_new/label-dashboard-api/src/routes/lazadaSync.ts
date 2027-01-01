import { Router } from 'express';
import {
  getLazadaPreview,
  executeLazadaSync,
  updateProductLazadaSettings,
  matchProductAgainstLazada,
  pushProductToLazada,
  getLazadaCategorySuggestions,
} from '../controllers/lazadaSyncController';
import { getLazadaWebhookStatus } from '../controllers/lazadaWebhookController';
import { authenticateToken, requireAdmin } from '../middleware/auth';
import { requireEditableProduct, requireEditableProductOrSyncDisable } from '../middleware/productLock';

const router = Router();
router.use(authenticateToken, requireAdmin);

router.get('/preview', getLazadaPreview as any);
router.post('/sync', executeLazadaSync as any);
router.put('/products/:id/settings', requireEditableProductOrSyncDisable, updateProductLazadaSettings as any);
router.get('/products/:id/match', matchProductAgainstLazada as any);
router.post('/products/:id/push', requireEditableProduct, pushProductToLazada as any);
router.get('/products/:id/categories', getLazadaCategorySuggestions as any);
router.get('/webhooks/status', getLazadaWebhookStatus as any);

export default router;
