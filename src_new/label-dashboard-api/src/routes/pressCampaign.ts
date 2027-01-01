import { requireFreeTempSpace } from '../middleware/masterUploads';
import { Router } from 'express';
import {
  proxyDownload,
  getPressCampaigns,
  getPressCampaign,
  createPressCampaign,
  updatePressCampaign,
  deletePressCampaign,
  uploadCoverArt,
  uploadMp3,
  uploadArtistPhoto,
  deleteArtistPhoto,
  updateArtistPhotoLabel,
  reorderArtistPhotos,
  addCampaignLink,
  updateCampaignLink,
  deleteCampaignLink,
  downloadWordDoc,
  getPublicCampaign,
  downloadArtistPhotosZip,
  searchReleases,
  searchArtists,
  searchEvents,
  generateWriteup,
  publishToWordPress,
  coverArtUpload,
  mp3Upload,
  photoUpload,
} from '../controllers/pressCampaignController';
import { authenticateToken, requireAdmin } from '../middleware/auth';
import { requirePressCampaignRole } from '../utils/pressCampaignAccess';
import { uploadRateLimit, aiRateLimit } from '../middleware/rateLimiting';

const router = Router();

// Public endpoints (no auth)
router.get('/public/:slug', getPublicCampaign);
router.get('/public/:slug/artist-photos.zip', downloadArtistPhotosZip);
router.get('/public/:slug/download', proxyDownload);

// All other routes require authentication
router.use(authenticateToken);

// Search helpers (scoped to the caller's own brand)
router.get('/search/releases', requireAdmin, searchReleases);
router.get('/search/artists', requireAdmin, searchArtists);
router.get('/search/events', requireAdmin, searchEvents);

// Every /:id route must go through requirePressCampaignRole
const viewer = requirePressCampaignRole('viewer');
const manager = requirePressCampaignRole('manager');
const owner = requirePressCampaignRole('owner');

// Campaign CRUD
router.get('/', getPressCampaigns);
router.get('/:id', viewer, getPressCampaign);
router.post('/', requireAdmin, createPressCampaign);
router.put('/:id', manager, updatePressCampaign);
router.delete('/:id', owner, deletePressCampaign);

// File uploads
router.post('/:id/cover-art', uploadRateLimit, owner, coverArtUpload.single('cover_art'), uploadCoverArt);
router.post('/:id/mp3', uploadRateLimit, owner, requireFreeTempSpace, mp3Upload.single('mp3'), uploadMp3);
router.post('/:id/photos', uploadRateLimit, manager, photoUpload.single('photo'), uploadArtistPhoto);
router.put('/:id/photos/:photoId/label', manager, updateArtistPhotoLabel);
router.delete('/:id/photos/:photoId', manager, deleteArtistPhoto);
router.put('/:id/photos/reorder', manager, reorderArtistPhotos);

// Campaign links
router.post('/:id/links', manager, addCampaignLink);
router.put('/:id/links/:linkId', manager, updateCampaignLink);
router.delete('/:id/links/:linkId', manager, deleteCampaignLink);

// AI generation
router.post('/:id/generate-writeup', aiRateLimit, manager, generateWriteup);

// Downloads
router.get('/:id/download-word', uploadRateLimit, viewer, downloadWordDoc);

// WordPress publishing (uses the owning brand's credentials)
router.post('/:id/publish-wordpress', owner, publishToWordPress);

export default router;
