import { Request, Response, NextFunction } from 'express';
import { ReleaseSong } from '../models';
import { getManagedReleaseIds, getViewableSongIds } from '../utils/releaseAccess';
import { getAccessibleArtistIds } from '../utils/songSplits';

interface AuthRequest extends Request {
  user?: any;
}

// These limit non-admins to the artists they manage. Admins pass, and controllers still check the brand.
const limitNonAdmins = (check: (req: AuthRequest, res: Response) => Promise<boolean>) =>
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      // The check sends its own response when it denies access
      if (req.user.is_admin || await check(req, res)) return next();
    } catch (error) {
      console.error('Release access check error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  };

/** The user must manage the artist. */
export const requireArtistAccess = (getArtistId: (req: Request) => any = req => req.params.id) =>
  limitNonAdmins(async (req, res) => {
    if ((await getAccessibleArtistIds(req.user)).includes(Number(getArtistId(req)))) return true;
    res.status(404).json({ error: 'Artist not found' });
    return false;
  });

/** The release must have an artist the user manages. */
export const requireReleaseAccess = (getReleaseId: (req: Request) => any = req => req.params.id) =>
  limitNonAdmins(async (req, res) => {
    const releaseId = Number(getReleaseId(req));
    if ((await getManagedReleaseIds(req.user)).includes(releaseId)) return true;
    res.status(404).json({ error: 'Release not found' });
    return false;
  });

/** The song must be on one of the user's releases, or have one of their artists as a collaborator. */
export const requireSongAccess = limitNonAdmins(async (req, res) => {
  if ((await getViewableSongIds(req.user)).includes(Number(req.params.id))) return true;
  res.status(404).json({ error: 'Song not found' });
  return false;
});

/**
 * For changing a song. Edits show on every release the song is on, so the user must manage an
 * artist on all of them. Otherwise adding someone else's song to a draft would allow editing it.
 */
export const requireSongEditAccess = limitNonAdmins(async (req, res) => {
  const songId = Number(req.params.id);
  if (!(await getViewableSongIds(req.user)).includes(songId)) {
    res.status(404).json({ error: 'Song not found' });
    return false;
  }
  const managed = new Set(await getManagedReleaseIds(req.user));
  const links = await ReleaseSong.findAll({ where: { song_id: songId }, attributes: ['release_id'], raw: true });
  if (links.length > 0 && links.every((rs: any) => managed.has(Number(rs.release_id)))) return true;
  res.status(403).json({ error: "This song is also on another artist's release. Contact your label administrator to change it." });
  return false;
});
