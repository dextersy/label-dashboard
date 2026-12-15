import { Router } from 'express';
import {
  listBrandCollaborators,
  inviteBrandCollaborator,
  revokeBrandCollaborator,
  resendBrandCollabInvite,
  updateBrandCollabRole,
  getBrandCollabInviteInfo,
  acceptBrandCollabInvite,
  searchBrands,
} from '../controllers/pressCampaignBrandCollabController';
import { authenticateToken, requireAdmin } from '../middleware/auth';

const router = Router();

// Public routes (no auth)
router.get('/invite-info', getBrandCollabInviteInfo);

// Authenticated routes
router.use(authenticateToken);

// Accept invite — any admin of the invited brand
router.post('/accept', acceptBrandCollabInvite);

// Owner-only: manage brand collaborators for a campaign
router.get('/:id/brand-collaborators', requireAdmin, listBrandCollaborators);
router.post('/:id/brand-collaborators', requireAdmin, inviteBrandCollaborator);
router.patch('/:id/brand-collaborators', requireAdmin, updateBrandCollabRole);
router.delete('/:id/brand-collaborators', requireAdmin, revokeBrandCollaborator);
router.post('/:id/brand-collaborators/resend', requireAdmin, resendBrandCollabInvite);

// Search brands for invite dropdown (admin only)
router.get('/:id/search-brands', requireAdmin, searchBrands);

export default router;
