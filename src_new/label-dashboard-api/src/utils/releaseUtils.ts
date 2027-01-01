import { Op, literal } from 'sequelize';
import Release from '../models/Release';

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

/**
 * Number of releases a label has that count towards its plan's release limit, across all its artists.
 * Releases whose artists are all deactivated don't count.
 */
export const countReleasesForBrand = (brandId: number): Promise<number> =>
  Release.count({
    where: {
      brand_id: brandId,
      status: { [Op.in]: COUNTED_RELEASE_STATUSES },
      [Op.and]: [NOT_ALL_ARTISTS_INACTIVE],
    },
  });
