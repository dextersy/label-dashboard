import { Router } from 'express';
import multer from 'multer';
import {
  getSongsByRelease,
  getSong,
  createSong,
  updateSong,
  deleteSong,
  deleteSongFromRelease,
  uploadAudio,
  reorderSongs,
  streamAudio,
  downloadSongMaster,
  downloadSongMp3,
  addExistingSongToRelease,
  searchSongsInBrand
} from '../controllers/songController';
import { authenticateToken } from '../middleware/auth';
import { requireReleaseAccess, requireSongAccess, requireSongEditAccess } from '../middleware/releaseAccess';

// Configure multer for audio file uploads (masters)
const storage = multer.memoryStorage();
const upload = multer({
  storage,
  limits: {
    fileSize: 120 * 1024 * 1024, // 120MB limit for audio master files
  },
  fileFilter: (req, file, cb) => {
    // Only allow WAV files for audio masters
    const allowedMimeTypes = [
      'audio/wav',
      'audio/x-wav',
      'audio/wave',
      'audio/vnd.wave'
    ];

    if (allowedMimeTypes.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Invalid file type. Only WAV files are allowed for audio masters.'));
    }
  }
});

const router = Router();

const requireParamRelease = requireReleaseAccess(req => req.params.releaseId);

// All routes require authentication
router.use(authenticateToken);

// Search songs within brand (must be before /:id to avoid route collision)
router.get('/search', searchSongsInBrand);

// Song CRUD operations
router.get('/release/:releaseId', requireParamRelease, getSongsByRelease);
router.get('/:id', requireSongAccess, getSong);
router.post('/', requireReleaseAccess(req => req.body?.release_id), createSong);
router.put('/:id', requireSongEditAccess, updateSong);
router.delete('/:id', deleteSong);

// Remove song from a specific release (unlink, delete if orphaned)
router.delete('/:id/release/:releaseId', requireParamRelease, deleteSongFromRelease);

// Add existing song to a release
router.post('/release/:releaseId/add-existing', requireParamRelease, addExistingSongToRelease);

// Reorder songs
router.put('/release/:releaseId/reorder', requireParamRelease, reorderSongs);

// Audio file upload
router.post('/:id/audio', requireSongEditAccess, upload.single('audio'), uploadAudio);

// Stream audio file
router.get('/:id/audio', requireSongAccess, streamAudio);

// Download individual song files
router.get('/:id/download-master', requireSongAccess, downloadSongMaster);
router.get('/:id/download-mp3', requireSongAccess, downloadSongMp3);

export default router;
