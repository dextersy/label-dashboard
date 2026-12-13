import { Router } from 'express';
import { handleShopeeWebhook } from '../controllers/shopeeWebhookController';

const router = Router();

router.post('/:brandId', handleShopeeWebhook as any);

export default router;
