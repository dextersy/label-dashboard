import { ReleaseArtist } from '../models';
import { pickSplitFields, SONG_SPLIT_TYPES, validateSongSplits } from './songSplits';

// Total artist share on releases whose splits no admin has set, divided equally between the artists
const DEFAULT_ARTIST_SHARE = 0.5;

/** Equal splits for a release whose artists were chosen by a non-admin. */
export function getDefaultReleaseSplits(artistCount: number) {
  const share = DEFAULT_ARTIST_SHARE / artistCount;
  return pickSplitFields(Object.fromEntries(SONG_SPLIT_TYPES.map(type => [`${type}_royalty_percentage`, share])));
}

/**
 * Work out a release's artist rows for an update, without writing anything.
 * Only admins can set splits. When a non-admin changes the artists, splits that are still the
 * default are divided equally again. Splits set by an admin are kept, and new artists start at 0%.
 */
export async function planReleaseArtists(
  releaseId: number,
  submitted: any[],
  isAdmin: boolean
): Promise<{ error?: string; rows: any[] }> {
  const existingRows = await ReleaseArtist.findAll({ where: { release_id: releaseId } });
  const existing = new Map(existingRows.map(ra => [Number(ra.artist_id), ra]));
  const submittedMap = new Map<number, any>(submitted.map(a => [Number(a.artist_id), a]));

  // Merch splits are not part of this form, so carry them over
  const merchFields = (artistId: number, source?: any) => {
    const current = existing.get(artistId);
    return {
      merch_royalty_percentage: source?.merch_royalty_percentage ?? current?.merch_royalty_percentage,
      merch_royalty_type: source?.merch_royalty_type ?? current?.merch_royalty_type,
    };
  };

  if (isAdmin) {
    const defaults = {
      streaming_royalty_percentage: 0.5,
      sync_royalty_percentage: 0.5,
      download_royalty_percentage: 0.5,
      physical_royalty_percentage: 0.2,
    };
    const rows = [...submittedMap].map(([artistId, artist]) => ({
      artist_id: artistId,
      ...pickSplitFields(artist, existing.get(artistId), defaults),
      ...merchFields(artistId, artist),
    }));
    const error = validateSongSplits(rows);
    return error ? { error, rows: [] } : { rows };
  }

  // Emptying the list and adding the artists back would reset splits set by an admin
  if (submittedMap.size === 0 && existing.size > 0) {
    return { error: 'A release must have at least one artist', rows: [] };
  }

  const currentDefault = getDefaultReleaseSplits(existing.size || 1);
  const usesDefault = existingRows.every(ra => SONG_SPLIT_TYPES.every(type =>
    // Stored to three decimals
    Math.abs(Number(ra[`${type}_royalty_percentage`]) - currentDefault[`${type}_royalty_percentage`]) < 0.001 &&
    ra[`${type}_royalty_type`] === 'Revenue'
  ));
  const newDefault = getDefaultReleaseSplits(submittedMap.size || 1);

  return {
    rows: [...submittedMap.keys()].map(artistId => ({
      artist_id: artistId,
      ...(usesDefault ? newDefault : pickSplitFields(existing.get(artistId))),
      ...merchFields(artistId),
    })),
  };
}
