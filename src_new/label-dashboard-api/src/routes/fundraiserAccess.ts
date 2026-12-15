import { Router } from 'express';
import {
  listCollaborators,
  inviteCollaborator,
  revokeCollaborator,
  resendCollaboratorInvite,
  updateCollaboratorRole,
  acceptInvite,
  setupInviteProfile,
  getInviteInfo,
  leaveFundraiser,
} from '../controllers/fundraiserAccessController';
import { authenticateToken, requireAdmin } from '../middleware/auth';
import { inviteRateLimit } from '../middleware/rateLimiting';

const router = Router();

// Public: resolve invite info and accept invite (no auth required)
router.get('/invite-info', inviteRateLimit, getInviteInfo);
router.post('/accept', inviteRateLimit, acceptInvite);
router.post('/setup-profile', inviteRateLimit, setupInviteProfile);

// Self-leave: any authenticated collaborator can remove their own access
router.delete('/:id/leave', authenticateToken, leaveFundraiser);

// Authenticated: collaborator management (admin only)
router.get('/:id/collaborators', authenticateToken, requireAdmin, listCollaborators);
router.post('/:id/collaborators', authenticateToken, requireAdmin, inviteCollaborator);
router.patch('/:id/collaborators', authenticateToken, requireAdmin, updateCollaboratorRole);
router.delete('/:id/collaborators', authenticateToken, requireAdmin, revokeCollaborator);
router.post('/:id/collaborators/resend', authenticateToken, requireAdmin, resendCollaboratorInvite);

export default router;
