import { Router } from 'express';
import { getChatLog, requireAiChatAccess, resetChat, sendChatMessage } from '../controllers/aiChatController';
import { authenticateToken, requireSuperAdmin } from '../middleware/auth';

const router = Router();

// Not limited to the brand that has the chat
router.get('/log', authenticateToken, requireSuperAdmin, getChatLog);

router.use(authenticateToken, requireAiChatAccess);

// ai-chat-service limits how many messages each user can send
router.post('/', sendChatMessage);
router.post('/reset', resetChat);

export default router;
