import { Op, col, fn, where } from 'sequelize';
import { sequelize } from '../config/database';
import {
  ArtistAccess, EventAccess, FundraiserAccess, Notification, PressCampaignAccess, User,
} from '../models';
import { hasPassword } from './passwordUtils';

/** Find a brand's user by email, ignoring letter case. */
export const findBrandUserByEmail = (email: string, brandId: number): Promise<User | null> =>
  User.findOne({
    where: {
      [Op.and]: [{ brand_id: brandId }, where(fn('lower', col('email_address')), email.trim().toLowerCase())],
    },
    order: [['id', 'ASC']],
  });

/**
 * After a collaborator is removed, delete their user record if it was only ever a placeholder
 * created for the invite. Real accounts and users with any other pending access are kept.
 *
 * Best effort: the access is already revoked, so a failure here is logged, not thrown.
 * When adding a new entity type with a user access table, add it to the check below.
 */
export const removePlaceholderUser = async (user: User | null | undefined): Promise<void> => {
  if (!user || hasPassword(user)) return;
  // Google sign-in users have no password; pending admins hold a reset_hash
  if (user.google_id || user.is_admin || user.is_system_user || user.reset_hash || user.last_logged_in) return;

  try {
    const byUser = { where: { user_id: user.id } };
    const remaining = await Promise.all([
      EventAccess.count(byUser),
      PressCampaignAccess.count(byUser),
      FundraiserAccess.count(byUser),
      ArtistAccess.count(byUser),
    ]);
    if (remaining.some(count => count > 0)) return;

    await sequelize.transaction(async transaction => {
      // notification.user_id has no ON DELETE CASCADE
      await Notification.destroy({ ...byUser, transaction });
      await user.destroy({ transaction });
    });
  } catch (error) {
    console.error(`Could not remove placeholder user ${user.id}:`, error);
  }
};
