import { Router } from 'express';
import {
  getFundraisers,
  getFundraiser,
  createFundraiser,
  updateFundraiser,
  publishFundraiser,
  unpublishFundraiser,
  closeFundraiser,
  reopenFundraiser,
  getDonations,
  getDonationSummary,
  upload
} from '../controllers/fundraiserController';
import { authenticateToken, requireAdmin } from '../middleware/auth';
import { requireFundraiserRole } from '../utils/fundraiserAccess';

const router = Router();

// All routes require authentication
router.use(authenticateToken);

// Every /:id route must go through requireFundraiserRole
const viewer = requireFundraiserRole('viewer');
const manager = requireFundraiserRole('manager');
const owner = requireFundraiserRole('owner');

// Fundraiser CRUD operations
// Not requireAdmin: collaborators can be non-admins. The handler only returns what the caller may see.
router.get('/', getFundraisers);
router.post('/', requireAdmin, upload.single('poster'), createFundraiser);

// Donation operations (specific routes before /:id). The handlers resolve the caller's role themselves.
router.get('/donations', getDonations);
router.get('/donations/summary', getDonationSummary);

// Fundraiser CRUD operations with :id (these must come after specific routes)
router.get('/:id', viewer, getFundraiser);
router.put('/:id', manager, upload.single('poster'), updateFundraiser);

// Fundraiser status operations
router.post('/:id/publish', owner, publishFundraiser);
router.post('/:id/unpublish', owner, unpublishFundraiser);
router.post('/:id/close', owner, closeFundraiser);
router.post('/:id/reopen', owner, reopenFundraiser);

export default router;
