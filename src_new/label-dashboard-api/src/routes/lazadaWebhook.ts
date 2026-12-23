import { Router } from 'express';
import { handleLazadaWebhook } from '../controllers/lazadaWebhookController';

const router = Router();

router.post('/:brandId', handleLazadaWebhook as any);

export default router;
