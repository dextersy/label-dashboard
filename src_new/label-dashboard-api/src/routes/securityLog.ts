import { Router } from 'express';
import { getSecurityLog } from '../controllers/securityLogController';
import { authenticateToken, requireSuperAdmin } from '../middleware/auth';

const router = Router();

router.get('/', authenticateToken, requireSuperAdmin, getSecurityLog);

export default router;
