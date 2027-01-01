import { Router } from 'express';
import { exportSecurityLog, getSecurityLog } from '../controllers/securityLogController';
import { authenticateToken, requireSuperAdmin } from '../middleware/auth';

const router = Router();

router.get('/', authenticateToken, requireSuperAdmin, getSecurityLog);
router.get('/export', authenticateToken, requireSuperAdmin, exportSecurityLog);

export default router;
