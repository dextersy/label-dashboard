import { requireReleaseAccess, requireReleasePermission } from '../middleware/artistAccess';
import { Router } from 'express';
import multer from 'multer';
import {
  getReleases,
  getRelease,
  createRelease,
  updateRelease,
  toggleReleaseExcludeFromEPK,
  deleteRelease,
  getReleaseEarnings,
  getReleaseExpenses,
  addReleaseExpense,
  generateCatalogNumber,
  downloadMasters,
  downloadMp3s,
  downloadPriorityPitch,
  getDiscography,
  autoscanLinks
} from '../controllers/releaseController';
import {
  getMyTasks,
  getReleaseTasks,
  getAssignableUsers,
  createReleaseTask,
  updateReleaseTask,
  deleteReleaseTask,
} from '../controllers/releaseTaskController';
import { applyTemplate } from '../controllers/releaseTaskTemplateController';
import { authenticateToken, requireAdmin } from '../middleware/auth';
import { answerUploadSpaceCheck } from '../middleware/uploadSpace';
import { requireUnlockedRelease, requireUnlockedReleaseOrTakeDown } from '../middleware/releaseLock';

// Configure multer for file uploads
const storage = multer.memoryStorage();
const upload = multer({
  storage,
  limits: {
    fileSize: 10 * 1024 * 1024, // 10MB limit
  },
  fileFilter: (req, file, cb) => {
    // Allow image files for cover art
    if (file.fieldname === 'cover_art' && file.mimetype.startsWith('image/')) {
      cb(null, true);
    } else {
      cb(null, false);
    }
  }
});

const router = Router();

// All routes require authentication
router.use(authenticateToken);
router.param('id', requireReleaseAccess);

// Catalog number utilities (must be before /:id routes)
router.get('/generate-catalog-number', generateCatalogNumber);

// Discography — paginated, sorted, filtered release list for label view
router.get('/discography', requireAdmin, getDiscography);

// Tasks assigned to the user, across releases (must be before /:id routes)
router.get('/my-tasks', getMyTasks);

// Release CRUD operations. Releases over the plan limit are locked: add a releaseLock guard to any new route that changes one.
router.get('/', getReleases);
router.get('/:id', getRelease);
router.post('/', answerUploadSpaceCheck, upload.single('cover_art'), createRelease);
router.put('/:id', answerUploadSpaceCheck, upload.single('cover_art'), requireUnlockedReleaseOrTakeDown, updateRelease);
router.patch('/:id/exclude-from-epk', requireUnlockedRelease, toggleReleaseExcludeFromEPK);
router.delete('/:id', requireAdmin, deleteRelease);

// Release-specific data
router.get('/:id/earnings', requireReleasePermission('can_view_royalties'), getReleaseEarnings);
router.get('/:id/expenses', requireReleasePermission('can_view_royalties'), getReleaseExpenses);
router.post('/:id/expenses', requireAdmin, addReleaseExpense);

// Download masters (cover art + audio files)
router.get('/:id/download-masters', downloadMasters);

// Download MP3s
router.get('/:id/download-mp3s', downloadMp3s);

// Download Priority Pitch document (admin only)
router.get('/:id/download-priority-pitch', requireAdmin, downloadPriorityPitch);

// Autoscan streaming links from public APIs (admin only)
router.post('/:id/autoscan-links', requireAdmin, autoscanLinks);

// Release planning tasks (must come before generic /:id routes)
router.get('/:id/tasks/assignable-users', getAssignableUsers);
router.post('/:id/tasks/apply-template', applyTemplate);
router.get('/:id/tasks', getReleaseTasks);
router.post('/:id/tasks', createReleaseTask);
router.put('/:id/tasks/:taskId', updateReleaseTask);
router.delete('/:id/tasks/:taskId', deleteReleaseTask);

export default router;