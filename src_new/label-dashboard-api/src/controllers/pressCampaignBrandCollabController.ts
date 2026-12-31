import { Request, Response } from 'express';
import { Op } from 'sequelize';
import crypto from 'crypto';
import { PressCampaignBrandCollaboration, PressCampaign, Brand, User } from '../models';
import { sendBrandedEmail } from '../utils/emailService';
import { createNotificationsForUsers } from '../utils/notificationService';
import { findBrandFrontendUrl } from '../utils/brandUtils';

// The ticketing organizer app has no invite page or section for this feature, so its brands can't be invited
const isTicketingBrand = (brand: any): boolean => {
  const ticketingParentId = parseInt(process.env.TICKETING_PARENT_BRAND_ID || '0', 10);
  return ticketingParentId > 0 && brand.parent_brand === ticketingParentId;
};

interface AuthRequest extends Request {
  user?: any;
}

export const listBrandCollaborators = async (req: AuthRequest, res: Response) => {
  try {
    const campaignId = parseInt(req.params.id as string, 10);

    const campaign = await PressCampaign.findOne({ where: { id: campaignId, brand_id: req.user.brand_id } });
    if (!campaign) return res.status(404).json({ error: 'Press campaign not found' });

    const collabs = await PressCampaignBrandCollaboration.findAll({
      where: { campaign_id: campaignId },
      attributes: { exclude: ['invite_hash'] },
      include: [{ model: Brand, as: 'brand', attributes: ['id', 'brand_name', 'logo_url', 'brand_color'] }],
      order: [['createdAt', 'ASC']],
    });

    res.json({ brandCollaborators: collabs });
  } catch (error) {
    console.error('pressCampaignBrandCollab.listBrandCollaborators error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const inviteBrandCollaborator = async (req: AuthRequest, res: Response) => {
  try {
    const campaignId = parseInt(req.params.id as string, 10);
    const { brand_id: brand_id_raw, role } = req.body;
    const brand_id = parseInt(brand_id_raw as string, 10);

    if (!brand_id_raw || !role) {
      return res.status(400).json({ error: 'brand_id and role are required' });
    }
    if (isNaN(brand_id)) {
      return res.status(400).json({ error: 'Invalid brand_id' });
    }
    if (role !== 'viewer' && role !== 'manager') {
      return res.status(400).json({ error: 'Role must be viewer or manager' });
    }
    if (brand_id === req.user.brand_id) {
      return res.status(400).json({ error: 'Cannot invite your own brand' });
    }

    const campaign = await PressCampaign.findOne({ where: { id: campaignId, brand_id: req.user.brand_id } });
    if (!campaign) return res.status(404).json({ error: 'Press campaign not found' });

    const targetBrand = await Brand.findByPk(brand_id);
    if (!targetBrand) return res.status(404).json({ error: 'Brand not found' });
    if (isTicketingBrand(targetBrand)) {
      return res.status(400).json({ error: 'This brand cannot be invited as a collaborator here' });
    }

    const frontendUrl = await findBrandFrontendUrl(brand_id);
    if (!frontendUrl) {
      return res.status(400).json({ error: "This brand doesn't have a domain yet, so it can't be invited." });
    }

    const inviteHash = crypto.randomBytes(32).toString('hex');

    const [, created] = await PressCampaignBrandCollaboration.findOrCreate({
      where: { campaign_id: campaignId, brand_id },
      defaults: { role, status: 'Pending', invite_hash: inviteHash },
    });

    if (!created) {
      return res.status(409).json({ error: 'This brand is already a collaborator or has a pending invite' });
    }

    const ownerBrand = await Brand.findByPk(req.user.brand_id);
    const roleLabel = role === 'manager' ? 'Manager' : 'Viewer';

    let emailSent = false;
    const adminUsers = await User.findAll({
      where: { brand_id, is_admin: true },
      attributes: ['id', 'email_address'],
    });

    if (adminUsers.length > 0) {
      const inviteUrl = `${frontendUrl}/press-campaign-brand-collab-invite?hash=${inviteHash}`;

      const adminEmails = adminUsers.map((u: any) => u.email_address).filter(Boolean);
      if (adminEmails.length > 0) {
        emailSent = await sendBrandedEmail(adminEmails, 'event_brand_collab_invite_email', {
          item_type: 'press campaign',
          event_title: campaign.title,
          role_label: roleLabel,
          inviting_brand_name: ownerBrand?.brand_name || '',
          url: inviteUrl,
          brand_color: ownerBrand?.brand_color || '#1595e7',
          logo: ownerBrand?.logo_url || '',
          brand_name: ownerBrand?.brand_name || '',
        }, req.user.brand_id);
      }

      const adminIds = adminUsers.map((u: any) => u.id as number);
      createNotificationsForUsers(
        adminIds,
        brand_id,
        'press_campaign_brand_collab_invite',
        `${ownerBrand?.brand_name || 'A brand'} invited you to collaborate on "${campaign.title}"`,
        `You've been invited as a ${roleLabel}. Click to accept.`,
        `/press-campaign-brand-collab-invite?hash=${inviteHash}`
      ).catch(() => {});
    }

    res.status(201).json({ message: emailSent ? 'Brand collaboration invite sent successfully' : 'Invite saved, but the email could not be delivered', email_sent: emailSent });
  } catch (error) {
    console.error('pressCampaignBrandCollab.inviteBrandCollaborator error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const revokeBrandCollaborator = async (req: AuthRequest, res: Response) => {
  try {
    const campaignId = parseInt(req.params.id as string, 10);
    const { brand_id: brand_id_raw } = req.body;
    const brand_id = parseInt(brand_id_raw as string, 10);

    if (!brand_id_raw) return res.status(400).json({ error: 'brand_id is required' });
    if (isNaN(brand_id)) return res.status(400).json({ error: 'Invalid brand_id' });

    const campaign = await PressCampaign.findByPk(campaignId);
    if (!campaign) return res.status(404).json({ error: 'Press campaign not found' });

    const isSelfRemoval = req.user.brand_id === brand_id;
    const isOwner = campaign.brand_id === req.user.brand_id;

    if (!isSelfRemoval && !isOwner) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    if (isSelfRemoval && !req.user.is_admin) {
      return res.status(403).json({ error: 'Only brand admins can leave a collaboration' });
    }

    if (isSelfRemoval && campaign.brand_id === brand_id) {
      return res.status(400).json({ error: 'Campaign owner cannot remove themselves as collaborator' });
    }

    const collab = await PressCampaignBrandCollaboration.findOne({ where: { campaign_id: campaignId, brand_id } });
    if (!collab) return res.status(404).json({ error: 'Brand collaborator not found' });

    await collab.destroy();

    res.json({ message: 'Brand collaborator removed' });
  } catch (error) {
    console.error('pressCampaignBrandCollab.revokeBrandCollaborator error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const getBrandCollabInviteInfo = async (req: Request, res: Response) => {
  try {
    const hash = req.query.hash as string;
    if (!hash) return res.status(400).json({ error: 'Invite hash is required' });

    const collab = await PressCampaignBrandCollaboration.findOne({
      where: { invite_hash: hash },
      include: [
        { model: PressCampaign, as: 'campaign', attributes: ['id', 'title', 'brand_id'] },
        { model: Brand, as: 'brand', attributes: ['id', 'brand_name', 'logo_url', 'brand_color'] },
      ],
    });

    if (!collab) return res.status(404).json({ error: 'Invalid or expired invitation' });

    const campaign = (collab as any).campaign;
    const ownerBrand = campaign
      ? await Brand.findByPk(campaign.brand_id, { attributes: ['brand_name', 'logo_url', 'brand_color'] })
      : null;

    res.json({
      role: collab.role,
      status: collab.status,
      campaign_title: campaign?.title,
      collaborator_brand_name: (collab as any).brand?.brand_name,
      owner_brand_name: ownerBrand?.brand_name,
      owner_brand_logo: ownerBrand?.logo_url,
      owner_brand_color: ownerBrand?.brand_color,
    });
  } catch (error) {
    console.error('pressCampaignBrandCollab.getBrandCollabInviteInfo error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const acceptBrandCollabInvite = async (req: AuthRequest, res: Response) => {
  try {
    const { hash } = req.body;
    if (!hash) return res.status(400).json({ error: 'Invite hash is required' });

    const collab = await PressCampaignBrandCollaboration.findOne({
      where: { invite_hash: hash },
      include: [{ model: PressCampaign, as: 'campaign', attributes: ['id', 'title', 'brand_id'] }],
    });

    if (!collab) return res.status(404).json({ error: 'Invalid or expired invitation' });
    if (collab.status === 'Accepted') return res.status(409).json({ error: 'Invitation already accepted' });

    if (req.user.brand_id !== collab.brand_id) {
      return res.status(403).json({ error: 'You do not belong to the invited brand' });
    }

    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Only brand admins can accept collaboration invites' });
    }

    await collab.update({ status: 'Accepted', invite_hash: null });

    const campaign = (collab as any).campaign;
    res.json({
      message: 'Collaboration accepted',
      campaign_id: collab.campaign_id,
      campaign_title: campaign?.title,
      role: collab.role,
    });
  } catch (error) {
    console.error('pressCampaignBrandCollab.acceptBrandCollabInvite error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const searchBrands = async (req: AuthRequest, res: Response) => {
  try {
    const campaignId = parseInt(req.params.id as string, 10);
    const q = (req.query.q as string || '').trim();

    if (!q || q.length < 2) {
      return res.json({ brands: [] });
    }

    const campaign = await PressCampaign.findOne({ where: { id: campaignId, brand_id: req.user.brand_id }, attributes: ['id'] });
    if (!campaign) return res.status(404).json({ error: 'Press campaign not found' });

    const existingCollabs = await PressCampaignBrandCollaboration.findAll({
      where: { campaign_id: campaignId },
      attributes: ['brand_id'],
    });
    const excludedIds = [
      req.user.brand_id,
      ...existingCollabs.map((c: any) => c.brand_id),
    ];

    const ticketingParentId = parseInt(process.env.TICKETING_PARENT_BRAND_ID || '0', 10);
    const brands = await Brand.findAll({
      where: {
        id: { [Op.notIn]: excludedIds },
        brand_name: { [Op.iLike]: `%${q}%` },
        ...(ticketingParentId > 0 && {
          parent_brand: { [Op.or]: [{ [Op.is]: null }, { [Op.ne]: ticketingParentId }] },
        }),
      },
      attributes: ['id', 'brand_name', 'logo_url'],
      limit: 10,
    });

    res.json({ brands });
  } catch (error) {
    console.error('pressCampaignBrandCollab.searchBrands error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const resendBrandCollabInvite = async (req: AuthRequest, res: Response) => {
  try {
    const campaignId = parseInt(req.params.id as string, 10);
    const { brand_id: brand_id_raw } = req.body;
    const brand_id = parseInt(brand_id_raw as string, 10);

    if (!brand_id_raw) return res.status(400).json({ error: 'brand_id is required' });
    if (isNaN(brand_id)) return res.status(400).json({ error: 'Invalid brand_id' });

    const campaign = await PressCampaign.findOne({ where: { id: campaignId, brand_id: req.user.brand_id } });
    if (!campaign) return res.status(404).json({ error: 'Press campaign not found' });

    const collab = await PressCampaignBrandCollaboration.findOne({ where: { campaign_id: campaignId, brand_id } });
    if (!collab) return res.status(404).json({ error: 'Brand collaborator not found' });
    if (collab.status === 'Accepted') return res.status(400).json({ error: 'Invite already accepted' });

    const frontendUrl = await findBrandFrontendUrl(brand_id);
    if (!frontendUrl) {
      return res.status(400).json({ error: "This brand doesn't have a domain yet, so it can't be invited." });
    }

    const inviteHash = crypto.randomBytes(32).toString('hex');
    await collab.update({ invite_hash: inviteHash, status: 'Pending' });

    const ownerBrand = await Brand.findByPk(req.user.brand_id);
    const roleLabel = collab.role === 'manager' ? 'Manager' : 'Viewer';

    let emailSent = false;
    const adminUsers = await User.findAll({
      where: { brand_id, is_admin: true },
      attributes: ['id', 'email_address'],
    });

    if (adminUsers.length > 0) {
      const inviteUrl = `${frontendUrl}/press-campaign-brand-collab-invite?hash=${inviteHash}`;

      const adminEmails = adminUsers.map((u: any) => u.email_address).filter(Boolean);
      if (adminEmails.length > 0) {
        emailSent = await sendBrandedEmail(adminEmails, 'event_brand_collab_invite_email', {
          item_type: 'press campaign',
          event_title: campaign.title,
          role_label: roleLabel,
          inviting_brand_name: ownerBrand?.brand_name || '',
          url: inviteUrl,
          brand_color: ownerBrand?.brand_color || '#1595e7',
          logo: ownerBrand?.logo_url || '',
          brand_name: ownerBrand?.brand_name || '',
        }, req.user.brand_id);
      }

      const adminIds = adminUsers.map((u: any) => u.id as number);
      createNotificationsForUsers(
        adminIds,
        brand_id,
        'press_campaign_brand_collab_invite',
        `${ownerBrand?.brand_name || 'A brand'} invited you to collaborate on "${campaign.title}"`,
        `You've been invited as a ${roleLabel}. Click to accept.`,
        `/press-campaign-brand-collab-invite?hash=${inviteHash}`
      ).catch(() => {});
    }

    res.json({ message: emailSent ? 'Brand invite resent successfully' : 'Invite renewed, but the email could not be delivered', email_sent: emailSent });
  } catch (error) {
    console.error('pressCampaignBrandCollab.resendBrandCollabInvite error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const updateBrandCollabRole = async (req: AuthRequest, res: Response) => {
  try {
    const campaignId = parseInt(req.params.id as string, 10);
    const { brand_id: brand_id_raw, role } = req.body;
    const brand_id = parseInt(brand_id_raw as string, 10);

    if (!brand_id_raw || !role) return res.status(400).json({ error: 'brand_id and role are required' });
    if (isNaN(brand_id)) return res.status(400).json({ error: 'Invalid brand_id' });
    if (role !== 'viewer' && role !== 'manager') return res.status(400).json({ error: 'Role must be viewer or manager' });

    const campaign = await PressCampaign.findOne({ where: { id: campaignId, brand_id: req.user.brand_id } });
    if (!campaign) return res.status(404).json({ error: 'Press campaign not found' });

    const collab = await PressCampaignBrandCollaboration.findOne({ where: { campaign_id: campaignId, brand_id } });
    if (!collab) return res.status(404).json({ error: 'Brand collaborator not found' });

    await collab.update({ role });

    res.json({ message: 'Role updated successfully' });
  } catch (error) {
    console.error('pressCampaignBrandCollab.updateBrandCollabRole error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};
