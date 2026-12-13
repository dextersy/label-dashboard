import { Router } from 'express';
import {
  getShopeePreview,
  executeShopeeSync,
  updateProductShopeeSettings,
  matchProductAgainstShopee,
  pushProductToShopee,
} from '../controllers/shopeeSyncController';
import { authenticateToken, requireAdmin } from '../middleware/auth';

const router = Router();
router.use(authenticateToken);
router.get('/preview', requireAdmin, getShopeePreview as any);
router.post('/sync', requireAdmin, executeShopeeSync as any);
router.put('/products/:id/settings', requireAdmin, updateProductShopeeSettings as any);
router.get('/products/:id/match', requireAdmin, matchProductAgainstShopee as any);
router.post('/products/:id/push', requireAdmin, pushProductToShopee as any);

export default router;
