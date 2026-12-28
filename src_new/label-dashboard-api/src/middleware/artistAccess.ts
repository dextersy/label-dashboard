import { Request, Response, NextFunction } from 'express';
import { ArtistPermission, canAccessArtist, canAccessRelease, canAccessSong } from '../utils/artistAccess';

interface AuthRequest extends Request {
  user?: any;
}

type AccessCheck = (user: any, id: number) => Promise<boolean>;

/** Responds unless the user is an admin or `check` allows them the ID in `value`. */
async function guard(req: AuthRequest, res: Response, next: NextFunction, value: unknown, name: string, check: AccessCheck) {
  try {
    if (req.user?.is_admin) return next();
    // Digits only, so the ID checked here can't be read as a different one by the controller
    if (!/^\d+$/.test(String(value ?? '')) || Array.isArray(value)) {
      return res.status(400).json({ error: `Valid ${name.toLowerCase()} ID is required` });
    }
    // Same answer as for an ID that doesn't exist
    if (!req.user || !(await check(req.user, Number(value)))) {
      return res.status(404).json({ error: `${name} not found` });
    }
    next();
  } catch (error) {
    console.error(`${name} access check error:`, error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * For router.param(), so that every route with the ID in its path is covered, including new ones:
 *   router.param('id', requireArtistAccess);
 * Register them after router.use(authenticateToken).
 */
type ParamGuard = (req: AuthRequest, res: Response, next: NextFunction, value: string) => void;

export const requireArtistAccess: ParamGuard = (req, res, next, value) => { guard(req, res, next, value, 'Artist', canAccessArtist); };
export const requireReleaseAccess: ParamGuard = (req, res, next, value) => { guard(req, res, next, value, 'Release', canAccessRelease); };
export const requireSongAccess: ParamGuard = (req, res, next, value) => { guard(req, res, next, value, 'Song', canAccessSong); };

/** For routes that take ?artist_id= instead. Non-admins must send one. */
export const requireQueryArtistAccess = (...permissions: ArtistPermission[]) =>
  (req: AuthRequest, res: Response, next: NextFunction) => {
    guard(req, res, next, req.query.artist_id, 'Artist', (user, id) => canAccessArtist(user, id, ...permissions));
  };

/** For release and song IDs sent in the request body. Skipped when `optional` and not sent. */
export const requireBodyAccess = (field: 'release_id' | 'song_id', optional = false) =>
  (req: AuthRequest, res: Response, next: NextFunction) => {
    const value = req.body?.[field];
    if (optional && !value) return next();
    if (field === 'release_id') guard(req, res, next, value, 'Release', canAccessRelease);
    else guard(req, res, next, value, 'Song', canAccessSong);
  };

/** Adds a finance permission on a route whose artist ID is already guarded. */
export const requireArtistPermission = (...permissions: ArtistPermission[]) =>
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const artistId = Number(req.params.artist_id ?? req.params.id);
      if (await canAccessArtist(req.user, artistId, ...permissions)) return next();
      res.status(403).json({ error: 'You do not have permission to view this artist\'s finances' });
    } catch (error) {
      console.error('Artist permission check error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  };

export const requireReleasePermission = (...permissions: ArtistPermission[]) =>
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      if (await canAccessRelease(req.user, Number(req.params.id), ...permissions)) return next();
      res.status(403).json({ error: 'You do not have permission to view this release\'s finances' });
    } catch (error) {
      console.error('Release permission check error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  };
