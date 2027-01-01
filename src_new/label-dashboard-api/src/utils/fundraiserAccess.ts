import { Request, Response, NextFunction } from 'express';
import { Fundraiser, FundraiserAccess, FundraiserBrandCollaboration } from '../models';

interface AuthRequest extends Request {
  user?: any;
}

export type FundraiserRole = 'owner' | 'manager' | 'viewer';

const ROLE_RANK: Record<FundraiserRole, number> = { viewer: 0, manager: 1, owner: 2 };

/**
 * Roles granted through collaboration (not ownership), keyed by fundraiser id.
 * User-level access takes priority over brand-level access. Brand-level access only applies
 * to admins of the collaborating brand (same rule as events and press campaigns).
 */
export const getFundraiserCollaboratorRoles = async (
  user: any,
  fundraiserId?: number,
): Promise<Map<number, 'manager' | 'viewer'>> => {
  const scope = fundraiserId !== undefined ? { fundraiser_id: fundraiserId } : {};
  const roles = new Map<number, 'manager' | 'viewer'>();

  if (user.is_admin) {
    const brandRows = await FundraiserBrandCollaboration.findAll({
      where: { ...scope, brand_id: user.brand_id, status: 'Accepted' },
    });
    for (const row of brandRows) roles.set(row.fundraiser_id, row.role);
  }

  const userRows = await FundraiserAccess.findAll({
    where: { ...scope, user_id: user.id, status: 'Accepted' },
  });
  for (const row of userRows) roles.set(row.fundraiser_id, row.role);

  return roles;
};

/** The caller's effective role on a fundraiser, or null when it doesn't exist or they have no access. */
export const resolveFundraiserRole = async (
  user: any,
  fundraiserId: number,
): Promise<{ role: FundraiserRole; brandId: number } | null> => {
  const fundraiser = await Fundraiser.findByPk(fundraiserId, { attributes: ['id', 'brand_id'] });
  if (!fundraiser) return null;

  const role = user.is_admin && fundraiser.brand_id === user.brand_id
    ? 'owner'
    : (await getFundraiserCollaboratorRoles(user, fundraiserId)).get(fundraiserId);
  return role ? { role, brandId: fundraiser.brand_id } : null;
};

/**
 * Guards /:id fundraiser routes. On success sets:
 *  - req.fundraiserRole:    the caller's effective role
 *  - req.fundraiserBrandId: the brand that OWNS the fundraiser. Handlers must use this instead of
 *    req.user.brand_id for lookups and S3 keys.
 */
export const requireFundraiserRole = (minRole: FundraiserRole) =>
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const rawId = req.params.id as string;
      const fundraiserId = parseInt(rawId, 10);
      if (!/^\d+$/.test(rawId) || fundraiserId <= 0) {
        return res.status(400).json({ error: 'Invalid fundraiser ID' });
      }

      // 404 (not 403) so fundraiser IDs of other brands can't be probed
      const access = await resolveFundraiserRole(req.user, fundraiserId);
      if (!access) return res.status(404).json({ error: 'Fundraiser not found' });
      if (ROLE_RANK[access.role] < ROLE_RANK[minRole]) {
        return res.status(403).json({ error: 'You do not have permission to do this on this fundraiser' });
      }

      (req as any).fundraiserRole = access.role;
      (req as any).fundraiserBrandId = access.brandId;
      next();
    } catch (error) {
      console.error('Error resolving fundraiser access:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  };
