import { Op, literal } from 'sequelize';
import Release from '../models/Release';
import ReleaseSong from '../models/ReleaseSong';
import { getEffectiveLimitsForBrand } from '../services/subscriptionService';

/** Releases in these statuses count towards the plan's release limit. Drafts, submissions and taken down ones are free. */
const COUNTED_RELEASE_STATUSES = ['Live', 'Pending'];

export const isCountedReleaseStatus = (status: string): boolean => COUNTED_RELEASE_STATUSES.includes(status);

// A release without any artists still counts, or leaving them out would get around the limit
const NOT_ALL_ARTISTS_INACTIVE = literal(`(
  EXISTS (
    SELECT 1 FROM release_artist ra JOIN artist a ON a.id = ra.artist_id
    WHERE ra.release_id = "Release"."id" AND a.status = 'Active'
  )
  OR NOT EXISTS (SELECT 1 FROM release_artist ra WHERE ra.release_id = "Release"."id")
)`);

const countedReleases = (brandId: number) => ({
  brand_id: brandId,
  status: { [Op.in]: COUNTED_RELEASE_STATUSES },
  [Op.and]: [NOT_ALL_ARTISTS_INACTIVE],
});

/**
 * Number of releases a label has that count towards its plan's release limit, across all its artists.
 * Releases whose artists are all deactivated don't count.
 */
export const countReleasesForBrand = (brandId: number): Promise<number> =>
  Release.count({ where: countedReleases(brandId) });

/**
 * IDs of the releases of these labels that are locked (read-only) because the label is over its plan's release limit.
 * The oldest Live releases are locked first (by id, like merch products), as many as the label is over by.
 * Pending releases use a slot but are never locked, so they can still be prepared for release.
 */
export const getLockedReleaseIds = async (brandIds: number[]): Promise<Set<number>> => {
  const lockedIds = new Set<number>();
  await Promise.all([...new Set(brandIds)].map(async (brandId) => {
    const limit = (await getEffectiveLimitsForBrand(brandId))?.limit_releases ?? null;
    if (limit === null) return;
    const releases = await Release.findAll({
      where: countedReleases(brandId),
      attributes: ['id', 'status'],
      order: [['id', 'ASC']],
    });
    const over = Math.max(0, releases.length - limit);
    releases.filter(r => r.status === 'Live').slice(0, over).forEach(r => lockedIds.add(r.id));
  }));
  return lockedIds;
};

export const isReleaseLocked = async (releaseId: number): Promise<boolean> => {
  const release = await Release.findByPk(releaseId, { attributes: ['id', 'brand_id', 'status'] });
  return release?.status === 'Live' && (await getLockedReleaseIds([release.brand_id])).has(releaseId);
};

/** Whether a song is on any locked release, and whether all the releases it is on are locked. */
export const getSongLock = async (songId: number): Promise<{ any: boolean; all: boolean }> => {
  const links = await ReleaseSong.findAll({ where: { song_id: songId }, attributes: ['release_id'] });
  const locked = await Promise.all(links.map(link => isReleaseLocked(link.release_id)));
  return { any: locked.some(Boolean), all: locked.length > 0 && locked.every(Boolean) };
};
