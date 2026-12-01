import { Router } from 'express';
import { handleWooCommerceOrderWebhook } from '../controllers/woocommerceWebhookController';

const router = Router();

// Public endpoint — WooCommerce POSTs here when orders are updated.
// Raw body is preserved by app.ts for HMAC signature verification.
router.post('/:brandId', handleWooCommerceOrderWebhook as any);

export default router;
