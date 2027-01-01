import { Request, Response, NextFunction } from 'express';
import { PressCampaign, PressCampaignAccess, PressCampaignBrandCollaboration } from '../models';

interface AuthRequest extends Request {
  user?: any;
}

export type PressCampaignRole = 'owner' | 'manager' | 'viewer';

const ROLE_RANK: Record<PressCampaignRole, number> = { viewer: 0, manager: 1, owner: 2 };

/** Statuses in which a campaign is served by the public press kit endpoint. */
export const PUBLIC_CAMPAIGN_STATUSES = ['Published', 'Sent'];

/**
 * Roles granted through collaboration (not ownership), keyed by campaign id.
 * User-level access takes priority over brand-level access. Brand-level access only applies
 * to admins of the collaborating brand (same rule as events, see eventAccess.ts).
 */
export const getCollaboratorRoles = async (
  user: any,
  campaignId?: number,
): Promise<Map<number, 'manager' | 'viewer'>> => {
  const scope = campaignId !== undefined ? { campaign_id: campaignId } : {};
  const roles = new Map<number, 'manager' | 'viewer'>();

  if (user.is_admin) {
    const brandRows = await PressCampaignBrandCollaboration.findAll({
      where: { ...scope, brand_id: user.brand_id, status: 'Accepted' },
    });
    for (const row of brandRows) roles.set(row.campaign_id, row.role);
  }

  const userRows = await PressCampaignAccess.findAll({
    where: { ...scope, user_id: user.id, status: 'Accepted' },
  });
  for (const row of userRows) roles.set(row.campaign_id, row.role);

  return roles;
};

/**
 * Guards /:id campaign routes. On success sets:
 *  - req.campaignRole:    the caller's effective role
 *  - req.campaignBrandId: the brand that OWNS the campaign. Handlers must use this instead of
 *    req.user.brand_id for lookups, storage limits and S3 keys.
 */
export const requirePressCampaignRole = (minRole: PressCampaignRole) =>
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const rawId = req.params.id as string;
      if (!/^\d+$/.test(rawId)) return res.status(400).json({ error: 'Invalid campaign ID' });
      const campaignId = parseInt(rawId, 10);

      const campaign = await PressCampaign.findByPk(campaignId, { attributes: ['id', 'brand_id'] });
      let role: PressCampaignRole | undefined;
      if (campaign) {
        role = req.user.is_admin && campaign.brand_id === req.user.brand_id
          ? 'owner'
          : (await getCollaboratorRoles(req.user, campaignId)).get(campaignId);
      }

      // 404 (not 403) so campaign IDs of other brands can't be probed
      if (!campaign || !role) return res.status(404).json({ error: 'Press campaign not found' });
      if (ROLE_RANK[role] < ROLE_RANK[minRole]) {
        return res.status(403).json({ error: 'You do not have permission to do this on this campaign' });
      }

      (req as any).campaignRole = role;
      (req as any).campaignBrandId = campaign.brand_id;
      next();
    } catch (error) {
      console.error('Error resolving press campaign access:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  };
