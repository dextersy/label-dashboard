import { Op } from 'sequelize';
import Release from '../models/Release';

/** Releases in these statuses count towards the plan's release limit. Drafts, submissions and taken down ones are free. */
const COUNTED_RELEASE_STATUSES = ['Live', 'Pending'];

export const isCountedReleaseStatus = (status: string): boolean => COUNTED_RELEASE_STATUSES.includes(status);

/** Number of releases a label has that count towards its plan's release limit, across all its artists. */
export const countReleasesForBrand = (brandId: number): Promise<number> =>
  Release.count({ where: { brand_id: brandId, status: { [Op.in]: COUNTED_RELEASE_STATUSES } } });
