import { Router } from 'express';
import { handleLoyverseWebhook } from '../controllers/loyverseWebhookController';

const router = Router();

// Public endpoint — Loyverse POSTs here when items or inventory levels change.
// Raw body is preserved by app.ts for HMAC signature verification.
router.post('/:brandId', handleLoyverseWebhook as any);

export default router;
