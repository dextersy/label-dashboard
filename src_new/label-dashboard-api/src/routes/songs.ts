import { requireBodyAccess, requireReleaseAccess, requireSongAccess } from '../middleware/artistAccess';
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
import { answerUploadSpaceCheck } from '../middleware/uploadSpace';
import { requireSongOnNoLockedRelease, requireUnlockedSong, requireUnlockedSongRelease } from '../middleware/releaseLock';
import { rejectWhenMasterUploadsBusy, requireFreeTempSpace, withMasterUploadSlot } from '../middleware/masterUploads';
import { tempDiskStorage } from '../utils/uploadTemp';

// Configure multer for audio file uploads (masters)
const upload = multer({
  storage: tempDiskStorage,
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

// All routes require authentication
router.use(authenticateToken);
router.param('id', requireSongAccess);
router.param('releaseId', requireReleaseAccess);

// Search songs within brand (must be before /:id to avoid route collision)
router.get('/search', searchSongsInBrand);

// Song CRUD operations
router.get('/release/:releaseId', getSongsByRelease);
router.get('/:id', getSong);
router.post('/', requireBodyAccess('release_id'), requireUnlockedSongRelease, createSong);
router.put('/:id', requireBodyAccess('release_id', true), requireUnlockedSongRelease, requireUnlockedSong, updateSong);
router.delete('/:id', requireSongOnNoLockedRelease, deleteSong);

// Remove song from a specific release (unlink, delete if orphaned)
router.delete('/:id/release/:releaseId', requireUnlockedSongRelease, deleteSongFromRelease);

// Add existing song to a release
router.post('/release/:releaseId/add-existing', requireBodyAccess('song_id'), requireUnlockedSongRelease, addExistingSongToRelease);

// Reorder songs
router.put('/release/:releaseId/reorder', requireUnlockedSongRelease, reorderSongs);

// Audio file upload
router.post('/:id/audio', requireUnlockedSong, rejectWhenMasterUploadsBusy, answerUploadSpaceCheck, requireFreeTempSpace, withMasterUploadSlot(upload.single('audio'), uploadAudio));

// Stream audio file
router.get('/:id/audio', streamAudio);

// Download individual song files
router.get('/:id/download-master', downloadSongMaster);
router.get('/:id/download-mp3', downloadSongMp3);

export default router;
