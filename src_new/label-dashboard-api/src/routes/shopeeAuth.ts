import { Router } from 'express';
import { initiateShopeeAuth, handleShopeeCallback, disconnectShopee } from '../controllers/shopeeAuthController';
import { authenticateToken, requireAdmin } from '../middleware/auth';

const router = Router();

// Initiate and disconnect require admin auth
router.get('/initiate', authenticateToken, requireAdmin, initiateShopeeAuth as any);
router.post('/disconnect', authenticateToken, requireAdmin, disconnectShopee as any);

// Callback is called by Shopee's servers — no auth token, but validates shop ownership
router.get('/callback', handleShopeeCallback as any);

export default router;
