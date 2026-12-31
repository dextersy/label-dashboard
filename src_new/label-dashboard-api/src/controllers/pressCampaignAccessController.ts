import { Request, Response } from 'express';
import { Op } from 'sequelize';
import crypto from 'crypto';
import { PressCampaignAccess, PressCampaign, User, Brand } from '../models';
import { sendBrandedEmail } from '../utils/emailService';
import { createNotification } from '../utils/notificationService';
import { findBrandFrontendUrl } from '../utils/brandUtils';
import { findBrandUserByEmail, removePlaceholderUser } from '../utils/collaboratorUtils';
import { isAccountSetUp, hashPassword, validatePassword } from '../utils/passwordUtils';
import jwt from 'jsonwebtoken';

interface AuthRequest extends Request {
  user?: any;
}

export const listCollaborators = async (req: AuthRequest, res: Response) => {
  try {
    const campaignId = parseInt(req.params.id as string, 10);

    const campaign = await PressCampaign.findOne({ where: { id: campaignId, brand_id: req.user.brand_id } });
    if (!campaign) return res.status(404).json({ error: 'Press campaign not found' });

    const collaborators = await PressCampaignAccess.findAll({
      where: { campaign_id: campaignId },
      attributes: { exclude: ['invite_hash'] }, // a live hash can be exchanged for the invitee's session
      include: [{ model: User, as: 'user', attributes: ['id', 'first_name', 'last_name', 'email_address'] }],
      order: [['createdAt', 'ASC']],
    });

    res.json({ collaborators });
  } catch (error) {
    console.error('pressCampaignAccess.listCollaborators error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const inviteCollaborator = async (req: AuthRequest, res: Response) => {
  try {
    const campaignId = parseInt(req.params.id as string, 10);
    const { role } = req.body;
    const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';

    if (!email || !role) {
      return res.status(400).json({ error: 'Email and role are required' });
    }
    if (role !== 'viewer' && role !== 'manager') {
      return res.status(400).json({ error: 'Role must be viewer or manager' });
    }

    const campaign = await PressCampaign.findOne({ where: { id: campaignId, brand_id: req.user.brand_id } });
    if (!campaign) return res.status(404).json({ error: 'Press campaign not found' });

    let user = await findBrandUserByEmail(email, req.user.brand_id);

    const existing = await PressCampaignAccess.findOne({
      where: { campaign_id: campaignId, [Op.or]: [{ invite_email: email }, ...(user ? [{ user_id: user.id }] : [])] },
    });
    if (existing) {
      return res.status(409).json({ error: 'An invite already exists for this email and campaign' });
    }

    const frontendUrl = await findBrandFrontendUrl(req.user.brand_id);
    if (!frontendUrl) {
      return res.status(400).json({ error: "Your label doesn't have a domain yet. Connect one before sending invites." });
    }

    const inviteHash = crypto.randomBytes(32).toString('hex');

    if (!user) {
      user = await User.create({
        email_address: email,
        brand_id: req.user.brand_id,
        is_admin: false,
      });
    }

    const brand = await Brand.findByPk(req.user.brand_id);
    const roleLabel = role === 'manager' ? 'Manager' : 'Viewer';

    await PressCampaignAccess.create({
      campaign_id: campaignId,
      user_id: user.id as number,
      invite_email: email,
      role,
      status: 'Invited',
      invite_hash: inviteHash,
    });

    createNotification(
      user.id as number,
      req.user.brand_id,
      'press_campaign_invite',
      `You've been invited to "${campaign.title}"`,
      `You have been invited as a ${roleLabel}. Click to accept.`,
      `/press-campaign-invite?hash=${inviteHash}`
    ).catch(() => {});

    const inviteUrl = `${frontendUrl}/press-campaign-invite?hash=${inviteHash}`;

    const emailSent = await sendBrandedEmail([email], 'event_invite_email', {
      item_type: 'press campaign',
      event_title: campaign.title,
      role_label: roleLabel,
      url: inviteUrl,
      brand_color: brand?.brand_color || '#1595e7',
      logo: brand?.logo_url || '',
      brand_name: brand?.brand_name || '',
    }, req.user.brand_id);

    res.status(201).json({ message: emailSent ? 'Invitation sent successfully' : 'Invitation saved, but the email could not be delivered', email_sent: emailSent });
  } catch (error) {
    console.error('pressCampaignAccess.inviteCollaborator error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const revokeCollaborator = async (req: AuthRequest, res: Response) => {
  try {
    const campaignId = parseInt(req.params.id as string, 10);
    const { user_id } = req.body;

    if (!user_id) return res.status(400).json({ error: 'user_id is required' });

    const campaign = await PressCampaign.findOne({ where: { id: campaignId, brand_id: req.user.brand_id } });
    if (!campaign) return res.status(404).json({ error: 'Press campaign not found' });

    const access = await PressCampaignAccess.findOne({
      where: { campaign_id: campaignId, user_id },
      include: [{ model: User, as: 'user' }],
    });
    if (!access) return res.status(404).json({ error: 'Collaborator not found' });

    await access.destroy();

    await removePlaceholderUser((access as any).user);

    res.json({ message: 'Collaborator removed' });
  } catch (error) {
    console.error('pressCampaignAccess.revokeCollaborator error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const acceptInvite = async (req: Request, res: Response) => {
  try {
    const { hash } = req.body;
    if (!hash) return res.status(400).json({ error: 'Invite hash is required' });

    const access = await PressCampaignAccess.findOne({
      where: { invite_hash: hash },
      include: [
        { model: PressCampaign, as: 'campaign', attributes: ['id', 'title', 'brand_id'] },
        { model: User, as: 'user' },
      ],
    });

    if (!access) return res.status(404).json({ error: 'Invalid or expired invitation' });
    if (access.status === 'Accepted') return res.status(409).json({ error: 'Invitation already accepted' });

    const user = (access as any).user;

    if (!user || !isAccountSetUp(user)) {
      return res.json({
        action: 'create_account',
        campaign_title: (access as any).campaign?.title,
        role: access.role,
      });
    }

    await access.update({ status: 'Accepted', invite_hash: null });

    if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET environment variable is required');

    const token = jwt.sign(
      { userId: user.id, username: user.username, brandId: user.brand_id },
      process.env.JWT_SECRET,
      { expiresIn: '24h' }
    );

    return res.json({
      action: 'accepted',
      campaign_id: access.campaign_id,
      role: access.role,
      token,
      user: {
        id: user.id,
        username: user.username,
        email_address: user.email_address,
        first_name: user.first_name,
        last_name: user.last_name,
        is_admin: user.is_admin,
        brand_id: user.brand_id,
      },
    });
  } catch (error) {
    console.error('pressCampaignAccess.acceptInvite error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const setupInviteProfile = async (req: Request, res: Response) => {
  try {
    const { invite_hash, first_name, last_name, username, password } = req.body;

    if (!invite_hash || !first_name || !last_name || !password) {
      return res.status(400).json({ error: 'invite_hash, first_name, last_name, and password are required' });
    }

    const access = await PressCampaignAccess.findOne({
      where: { invite_hash },
      include: [
        { model: PressCampaign, as: 'campaign', attributes: ['id', 'title', 'brand_id'] },
        { model: User, as: 'user' },
      ],
    });

    if (!access || !(access as any).user) {
      return res.status(400).json({ error: 'Invalid or expired invitation' });
    }
    if (access.status === 'Accepted') {
      return res.status(409).json({ error: 'Invitation already accepted' });
    }

    const user = (access as any).user;

    // This endpoint is only for placeholder accounts. Never let an invite link reset a real account's password.
    if (isAccountSetUp(user)) {
      return res.status(400).json({ error: 'This account is already set up. Open the invitation link again to accept it.' });
    }

    if (username && username.trim() !== '') {
      const usernamePattern = /^[a-zA-Z0-9_-]{3,30}$/;
      if (!usernamePattern.test(username.trim())) {
        return res.status(400).json({ errors: { username: 'Username must be 3-30 characters and contain only letters, numbers, underscores, and hyphens' } });
      }
      const takenBy = await User.findOne({ where: { username: username.trim(), brand_id: user.brand_id } });
      if (takenBy && (takenBy as any).id !== user.id) {
        return res.status(400).json({ errors: { username: 'Sorry, this username is already in use. Please choose another' } });
      }
    }

    const validation = validatePassword(password);
    if (!validation.isValid) {
      return res.status(400).json({ error: 'Password does not meet security requirements', details: validation.errors });
    }

    const passwordHash = await hashPassword(password);

    await user.update({
      first_name: first_name.trim(),
      last_name: last_name.trim(),
      username: username?.trim() || user.username,
      password_hash: passwordHash,
    });
    await user.reload();

    await access.update({ status: 'Accepted', invite_hash: null });

    if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET environment variable is required');

    const token = jwt.sign(
      { userId: user.id, username: user.username, brandId: user.brand_id },
      process.env.JWT_SECRET,
      { expiresIn: '24h' }
    );

    return res.json({
      token,
      user: {
        id: user.id,
        username: user.username,
        email_address: user.email_address,
        first_name: user.first_name,
        last_name: user.last_name,
        is_admin: user.is_admin,
        brand_id: user.brand_id,
      },
    });
  } catch (error) {
    console.error('pressCampaignAccess.setupInviteProfile error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const resendCollaboratorInvite = async (req: AuthRequest, res: Response) => {
  try {
    const campaignId = parseInt(req.params.id as string, 10);
    const { user_id } = req.body;

    if (!user_id) return res.status(400).json({ error: 'user_id is required' });

    const campaign = await PressCampaign.findOne({ where: { id: campaignId, brand_id: req.user.brand_id } });
    if (!campaign) return res.status(404).json({ error: 'Press campaign not found' });

    const access = await PressCampaignAccess.findOne({
      where: { campaign_id: campaignId, user_id },
      include: [{ model: User, as: 'user' }],
    });
    if (!access) return res.status(404).json({ error: 'Collaborator not found' });
    if (access.status === 'Accepted') return res.status(400).json({ error: 'Invite already accepted' });

    const frontendUrl = await findBrandFrontendUrl(req.user.brand_id);
    if (!frontendUrl) {
      return res.status(400).json({ error: "Your label doesn't have a domain yet. Connect one before sending invites." });
    }

    const inviteHash = crypto.randomBytes(32).toString('hex');
    await access.update({ invite_hash: inviteHash, status: 'Invited' });

    const brand = await Brand.findByPk(req.user.brand_id);
    const roleLabel = access.role === 'manager' ? 'Manager' : 'Viewer';
    const inviteUrl = `${frontendUrl}/press-campaign-invite?hash=${inviteHash}`;

    const emailSent = await sendBrandedEmail([access.invite_email], 'event_invite_email', {
      item_type: 'press campaign',
      event_title: campaign.title,
      role_label: roleLabel,
      url: inviteUrl,
      brand_color: brand?.brand_color || '#1595e7',
      logo: brand?.logo_url || '',
      brand_name: brand?.brand_name || '',
    }, req.user.brand_id);

    createNotification(
      user_id,
      req.user.brand_id,
      'press_campaign_invite',
      `You've been invited to "${campaign.title}"`,
      `You have been invited as a ${roleLabel}. Click to accept.`,
      `/press-campaign-invite?hash=${inviteHash}`
    ).catch(() => {});

    res.json({ message: emailSent ? 'Invite resent successfully' : 'Invite renewed, but the email could not be delivered', email_sent: emailSent });
  } catch (error) {
    console.error('pressCampaignAccess.resendCollaboratorInvite error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const updateCollaboratorRole = async (req: AuthRequest, res: Response) => {
  try {
    const campaignId = parseInt(req.params.id as string, 10);
    const { user_id, role } = req.body;

    if (!user_id || !role) return res.status(400).json({ error: 'user_id and role are required' });
    if (role !== 'viewer' && role !== 'manager') return res.status(400).json({ error: 'Role must be viewer or manager' });

    const campaign = await PressCampaign.findOne({ where: { id: campaignId, brand_id: req.user.brand_id } });
    if (!campaign) return res.status(404).json({ error: 'Press campaign not found' });

    const access = await PressCampaignAccess.findOne({ where: { campaign_id: campaignId, user_id } });
    if (!access) return res.status(404).json({ error: 'Collaborator not found' });

    await access.update({ role });

    res.json({ message: 'Role updated successfully' });
  } catch (error) {
    console.error('pressCampaignAccess.updateCollaboratorRole error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const leaveCampaign = async (req: AuthRequest, res: Response) => {
  try {
    const campaignId = parseInt(req.params.id as string, 10);
    if (isNaN(campaignId)) return res.status(400).json({ error: 'Invalid campaign ID' });

    const access = await PressCampaignAccess.findOne({ where: { campaign_id: campaignId, user_id: req.user.id, status: 'Accepted' } });
    if (!access) return res.status(404).json({ error: 'No access record found for this campaign' });

    await access.destroy();
    res.json({ message: 'You have left the campaign.' });
  } catch (error) {
    console.error('pressCampaignAccess.leaveCampaign error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const getInviteInfo = async (req: Request, res: Response) => {
  try {
    const hash = req.query.hash as string;
    if (!hash) return res.status(400).json({ error: 'Invite hash is required' });

    const access = await PressCampaignAccess.findOne({
      where: { invite_hash: hash },
      include: [
        { model: PressCampaign, as: 'campaign', attributes: ['id', 'title', 'brand_id'] },
      ],
    });

    if (!access) return res.status(404).json({ error: 'Invalid or expired invitation' });

    const campaign = (access as any).campaign;
    const brand = campaign ? await Brand.findByPk(campaign.brand_id, { attributes: ['brand_name', 'logo_url', 'brand_color'] }) : null;

    res.json({
      role: access.role,
      status: access.status,
      campaign_title: campaign?.title,
      brand_name: brand?.brand_name,
      brand_logo: brand?.logo_url,
      brand_color: brand?.brand_color,
    });
  } catch (error) {
    console.error('pressCampaignAccess.getInviteInfo error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};
