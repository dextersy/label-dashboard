import { requireArtistAccess, requireArtistPermission } from '../middleware/artistAccess';
import { Router } from 'express';
import {
  getArtists,
  getArtist,
  createArtist,
  updateArtist,
  deleteArtist,
  setSelectedArtist,
  updatePayoutSettings,
  getPayoutSettings,
  getPaymentMethods,
  addPaymentMethod,
  deletePaymentMethod,
  setDefaultPaymentMethod,
  getArtistBalance,
  getArtistPhotos,
  uploadArtistPhotos,
  updatePhotoCaption,
  togglePhotoExcludeFromEPK,
  setAsProfilePhoto,
  deleteArtistPhoto,
  reorderArtistPhotos,
  getArtistReleases,
  updateRoyalties,
  getArtistTeam,
  inviteTeamMember,
  resendTeamInvite,
  removeTeamMember,
  getArtistDocuments,
  uploadArtistDocument,
  deleteArtistDocument,
  updateEPKSettings,
  upload,
  documentUpload
} from '../controllers/artistController';
import { authenticateToken, requireAdmin } from '../middleware/auth';
import { answerUploadSpaceCheck } from '../middleware/uploadSpace';

const router = Router();

// All routes require authentication
router.use(authenticateToken);
router.param('id', requireArtistAccess);

// Artist CRUD operations
router.get('/', getArtists);
router.get('/:id', getArtist);
router.post('/', requireAdmin, upload.single('profile_photo'), createArtist);
router.put('/:id', answerUploadSpaceCheck, upload.single('profile_photo'), updateArtist);
router.delete('/:id', requireAdmin, deleteArtist);

// Artist management operations
router.post('/set-selected', setSelectedArtist);
router.get('/:id/payout-settings', requireArtistPermission('can_view_payments'), getPayoutSettings);
router.put('/:id/payout-settings', requireArtistPermission('can_view_payments'), updatePayoutSettings);
router.get('/:id/balance', requireArtistPermission('can_view_payments', 'can_view_royalties'), getArtistBalance);

// Payment methods
router.get('/:id/payment-methods', requireArtistPermission('can_view_payments'), getPaymentMethods);
router.post('/:id/payment-methods', requireArtistPermission('can_view_payments'), addPaymentMethod);
router.delete('/:id/payment-methods/:paymentMethodId', requireArtistPermission('can_view_payments'), deletePaymentMethod);
router.put('/:id/payment-methods/:paymentMethodId/set-default', requireArtistPermission('can_view_payments'), setDefaultPaymentMethod);

// Photo gallery operations
router.get('/:id/photos', getArtistPhotos);
router.post('/:id/photos', answerUploadSpaceCheck, upload.array('photos', 50), uploadArtistPhotos);
router.put('/:id/photos/reorder', reorderArtistPhotos);
router.put('/:id/photos/:photoId/caption', updatePhotoCaption);
router.patch('/:id/photos/:photoId/exclude-from-epk', togglePhotoExcludeFromEPK);
router.put('/:id/photos/:photoId/set-profile', setAsProfilePhoto);
router.delete('/:id/photos/:photoId', deleteArtistPhoto);

// Release operations
router.get('/:id/releases', getArtistReleases);
router.put('/:id/royalties', requireAdmin, updateRoyalties);

// Team management operations
router.get('/:id/team', getArtistTeam);
router.post('/:id/team/invite', inviteTeamMember);
router.post('/:id/team/:memberId/resend', resendTeamInvite);
router.delete('/:id/team/:memberId', removeTeamMember);

// Document operations
router.get('/:id/documents', getArtistDocuments);
router.post('/:id/documents', answerUploadSpaceCheck, documentUpload.single('document'), uploadArtistDocument);
router.delete('/:id/documents/:documentId', deleteArtistDocument);

// EPK operations
router.put('/:id/epk-settings', updateEPKSettings);

export default router;