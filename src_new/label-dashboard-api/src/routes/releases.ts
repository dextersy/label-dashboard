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
  getReleaseTasks,
  getAssignableUsers,
  createReleaseTask,
  updateReleaseTask,
  deleteReleaseTask,
} from '../controllers/releaseTaskController';
import { applyTemplate } from '../controllers/releaseTaskTemplateController';
import { authenticateToken, requireAdmin } from '../middleware/auth';
import { requireReleaseAccess } from '../middleware/releaseAccess';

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

// Catalog number utilities (must be before /:id routes)
router.get('/generate-catalog-number', generateCatalogNumber);

// Discography — paginated, sorted, filtered release list for label view
router.get('/discography', requireAdmin, getDiscography);

// Release CRUD operations. Every /:id route needs requireReleaseAccess or requireAdmin.
router.get('/', getReleases);
router.get('/:id', requireReleaseAccess(), getRelease);
router.post('/', upload.single('cover_art'), createRelease);
router.put('/:id', requireReleaseAccess(), upload.single('cover_art'), updateRelease);
router.patch('/:id/exclude-from-epk', requireReleaseAccess(), toggleReleaseExcludeFromEPK);
router.delete('/:id', requireAdmin, deleteRelease);

// Release-specific data
router.get('/:id/earnings', requireReleaseAccess(), getReleaseEarnings);
router.get('/:id/expenses', requireReleaseAccess(), getReleaseExpenses);
router.post('/:id/expenses', requireAdmin, addReleaseExpense);

// Download masters (cover art + audio files)
router.get('/:id/download-masters', requireReleaseAccess(), downloadMasters);

// Download MP3s
router.get('/:id/download-mp3s', requireReleaseAccess(), downloadMp3s);

// Download Priority Pitch document (admin only)
router.get('/:id/download-priority-pitch', requireAdmin, downloadPriorityPitch);

// Autoscan streaming links from public APIs (admin only)
router.post('/:id/autoscan-links', requireAdmin, autoscanLinks);

// Release planning tasks (must come before generic /:id routes)
router.get('/:id/tasks/assignable-users', requireReleaseAccess(), getAssignableUsers);
router.post('/:id/tasks/apply-template', requireReleaseAccess(), applyTemplate);
router.get('/:id/tasks', requireReleaseAccess(), getReleaseTasks);
router.post('/:id/tasks', requireReleaseAccess(), createReleaseTask);
router.put('/:id/tasks/:taskId', requireReleaseAccess(), updateReleaseTask);
router.delete('/:id/tasks/:taskId', requireReleaseAccess(), deleteReleaseTask);

export default router;