import { Request, Response, NextFunction } from 'express';
import { getSongLock, isReleaseLocked } from '../utils/releaseUtils';

export const RELEASE_LOCKED_ERROR =
  'This release is locked due to plan limits and cannot be modified. Take down another release or upgrade your plan.';

/** Answers 403 if `isLocked` says so. IDs that don't exist pass, so the controller gives its own answer. */
const blockIf = (isLocked: (req: Request) => Promise<boolean>) =>
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (await isLocked(req)) return res.status(403).json({ error: RELEASE_LOCKED_ERROR });
      next();
    } catch (error) {
      console.error('Release lock check error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  };

const isLockedId = async (value: unknown): Promise<boolean> => {
  const id = parseInt(value as string, 10);
  return Number.isInteger(id) && isReleaseLocked(id);
};

/** Taking a release down frees its slot, so it stays possible when nothing else is changed along with it. */
const onlyTakesDown = (req: Request): boolean =>
  req.body?.status === 'Taken Down' && Object.keys(req.body).length === 1 && !req.file;

/** For routes with the release as :id. */
export const requireUnlockedRelease = blockIf(req => isLockedId(req.params.id));

/** For updating a release. Use it after multer, because it reads the body. */
export const requireUnlockedReleaseOrTakeDown = blockIf(async req => !onlyTakesDown(req) && isLockedId(req.params.id));

/** For song routes with the release as :releaseId or body.release_id. */
export const requireUnlockedSongRelease = blockIf(req => isLockedId(req.params.releaseId ?? req.body?.release_id));

/** For changing the song in :id. Songs that are also on a release that isn't locked can still be edited. */
export const requireUnlockedSong = blockIf(async req => (await getSongLock(parseInt(req.params.id as string, 10))).all);

/** For deleting the song in :id, which takes it off all its releases. */
export const requireSongOnNoLockedRelease = blockIf(async req => (await getSongLock(parseInt(req.params.id as string, 10))).any);
