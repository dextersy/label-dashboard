/**
 * Superadmins are identified by user ID, never by email address: emails are not
 * unique across brands and are not always verified, so anyone could register one.
 */
export const getSuperadminUserIds = (): number[] =>
  (process.env.SUPERADMIN_USER_IDS || '')
    .split(',')
    .map(id => id.trim())
    .filter(id => /^[1-9]\d*$/.test(id))
    .map(Number);

export const isSuperAdmin = (user: { id?: number } | null | undefined): boolean =>
  !!user && typeof user.id === 'number' && getSuperadminUserIds().includes(user.id);

/** Call at startup: without a valid ID, superadmin features are off for everyone. */
export const warnIfNoSuperadmins = (): void => {
  if (getSuperadminUserIds().length === 0) {
    console.warn('⚠️  SUPERADMIN_USER_IDS is not set or has no valid user IDs. No user has superadmin access.');
  }
};
