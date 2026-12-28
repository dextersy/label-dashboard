import { Op } from 'sequelize';
import { ArtistAccess, ReleaseArtist, ReleaseSong } from '../models';

/**
 * What a non-admin may open. They get artists they have accepted access to, releases with at least one
 * of those artists, and songs on those releases. Admins aren't limited here: controllers check their brand.
 */

/** Finance permissions set per artist. Both are on by default. */
export type ArtistPermission = 'can_view_payments' | 'can_view_royalties';

export async function getAccessibleArtistIds(user: any, ...permissions: ArtistPermission[]): Promise<number[]> {
  const where: any = { user_id: user.id, status: 'Accepted' };
  for (const permission of permissions) where[permission] = true;
  const rows = await ArtistAccess.findAll({ where, attributes: ['artist_id'] });
  return rows.map(row => row.artist_id);
}

export async function getAccessibleReleaseIds(user: any, ...permissions: ArtistPermission[]): Promise<number[]> {
  const artistIds = await getAccessibleArtistIds(user, ...permissions);
  if (artistIds.length === 0) return [];
  const rows = await ReleaseArtist.findAll({ where: { artist_id: { [Op.in]: artistIds } }, attributes: ['release_id'] });
  return [...new Set(rows.map(row => row.release_id))];
}

export async function canAccessArtist(user: any, artistId: number, ...permissions: ArtistPermission[]): Promise<boolean> {
  if (user.is_admin) return true;
  return (await getAccessibleArtistIds(user, ...permissions)).includes(artistId);
}

export async function canAccessRelease(user: any, releaseId: number, ...permissions: ArtistPermission[]): Promise<boolean> {
  if (user.is_admin) return true;
  return (await getAccessibleReleaseIds(user, ...permissions)).includes(releaseId);
}

export async function canAccessSong(user: any, songId: number): Promise<boolean> {
  if (user.is_admin) return true;
  const releaseIds = await getAccessibleReleaseIds(user);
  if (releaseIds.length === 0) return false;
  return (await ReleaseSong.count({ where: { song_id: songId, release_id: { [Op.in]: releaseIds } } })) > 0;
}
