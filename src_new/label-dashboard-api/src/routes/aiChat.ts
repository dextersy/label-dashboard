import { Router } from 'express';
import { requireAiChatAccess, resetChat, sendChatMessage } from '../controllers/aiChatController';
import { authenticateToken } from '../middleware/auth';

const router = Router();

router.use(authenticateToken, requireAiChatAccess);

// ai-chat-service limits how many messages each user can send
router.post('/', sendChatMessage);
router.post('/reset', resetChat);

export default router;
