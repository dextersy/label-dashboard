import { Router } from 'express';
import { initiateLazadaAuth, handleLazadaCallback, disconnectLazada } from '../controllers/lazadaAuthController';
import { authenticateToken, requireAdmin } from '../middleware/auth';

const router = Router();

router.get('/initiate', authenticateToken, requireAdmin, initiateLazadaAuth as any);
router.post('/disconnect', authenticateToken, requireAdmin, disconnectLazada as any);

// Browser redirect from Lazada — no session; the brand is authenticated by the signed state param
router.get('/callback', handleLazadaCallback as any);

export default router;
