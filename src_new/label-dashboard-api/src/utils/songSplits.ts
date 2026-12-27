import { Op } from 'sequelize';
import { sequelize } from '../config/database';
import { Artist, ArtistAccess, ReleaseArtist, ReleaseSong, Song, SongCollaborator } from '../models';

/**
 * Per-song royalty splits live on SongCollaborator, the song-level counterpart of
 * ProductArtist (merch) and ReleaseArtist (release). Percentages are decimals from 0 to 1.
 */
export const SONG_SPLIT_TYPES = ['streaming', 'sync', 'download', 'physical'] as const;
type SongSplitType = typeof SONG_SPLIT_TYPES[number];
type RoyaltyType = 'Revenue' | 'Profit';

export type SongSplitFields =
  { [K in SongSplitType as `${K}_royalty_percentage`]: number } &
  { [K in SongSplitType as `${K}_royalty_type`]: RoyaltyType };

/** Read split fields, taking each one from the first source that defines it. Defaults to 0% of Revenue. */
export function pickSplitFields(...sources: any[]): SongSplitFields {
  const fields: any = {};
  const first = (key: string) => sources.find(s => s?.[key] !== undefined && s?.[key] !== null)?.[key];
  for (const type of SONG_SPLIT_TYPES) {
    fields[`${type}_royalty_percentage`] = Number(first(`${type}_royalty_percentage`) ?? 0);
    fields[`${type}_royalty_type`] = first(`${type}_royalty_type`) ?? 'Revenue';
  }
  return fields;
}

// 100%. Percentages are stored to three decimals, so anything smaller is floating point noise
const MAX_TOTAL = 1.0005;

/** Returns an error message when any percentage is invalid or a royalty type totals over 100%, else null. */
export function validateSongSplits(splits: any[]): string | null {
  const exceeded: string[] = [];
  for (const type of SONG_SPLIT_TYPES) {
    let total = 0;
    for (const split of splits) {
      const pct = split[`${type}_royalty_percentage`];
      if (pct === undefined || pct === null) continue;
      if (typeof pct !== 'number' || !(pct >= 0 && pct <= 1)) {
        return `${type}_royalty_percentage must be between 0 and 1`;
      }
      total += pct;
    }
    if (total > MAX_TOTAL) exceeded.push(type);
  }
  return exceeded.length > 0 ? `Royalty percentages exceed 100% for: ${exceeded.join(', ')}` : null;
}

export interface SongCollaboratorPlan {
  error?: string;
  rows: Array<{ artist_id: number } & SongSplitFields>;
}

/**
 * Work out a song's full collaborator list without writing anything.
 * Release artists are always included. Only admins can set percentages: for anyone else the
 * song's existing splits are kept, new release artists take the release's splits, and other
 * new collaborators start at 0%.
 */
export async function planSongCollaborators(options: {
  songId?: number;
  releaseId?: number | null;
  brandId: number;
  submitted: any[];
  isAdmin: boolean;
}): Promise<SongCollaboratorPlan> {
  const { songId, releaseId, brandId, submitted, isAdmin } = options;

  const [releaseArtists, existingRows] = await Promise.all([
    releaseId ? ReleaseArtist.findAll({ where: { release_id: releaseId } }) : Promise.resolve([] as ReleaseArtist[]),
    songId ? SongCollaborator.findAll({ where: { song_id: songId } }) : Promise.resolve([] as SongCollaborator[]),
  ]);
  const releaseMap = new Map(releaseArtists.map(ra => [Number(ra.artist_id), ra]));
  const existingMap = new Map(existingRows.map(c => [Number(c.artist_id), c]));
  const submittedMap = new Map<number, any>(submitted.map(c => [Number(c.artist_id), c]));

  if (isAdmin) {
    const error = validateSongSplits(submitted);
    if (error) return { error, rows: [] };
  }

  // Collaborators can be paid, so newly added ones must be artists of the same label
  const newIds = [...submittedMap.keys()].filter(id => !releaseMap.has(id) && !existingMap.has(id));
  if (newIds.length > 0) {
    const found = newIds.every(Number.isInteger)
      ? await Artist.count({ where: { id: { [Op.in]: newIds }, brand_id: brandId } })
      : 0;
    if (found !== newIds.length) return { error: 'One or more collaborators were not found', rows: [] };
  }

  const artistIds = [...new Set([...releaseMap.keys(), ...submittedMap.keys()])];
  const rows = artistIds.map(artistId => ({
    artist_id: artistId,
    ...pickSplitFields(
      isAdmin ? submittedMap.get(artistId) : undefined,
      existingMap.get(artistId),
      releaseMap.get(artistId)
    ),
  }));

  // Re-check the final list: release artists that were not submitted also count towards the total
  const error = validateSongSplits(rows);
  if (error && isAdmin) return { error, rows: [] };
  if (error) {
    // Non-admins cannot fix splits, so do not block them. Leave the newly added artists at 0%
    // for the types that no longer fit, until an admin sets their share.
    for (const type of SONG_SPLIT_TYPES) {
      const key = `${type}_royalty_percentage` as const;
      if (rows.reduce((sum, row) => sum + row[key], 0) <= MAX_TOTAL) continue;
      for (const row of rows) {
        if (!existingMap.has(row.artist_id)) row[key] = 0;
      }
    }
  }
  return { rows };
}

/** Replace all of a song's collaborators with the planned rows. */
export async function saveSongCollaborators(songId: number, rows: SongCollaboratorPlan['rows']): Promise<void> {
  await sequelize.transaction(async (transaction) => {
    // Lock the song so overlapping saves run one after the other
    await Song.findByPk(songId, { attributes: ['id'], transaction, lock: transaction.LOCK.UPDATE });
    await SongCollaborator.destroy({ where: { song_id: songId }, transaction });
    for (const row of rows) {
      await SongCollaborator.create({ song_id: songId, ...row }, { transaction });
    }
  });
}

/**
 * Reset the splits of the given songs to the release's splits (the song version of merch's
 * "re-inherit from release"). Missing release artists are added. Other collaborators keep
 * their credit but go to 0%, because the release gives them no share.
 * Returns an error message, and changes nothing, when the release's splits exceed 100%.
 */
export async function inheritSongSplitsFromRelease(releaseId: number, songIds: number[]): Promise<string | null> {
  const releaseArtists = await ReleaseArtist.findAll({ where: { release_id: releaseId } });
  const error = validateSongSplits(releaseArtists.map(ra => pickSplitFields(ra)));
  if (error) return error;
  const releaseMap = new Map(releaseArtists.map(ra => [Number(ra.artist_id), ra]));

  await sequelize.transaction(async (transaction) => {
    // Lock the songs, in a fixed order, so overlapping saves run one after the other
    await Song.findAll({
      where: { id: { [Op.in]: songIds } },
      attributes: ['id'],
      order: [['id', 'ASC']],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    for (const songId of songIds) {
      const existing = await SongCollaborator.findAll({ where: { song_id: songId }, transaction });
      const existingIds = new Set(existing.map(c => Number(c.artist_id)));

      for (const collaborator of existing) {
        await collaborator.update(pickSplitFields(releaseMap.get(Number(collaborator.artist_id))), { transaction });
      }
      for (const [artistId, releaseArtist] of releaseMap) {
        if (!existingIds.has(artistId)) {
          await SongCollaborator.create({ song_id: songId, artist_id: artistId, ...pickSplitFields(releaseArtist) }, { transaction });
        }
      }
    }
  });
  return null;
}

/** IDs of the artists a non-admin user manages. */
export async function getAccessibleArtistIds(user: any): Promise<number[]> {
  const rows = await ArtistAccess.findAll({
    where: { user_id: user.id, status: 'Accepted' },
    attributes: ['artist_id'],
    raw: true,
  });
  return rows.map((a: any) => a.artist_id);
}

/**
 * Remove royalty splits from song JSON unless the user may see them: admins see all, others only
 * see songs that one of their artists collaborates on. Being on a release with the song is not
 * enough, because anyone can add an existing song to their own draft release.
 */
export async function hideRestrictedSplits(user: any, songs: any[]): Promise<any[]> {
  if (user.is_admin) return songs;
  const artistIds = new Set(await getAccessibleArtistIds(user));
  for (const song of songs) {
    const collaborators: any[] = song.collaborators ?? [];
    if (collaborators.some(c => artistIds.has(c.artist_id))) continue;
    for (const collaborator of collaborators) {
      for (const type of SONG_SPLIT_TYPES) {
        delete collaborator[`${type}_royalty_percentage`];
        delete collaborator[`${type}_royalty_type`];
      }
    }
  }
  return songs;
}

/**
 * Which of a release's songs a user may see finances for. Admins, and users who manage one of
 * the release's artists, have full access. Others only see songs their artists collaborate on.
 */
export async function getReleaseSongAccess(user: any, releaseId: number): Promise<{ songIds: number[]; fullAccess: boolean }> {
  const songIds = (await ReleaseSong.findAll({
    where: { release_id: releaseId },
    attributes: ['song_id'],
    raw: true,
  })).map((rs: any) => rs.song_id);
  if (user.is_admin) return { songIds, fullAccess: true };

  const artistIds = await getAccessibleArtistIds(user);
  if (artistIds.length === 0) return { songIds: [], fullAccess: false };

  const onRelease = await ReleaseArtist.count({
    where: { release_id: releaseId, artist_id: { [Op.in]: artistIds } },
  });
  if (onRelease > 0) return { songIds, fullAccess: true };

  const collaborations = await SongCollaborator.findAll({
    where: { song_id: { [Op.in]: songIds }, artist_id: { [Op.in]: artistIds } },
    attributes: ['song_id'],
    raw: true,
  });
  return { songIds: [...new Set(collaborations.map((c: any) => c.song_id))], fullAccess: false };
}

/** IDs of all songs an artist collaborates on. */
export async function getSongIdsByArtist(artistId: number): Promise<number[]> {
  const rows = await SongCollaborator.findAll({ where: { artist_id: artistId }, attributes: ['song_id'], raw: true });
  return rows.map((c: any) => c.song_id);
}
