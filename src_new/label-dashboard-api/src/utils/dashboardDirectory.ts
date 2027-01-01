import { Op, col, fn, where } from 'sequelize';
import { Brand, Domain, User } from '../models';

export interface DashboardAccount {
  userId: number;
  brandId: number;
  brandName: string;
  logoUrl: string | null;
  loginUrl: string;
  googleCallbackUrl: string;
}

/**
 * Lists the dashboards an email address (and optionally a Google ID) can sign in to.
 *
 * Only brands with their own Connected domain are included, because sign-in codes are sent
 * there. Don't use getBrandFrontendUrl: it accepts unverified domains, and it falls back to the
 * parent's domain, where a sublabel user can't sign in.
 *
 * Organizer sub-brands always go to the organizer portal, even with a Connected domain: older
 * ones hold a copy of the ticketing parent's domain. The parent brand itself uses its own domain,
 * or the portal if it has none.
 */
export const findDashboardAccounts = async (email: string, googleId?: string): Promise<DashboardAccount[]> => {
  const emailMatch = where(fn('LOWER', col('email_address')), email.trim().toLowerCase());
  const users = await User.findAll({
    where: {
      [Op.and]: [
        { is_system_user: false, brand_id: { [Op.ne]: null } },
        googleId ? { [Op.or]: [emailMatch, { google_id: googleId }] } : emailMatch,
      ],
    } as any,
    attributes: ['id', 'brand_id', 'username'],
    order: [['id', 'ASC']],
  });
  if (users.length === 0) return [];

  // One account per brand, preferring one whose profile is complete
  const userByBrand = new Map<number, User>();
  for (const user of users) {
    const current = userByBrand.get(user.brand_id!);
    if (!current || (!current.username && user.username)) userByBrand.set(user.brand_id!, user);
  }

  const brandIds = [...userByBrand.keys()];
  const [brands, domains] = await Promise.all([
    Brand.findAll({
      where: { id: brandIds, is_active: { [Op.not]: false } } as any,
      attributes: ['id', 'brand_name', 'logo_url', 'parent_brand'],
      order: [['brand_name', 'ASC']],
    }),
    Domain.findAll({
      where: { brand_id: brandIds, status: 'Connected' },
      attributes: ['brand_id', 'domain_name'],
      order: [['is_primary', 'DESC'], ['domain_name', 'ASC']],
    }),
  ]);

  const ticketingParentId = parseInt(process.env.TICKETING_PARENT_BRAND_ID || '0', 10);
  const ticketingUrl = process.env.TICKETING_FRONTEND_URL?.replace(/\/$/, '');

  const accounts: DashboardAccount[] = [];
  for (const brand of brands) {
    const isOrganizer = ticketingParentId > 0 && brand.parent_brand === ticketingParentId;
    const domain = domains.find(d => d.brand_id === brand.id)?.domain_name;
    let baseUrl: string;
    if (domain && !isOrganizer) {
      baseUrl = `${domain.split(':')[0] === 'localhost' ? 'http' : 'https'}://${domain}`;
    } else if ((isOrganizer || brand.id === ticketingParentId) && ticketingUrl) {
      baseUrl = `${ticketingUrl}/app`;
    } else {
      continue;
    }

    accounts.push({
      userId: userByBrand.get(brand.id)!.id,
      brandId: brand.id,
      brandName: brand.brand_name,
      logoUrl: brand.logo_url || null,
      loginUrl: `${baseUrl}/login`,
      googleCallbackUrl: `${baseUrl}/google-callback`,
    });
  }
  return accounts;
};
