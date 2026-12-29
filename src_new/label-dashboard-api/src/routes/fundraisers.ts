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

const router = Router();

// Admins only: donations include the donors' contact details
router.use(authenticateToken, requireAdmin);

// Fundraiser CRUD operations
router.get('/', getFundraisers);
router.post('/', upload.single('poster'), createFundraiser);

// Donation operations (specific routes before /:id)
router.get('/donations', getDonations);
router.get('/donations/summary', getDonationSummary);

// Fundraiser CRUD operations with :id (these must come after specific routes)
router.get('/:id', getFundraiser);
router.put('/:id', upload.single('poster'), updateFundraiser);

// Fundraiser status operations
router.post('/:id/publish', publishFundraiser);
router.post('/:id/unpublish', unpublishFundraiser);
router.post('/:id/close', closeFundraiser);
router.post('/:id/reopen', reopenFundraiser);

export default router;
