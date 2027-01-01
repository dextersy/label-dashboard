import { Op } from 'sequelize';
import { Artist, ArtistAccess, Brand, Release, ReleaseArtist, ReleaseSong, Song, SongCollaborator } from '../models';

/**
 * Which artists, releases and songs a user may open.
 * - Admins: everything in their own label and its direct sublabels.
 * - Others: artists they have accepted access to, releases with at least one of those artists, songs on
 *   those releases, and songs those artists collaborate on. The getAccessible*Ids helpers are for these users only.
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

/** Songs to view. Changing a song needs canEditSong as well. */
export async function getAccessibleSongIds(user: any): Promise<number[]> {
  const [releaseIds, artistIds] = await Promise.all([getAccessibleReleaseIds(user), getAccessibleArtistIds(user)]);
  const [onReleases, collaborations] = await Promise.all([
    ReleaseSong.findAll({ where: { release_id: { [Op.in]: releaseIds } }, attributes: ['song_id'] }),
    SongCollaborator.findAll({ where: { artist_id: { [Op.in]: artistIds } }, attributes: ['song_id'] }),
  ]);
  return [...new Set([...onReleases, ...collaborations].map(row => row.song_id))];
}

/** The admin's own label and its direct sublabels. */
export async function getAdminBrandIds(user: any): Promise<number[]> {
  const children = await Brand.findAll({ where: { parent_brand: user.brand_id }, attributes: ['id'] });
  return [user.brand_id, ...children.map(brand => brand.id)];
}

export async function canAccessArtist(user: any, artistId: number, ...permissions: ArtistPermission[]): Promise<boolean> {
  if (user.is_admin) return (await Artist.count({ where: { id: artistId, brand_id: await getAdminBrandIds(user) } })) > 0;
  return (await getAccessibleArtistIds(user, ...permissions)).includes(artistId);
}

export async function canAccessRelease(user: any, releaseId: number, ...permissions: ArtistPermission[]): Promise<boolean> {
  if (user.is_admin) return (await Release.count({ where: { id: releaseId, brand_id: await getAdminBrandIds(user) } })) > 0;
  return (await getAccessibleReleaseIds(user, ...permissions)).includes(releaseId);
}

export async function canAccessSong(user: any, songId: number): Promise<boolean> {
  if (user.is_admin) return (await Song.count({ where: { id: songId, brand_id: await getAdminBrandIds(user) } })) > 0;
  return (await getAccessibleSongIds(user)).includes(songId);
}

/**
 * For a song the user can already access. Edits show on every release the song is on, so non-admins
 * need access to all of them. Otherwise adding someone else's song to a draft would allow editing it.
 */
export async function canEditSong(user: any, songId: number): Promise<boolean> {
  if (user.is_admin) return true;
  const releaseIds = new Set(await getAccessibleReleaseIds(user));
  const links = await ReleaseSong.findAll({ where: { song_id: songId }, attributes: ['release_id'] });
  return links.length > 0 && links.every(link => releaseIds.has(link.release_id));
}
