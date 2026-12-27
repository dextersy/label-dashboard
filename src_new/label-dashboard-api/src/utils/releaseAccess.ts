import { Op } from 'sequelize';
import { ReleaseArtist, ReleaseSong, SongCollaborator } from '../models';
import { getAccessibleArtistIds } from './songSplits';

/** IDs of the releases that have at least one artist the user manages. For non-admins. */
export async function getManagedReleaseIds(user: any): Promise<number[]> {
  const artistIds = await getAccessibleArtistIds(user);
  if (artistIds.length === 0) return [];
  const rows = await ReleaseArtist.findAll({
    where: { artist_id: { [Op.in]: artistIds } },
    attributes: ['release_id'],
    raw: true,
  });
  return [...new Set(rows.map((ra: any) => Number(ra.release_id)))];
}

/** IDs of the songs on the user's releases, plus songs their artists collaborate on. For non-admins. */
export async function getViewableSongIds(user: any): Promise<number[]> {
  const [releaseIds, artistIds] = await Promise.all([getManagedReleaseIds(user), getAccessibleArtistIds(user)]);
  const [onReleases, collaborations] = await Promise.all([
    ReleaseSong.findAll({ where: { release_id: { [Op.in]: releaseIds } }, attributes: ['song_id'], raw: true }),
    SongCollaborator.findAll({ where: { artist_id: { [Op.in]: artistIds } }, attributes: ['song_id'], raw: true }),
  ]);
  return [...new Set([...onReleases, ...collaborations].map((row: any) => Number(row.song_id)))];
}

/** Whether the submitted release artists include one the user manages. Admins always pass. */
export async function includesManagedArtist(user: any, submitted: any): Promise<boolean> {
  if (user.is_admin) return true;
  if (!Array.isArray(submitted)) return false;
  const artistIds = new Set(await getAccessibleArtistIds(user));
  return submitted.some(a => artistIds.has(Number(a?.artist_id)));
}
