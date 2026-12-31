import { Request, Response } from 'express';
import { Op, literal } from 'sequelize';
import { Artist, Brand, Release, Payment, Royalty, ArtistImage, ArtistDocument, ArtistAccess, User, ReleaseArtist, PaymentMethod, Earning, RecuperableExpense, Song, SongAuthor, SongComposer, SongCollaborator, Product } from '../models';
import { sendTeamInviteEmail, sendArtistUpdateNotifications, sendBrandedEmail, sendPaymentMethodNotification, sendPayoutPointNotification } from '../utils/emailService';
import { createNotification, createNotificationsForUsers, getArtistTeamAndAdminUserIds, getArtistTeamUserIds } from '../utils/notificationService';
import { findBrandFrontendUrl, getBrandFrontendUrl } from '../utils/brandUtils';
import { generateSecureToken } from '../utils/tokenUtils';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { promisify } from 'util';
import { uploadToS3, deleteFromS3 } from '../utils/s3Service';
import crypto from 'crypto';
import { sequelize } from '../config/database';
import { getEffectiveLimitsForBrand, checkStorageLimitForBrand } from '../services/subscriptionService';
import { isArtistLocked, getLockedArtistIds, getLockedArtistIdsForBrands } from '../utils/artistUtils';

const unlinkAsync = promisify(fs.unlink);
import { canAccessArtist } from '../utils/artistAccess';

interface AuthRequest extends Request {
  user?: any;
}

// Helper function to check if user has access to an artist
type WriteAccessResult =
  | { status: 'ok'; artist: Artist }
  | { status: 'not_found' }
  | { status: 'forbidden'; reason: string };

/** Write-path access check. Blocks locked artists for non-admins. Do NOT use for read endpoints. */
const checkArtistWriteAccess = async (artistId: number, userId: number, brandId: number, isAdmin: boolean, allowedBrandIds?: number[]): Promise<WriteAccessResult> => {
  const brandWhere = allowedBrandIds && allowedBrandIds.length > 1
    ? { [Op.in]: allowedBrandIds }
    : brandId;
  const artist = await Artist.findOne({
    where: {
      id: artistId,
      brand_id: brandWhere
    }
  });

  if (!artist) {
    return { status: 'not_found' };
  }

  if (!isAdmin) {
    if (artist.status !== 'Active') {
      return { status: 'not_found' };
    }

    if (await isArtistLocked(artist, artist.brand_id)) {
      return { status: 'forbidden', reason: 'This artist is locked due to plan limits and cannot be modified' };
    }

    const hasAccess = await ArtistAccess.findOne({
      where: {
        artist_id: artistId,
        user_id: userId,
        status: 'Accepted'
      }
    });

    if (!hasAccess) {
      return { status: 'not_found' };
    }
  }

  return { status: 'ok', artist };
};

export const getArtists = async (req: AuthRequest, res: Response) => {
  try {
    let artists;

    if (req.user.is_admin) {
      // Admin can see all artists in the brand and any direct child brands
      const childBrands = await Brand.findAll({ where: { parent_brand: req.user.brand_id }, attributes: ['id'] });
      const allBrandIds = [req.user.brand_id, ...childBrands.map((b: any) => b.id)];

      const [rawArtists, lockedByBrand] = await Promise.all([
        Artist.findAll({
          where: { brand_id: { [Op.in]: allBrandIds } },
          include: [
            { model: Brand, as: 'brand' },
            { model: ArtistImage, as: 'images' },
            { model: ArtistImage, as: 'profilePhotoImage' }
          ],
          order: [[literal(`CASE WHEN "Artist"."status" = 'Active' THEN 0 ELSE 1 END`), 'ASC'], ['name', 'ASC']]
        }),
        getLockedArtistIdsForBrands(allBrandIds),
      ]);

      artists = rawArtists.map((artist: any) => ({
        ...artist.toJSON(),
        locked: lockedByBrand.get(artist.brand_id)?.has(artist.id) ?? false,
      }));
    } else {
      // Non-admin users can only see active artists they have access to,
      // excluding any that are over the brand's plan limit.
      // "Within limit" is defined the same way the admin frontend does it:
      // the first `limit_artists` active artists ordered by name brand-wide.
      const [artistAccess, lockedIds] = await Promise.all([
        ArtistAccess.findAll({
          where: { user_id: req.user.id, status: 'Accepted' },
          include: [
            {
              model: Artist,
              as: 'artist',
              where: { brand_id: req.user.brand_id, status: 'Active' },
              include: [
                { model: Brand, as: 'brand' },
                { model: ArtistImage, as: 'images' },
                { model: ArtistImage, as: 'profilePhotoImage' }
              ]
            }
          ],
          order: [[{ model: Artist, as: 'artist' }, 'name', 'ASC']]
        }),
        getLockedArtistIds(req.user.brand_id),
      ]);

      // Include locked artists as read-only — non-admins can still view them.
      artists = artistAccess
        .map(access => ({ ...(access.artist as any).toJSON(), locked: lockedIds.has((access.artist as any).id) }));
    }

    res.json({ 
      artists,
      isAdmin: req.user.is_admin || false 
    });
  } catch (error) {
    console.error('Get artists error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const getArtist = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const artistId = parseInt(id as string, 10);
    
    if (isNaN(artistId)) {
      return res.status(400).json({ error: 'Invalid artist ID' });
    }

    // Build allowed brand IDs: user's brand + child brands (for admins)
    const childBrandsForGet = req.user.is_admin
      ? await Brand.findAll({ where: { parent_brand: req.user.brand_id }, attributes: ['id'] })
      : [];
    const allowedBrandIds = [req.user.brand_id, ...childBrandsForGet.map((b: any) => b.id)];

    // First check if artist exists and belongs to allowed brands
    const artist = await Artist.findOne({
      where: {
        id: artistId,
        brand_id: { [Op.in]: allowedBrandIds }
      },
      include: [
        { model: Brand, as: 'brand' },
        { model: Release, as: 'releases' },
        { model: Payment, as: 'payments' },
        { model: Royalty, as: 'royalties' },
        { model: ArtistImage, as: 'images' },
        { model: ArtistDocument, as: 'documents' },
        { model: ArtistImage, as: 'profilePhotoImage' }
      ]
    });

    if (!artist) {
      return res.status(404).json({ error: 'Artist not found' });
    }

    // For non-admin users, check if they have access to this artist
    if (!req.user.is_admin) {
      if (artist.status !== 'Active') {
        return res.status(404).json({ error: 'Artist not found' });
      }

      const hasAccess = await ArtistAccess.findOne({
        where: {
          artist_id: artistId,
          user_id: req.user.id,
          status: 'Accepted' // SECURITY: Only accepted users can access artist data
        }
      });

      if (!hasAccess) {
        return res.status(403).json({ error: 'Access denied to this artist' });
      }
    }

    const locked = await isArtistLocked(artist, artist.brand_id);
    const artistJson = artist.toJSON() as any;
    if (!(await canAccessArtist(req.user, artistId, 'can_view_payments'))) artistJson.payments = [];
    if (!(await canAccessArtist(req.user, artistId, 'can_view_royalties'))) artistJson.royalties = [];
    res.json({ artist: artistJson, locked });
  } catch (error) {
    console.error('Get artist error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const createArtist = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const {
      name,
      facebook_handle,
      instagram_handle,
      twitter_handle,
      tiktok_handle,
      bio,
      website_page_url,
      band_members,
      youtube_channel,
      payout_point
    } = req.body;

    if (!name) {
      return res.status(400).json({ error: 'Artist name is required' });
    }

    // Enforce plan artist limit
    const limits = await getEffectiveLimitsForBrand(req.user.brand_id);
    if (limits && limits.limit_artists !== null) {
      const artistCount = await Artist.count({ where: { brand_id: req.user.brand_id, status: 'Active' } });
      if (artistCount >= limits.limit_artists) {
        return res.status(402).json({ error: 'LIMIT_REACHED', limit_type: 'artists', limit: limits.limit_artists });
      }
    }

    // Handle profile photo upload if provided
    let profilePhotoUrl = null;
    let profilePhotoFileSize: number | undefined;
    if (req.file) {
      // Check storage limit before uploading
      const storageCheck = await checkStorageLimitForBrand(req.user.brand_id, req.file.size);
      if (!storageCheck.allowed) {
        return res.status(402).json({ error: 'LIMIT_REACHED', limit_type: 'storage' });
      }

      // Generate unique filename for S3
      const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
      const extension = path.extname(req.file.originalname);
      const fileName = `artist-profile-new-${uniqueSuffix}${extension}`;

      try {
        // Upload to S3
        const result = await uploadToS3({
          Bucket: process.env.S3_BUCKET!,
          Key: fileName,
          Body: req.file.buffer,
          ContentType: req.file.mimetype
        });

        // Store the S3 URL temporarily for gallery entry creation after artist creation
        profilePhotoUrl = result.Location;
        profilePhotoFileSize = req.file.size;
      } catch (uploadError) {
        console.error('Error uploading profile photo:', uploadError);
        // Continue creating artist without photo
      }
    }

    const artist = await Artist.create({
      name,
      facebook_handle,
      instagram_handle,
      twitter_handle,
      tiktok_handle,
      bio,
      website_page_url,
      band_members,
      youtube_channel,
      payout_point: payout_point || 1000,
      profile_photo: profilePhotoUrl,
      brand_id: req.user.brand_id
    });

    // If we uploaded a profile photo, create gallery entry and update artist
    if (profilePhotoUrl && req.file) {
      try {
        const artistImage = await ArtistImage.create({
          path: profilePhotoUrl,
          credits: 'Profile photo',
          artist_id: artist.id,
          date_uploaded: new Date(),
          file_size: profilePhotoFileSize,
        });

        // Update artist to reference the gallery image
        await artist.update({ 
          profile_photo_id: artistImage.id 
        });
      } catch (galleryError) {
        console.error('Error creating gallery entry for profile photo:', galleryError);
        // Continue - artist is created, just without gallery reference
      }
    }

    res.status(201).json({
      message: 'Artist created successfully',
      artist
    });
  } catch (error) {
    console.error('Create artist error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const updateArtist = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const artistId = parseInt(id as string, 10);
    const {
      name,
      facebook_handle,
      instagram_handle,
      twitter_handle,
      tiktok_handle,
      bio,
      website_page_url,
      band_members,
      youtube_channel,
      payout_point,
      notify_changes = false,
      status,
      custom_data
    } = req.body;

    // Build allowed brand IDs including child brands for admins
    const childBrandsForUpdate = req.user.is_admin
      ? await Brand.findAll({ where: { parent_brand: req.user.brand_id }, attributes: ['id'] })
      : [];
    const allowedBrandIdsForUpdate = [req.user.brand_id, ...childBrandsForUpdate.map((b: any) => b.id)];

    // Check if user has access to this artist
    const artistAccess = await checkArtistWriteAccess(parseInt(id as string), req.user.id, req.user.brand_id, req.user.is_admin, allowedBrandIdsForUpdate);
    if (artistAccess.status === 'not_found') {
      return res.status(404).json({ error: 'Artist not found or access denied' });
    }
    if (artistAccess.status === 'forbidden') {
      return res.status(403).json({ error: artistAccess.reason });
    }

    const artist = await Artist.findOne({
      where: {
        id: artistId,
        brand_id: { [Op.in]: allowedBrandIdsForUpdate }
      },
      include: [
        { model: Brand, as: 'brand' },
        { model: ArtistImage, as: 'profilePhotoImage' }
      ]
    });

    if (!artist) {
      return res.status(404).json({ error: 'Artist not found' });
    }

    if (artist.brand_id !== req.user.brand_id) {
      return res.status(403).json({ error: 'Read-only access: this artist belongs to a sub-label' });
    }

    if (await isArtistLocked(artist, artist.brand_id)) {
      return res.status(403).json({ error: 'This artist is locked due to plan limits and cannot be modified' });
    }

    // Handle profile photo upload if provided
    let profilePhotoUrl = artist.profile_photo;
    let newProfilePhotoId = artist.profile_photo_id;
    if (req.file) {
      // Check storage limit before uploading
      const storageCheck = await checkStorageLimitForBrand(req.user.brand_id, req.file.size);
      if (!storageCheck.allowed) {
        return res.status(402).json({ error: 'LIMIT_REACHED', limit_type: 'storage' });
      }

      // Generate unique filename for S3
      const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
      const extension = path.extname(req.file.originalname);
      const fileName = `artist-profile-${id}-${uniqueSuffix}${extension}`;

      try {
        // Upload to S3
        const result = await uploadToS3({
          Bucket: process.env.S3_BUCKET!,
          Key: fileName,
          Body: req.file.buffer,
          ContentType: req.file.mimetype
        });
        profilePhotoUrl = result.Location;

        // Create gallery entry
        const artistImage = await ArtistImage.create({
          path: result.Location,
          credits: 'Profile photo',
          artist_id: parseInt(id as string),
          date_uploaded: new Date(),
          file_size: req.file.size,
        });

        newProfilePhotoId = artistImage.id;

        // Delete old profile photo from S3 only if it's not in the gallery
        if (artist.profile_photo && artist.profile_photo.startsWith('https://')) {
          try {
            // Check if the old profile photo exists in the gallery
            const existsInGallery = await ArtistImage.findOne({
              where: {
                path: artist.profile_photo,
                artist_id: parseInt(id as string)
              }
            });

            // Only delete from S3 if it's not in the gallery
            if (!existsInGallery) {
              const oldUrl = new URL(artist.profile_photo);
              const oldKey = oldUrl.pathname.substring(1);

              await deleteFromS3({
                Bucket: process.env.S3_BUCKET!,
                Key: oldKey
              });

              console.log('Deleted old profile photo from S3 (not in gallery)');
            } else {
              console.log('Old profile photo preserved (exists in gallery)');
            }
          } catch (deleteError) {
            console.error('Error deleting old profile photo:', deleteError);
          }
        }
      } catch (uploadError) {
        console.error('S3 upload error:', uploadError);
        return res.status(500).json({ error: 'Failed to upload profile photo' });
      }
    }

    // Store original values for change notification and status transition detection
    const originalStatus = artist.status;

    // If reactivating an inactive artist, check the artist limit
    if (status === 'Active' && originalStatus !== 'Active' && req.user.is_admin) {
      const limits = await getEffectiveLimitsForBrand(req.user.brand_id);
      if (limits && limits.limit_artists !== null) {
        const activeCount = await Artist.count({ where: { brand_id: req.user.brand_id, status: 'Active' } });
        if (activeCount >= limits.limit_artists) {
          return res.status(402).json({ error: 'LIMIT_REACHED', limit_type: 'artists', limit: limits.limit_artists });
        }
      }
    }

    const originalValues = {
      name: artist.name,
      bio: artist.bio,
      website_page_url: artist.website_page_url,
      facebook_handle: artist.facebook_handle,
      instagram_handle: artist.instagram_handle,
      twitter_handle: artist.twitter_handle,
      tiktok_handle: artist.tiktok_handle,
      band_members: artist.band_members,
      youtube_channel: artist.youtube_channel,
      profile_photo: artist.profile_photo
    };

    const updateData: any = {
      name: name || artist.name,
      facebook_handle,
      instagram_handle,
      twitter_handle,
      tiktok_handle,
      bio,
      website_page_url,
      band_members,
      youtube_channel,
      payout_point: payout_point || artist.payout_point,
      profile_photo: profilePhotoUrl,
      profile_photo_id: newProfilePhotoId
    };

    // Only admins can change status
    if (req.user.is_admin && status !== undefined) {
      if (!['Active', 'Inactive'].includes(status)) {
        return res.status(400).json({ error: 'Invalid status value' });
      }
      updateData.status = status;
    }

    // custom_data can be updated by anyone with edit access
    if (custom_data !== undefined) {
      updateData.custom_data = typeof custom_data === 'string' ? JSON.parse(custom_data) : custom_data;
    }

    await artist.update(updateData);

    // Refresh artist data to get updated values
    await artist.reload();

    // When an artist is activated for the first time, send pending invite emails
    if (originalStatus === 'Inactive' && artist.status === 'Active') {
      const pendingAccesses = await ArtistAccess.findAll({
        where: { artist_id: artistId, status: 'Pending' },
        include: [{ model: User, as: 'user' }]
      });

      if (pendingAccesses.length > 0) {
        const brand = await Brand.findByPk(artist.brand_id);
        const frontendUrl = await getBrandFrontendUrl(artist.brand_id);

        for (const access of pendingAccesses) {
          if (!access.user?.email_address || !access.invite_hash) continue;
          const inviteUrl = `${frontendUrl}/invite/accept?hash=${access.invite_hash}`;
          await access.update({ status: 'Invited' });
          try {
            await sendTeamInviteEmail(
              access.user.email_address,
              artist.name,
              brand?.brand_name || artist.name,
              inviteUrl,
              {
                id: artist.brand_id,
                brand_color: brand?.brand_color || '#1595e7',
                logo_url: brand?.logo_url || ''
              }
            );
          } catch (emailError) {
            console.error(`Failed to send pending invite email to ${access.user.email_address}:`, emailError);
          }

          try {
            await createNotification(access.user.id, artist.brand_id, 'team_invite', `You've been invited to join ${artist.name}'s team`, undefined, `/invite/accept?hash=${access.invite_hash}`);
          } catch (notifError) {
            console.error(`Failed to create pending invite notification for user ${access.user.id}:`, notifError);
          }
        }
      }
    }

    // Send notification email if requested and there are changes
    if (notify_changes) {
      const changes = [];
      
      // Compare old vs new values
      if (originalValues.name !== artist.name) {
        changes.push({ field: 'Name', oldValue: originalValues.name || '', newValue: artist.name || '' });
      }
      if (originalValues.bio !== artist.bio) {
        changes.push({ field: 'Bio', oldValue: originalValues.bio || '', newValue: artist.bio || '' });
      }
      if (originalValues.website_page_url !== artist.website_page_url) {
        changes.push({ field: 'Website', oldValue: originalValues.website_page_url || '', newValue: artist.website_page_url || '' });
      }
      if (originalValues.facebook_handle !== artist.facebook_handle) {
        changes.push({ field: 'Facebook', oldValue: originalValues.facebook_handle || '', newValue: artist.facebook_handle || '' });
      }
      if (originalValues.instagram_handle !== artist.instagram_handle) {
        changes.push({ field: 'Instagram', oldValue: originalValues.instagram_handle || '', newValue: artist.instagram_handle || '' });
      }
      if (originalValues.twitter_handle !== artist.twitter_handle) {
        changes.push({ field: 'Twitter', oldValue: originalValues.twitter_handle || '', newValue: artist.twitter_handle || '' });
      }
      if (originalValues.tiktok_handle !== artist.tiktok_handle) {
        changes.push({ field: 'TikTok', oldValue: originalValues.tiktok_handle || '', newValue: artist.tiktok_handle || '' });
      }
      if (originalValues.band_members !== artist.band_members) {
        changes.push({ field: 'Band Members', oldValue: originalValues.band_members || '', newValue: artist.band_members || '' });
      }
      if (originalValues.youtube_channel !== artist.youtube_channel) {
        changes.push({ field: 'YouTube', oldValue: originalValues.youtube_channel || '', newValue: artist.youtube_channel || '' });
      }
      if (originalValues.profile_photo !== artist.profile_photo) {
        changes.push({ field: 'Profile Photo', oldValue: 'Previous photo', newValue: 'New photo uploaded' });
      }

      if (changes.length > 0) {
        // Get all users with access to this artist
        const artistAccess = await ArtistAccess.findAll({
          where: {
            artist_id: artistId,
            status: 'Accepted' // SECURITY: Only send notifications to accepted users
          },
          include: [{ model: User, as: 'user' }]
        });

        // Get brand info for email branding
        const brand = await Brand.findByPk(req.user.brand_id);
        
        // Generate dashboard URL
        const dashboardUrl = `${await getBrandFrontendUrl(req.user.brand_id)}/artist?select=${artistId}`;
        
        // Get updater name
        const updaterName = req.user.first_name && req.user.last_name 
          ? `${req.user.first_name} ${req.user.last_name}`.trim() 
          : req.user.email_address;

        // Get team member emails
        const teamEmails = artistAccess
          .filter(access => access.user?.email_address)
          .map(access => access.user!.email_address);

        // Send notifications to team members AND brand administrators
        try {
          await sendArtistUpdateNotifications(
            teamEmails,
            artist.name,
            updaterName,
            changes,
            dashboardUrl,
            {
              id: brand?.id || 1,
              brand_color: brand?.brand_color || '#1595e7',
              logo_url: brand?.logo_url || ''
            }
          );
        } catch (emailError) {
          console.error('Failed to send artist update notifications:', emailError);
        }

      }
    }

    // Create in-app notifications for artist profile update (runs regardless of notify_changes flag)
    try {
      const notifyUserIds = await getArtistTeamAndAdminUserIds(artistId, req.user.brand_id);
      console.log(`[Notification] artist_updated — artistId=${artistId} brandId=${req.user.brand_id} userIds=${JSON.stringify(notifyUserIds)}`);
      await createNotificationsForUsers(notifyUserIds, req.user.brand_id, 'artist_updated', `Artist profile updated: ${artist.name}`, undefined, `/artist?select=${artistId}`);
      console.log(`[Notification] artist_updated inserted for ${notifyUserIds.length} user(s)`);
    } catch (notifyError) {
      console.error('Failed to create artist update notifications:', notifyError);
    }

    // Fetch updated artist with all relationships for the response
    const updatedArtist = await Artist.findOne({
      where: {
        id: artistId,
        brand_id: { [Op.in]: allowedBrandIdsForUpdate }
      },
      include: [
        { model: Brand, as: 'brand' },
        { model: ArtistImage, as: 'profilePhotoImage' }
      ]
    });

    res.json({
      message: 'Artist updated successfully',
      artist: updatedArtist
    });
  } catch (error) {
    console.error('Update artist error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const deleteArtist = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const { id } = req.params;
    const artistId = parseInt(id as string, 10);

    const childBrandsForDelete = req.user.is_admin
      ? await Brand.findAll({ where: { parent_brand: req.user.brand_id }, attributes: ['id'] })
      : [];
    const allowedBrandIdsForDelete = [req.user.brand_id, ...childBrandsForDelete.map((b: any) => b.id)];

    const artist = await Artist.findOne({
      where: {
        id: artistId,
        brand_id: { [Op.in]: allowedBrandIdsForDelete }
      }
    });

    if (!artist) {
      return res.status(404).json({ error: 'Artist not found' });
    }

    if (artist.brand_id !== req.user.brand_id) {
      return res.status(403).json({ error: 'Read-only access: this artist belongs to a sub-label' });
    }

    if (await isArtistLocked(artist, artist.brand_id)) {
      return res.status(403).json({ error: 'This artist is locked due to plan limits and cannot be modified' });
    }

    await artist.destroy();

    res.json({ message: 'Artist deleted successfully' });
  } catch (error) {
    console.error('Delete artist error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const setSelectedArtist = async (req: AuthRequest, res: Response) => {
  try {
    // Validate request body exists
    if (!req.body || typeof req.body !== 'object') {
      return res.status(400).json({ error: 'Request body is required' });
    }
    
    const { artist_id } = req.body;

    if (!artist_id) {
      return res.status(400).json({ error: 'Artist ID is required' });
    }

    // Verify artist exists and user has access (including child brands for admins)
    const childBrandsForSelect = req.user.is_admin
      ? await Brand.findAll({ where: { parent_brand: req.user.brand_id }, attributes: ['id'] })
      : [];
    const allowedBrandIdsForSelect = [req.user.brand_id, ...childBrandsForSelect.map((b: any) => b.id)];

    const artist = await Artist.findOne({
      where: {
        id: artist_id,
        brand_id: { [Op.in]: allowedBrandIdsForSelect }
      }
    });

    if (!artist || !(await canAccessArtist(req.user, artist.id))) {
      return res.status(404).json({ error: 'Artist not found' });
    }

    // In a session-based system, you'd store this in session
    // For JWT-based system, you might return it for frontend to store
    res.json({ 
      message: 'Selected artist updated',
      selected_artist_id: artist_id,
      artist: {
        id: artist.id,
        name: artist.name
      }
    });
  } catch (error) {
    console.error('Set selected artist error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const getPayoutSettings = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const artistId = parseInt(id as string, 10);

    // Verify artist belongs to user's brand (or a child brand for admins)
    const childBrandsForPayout = req.user.is_admin
      ? await Brand.findAll({ where: { parent_brand: req.user.brand_id }, attributes: ['id'] })
      : [];
    const allowedBrandIdsForPayout = [req.user.brand_id, ...childBrandsForPayout.map((b: any) => b.id)];

    const artist = await Artist.findOne({
      where: {
        id: artistId,
        brand_id: { [Op.in]: allowedBrandIdsForPayout }
      }
    });

    if (!artist) {
      return res.status(404).json({ error: 'Artist not found' });
    }

    res.json({
      payout_point: artist.payout_point || 1000,
      hold_payouts: artist.hold_payouts || false
    });
  } catch (error) {
    console.error('Get payout settings error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const updatePayoutSettings = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const artistId = parseInt(id as string, 10);
    const { payout_point, hold_payouts } = req.body;

    const childBrandsForUpdatePayout = req.user.is_admin
      ? await Brand.findAll({ where: { parent_brand: req.user.brand_id }, attributes: ['id'] })
      : [];
    const allowedBrandIdsForUpdatePayout = [req.user.brand_id, ...childBrandsForUpdatePayout.map((b: any) => b.id)];

    const artist = await Artist.findOne({
      where: {
        id: artistId,
        brand_id: { [Op.in]: allowedBrandIdsForUpdatePayout }
      },
      include: [{ model: Brand, as: 'brand' }]
    });

    if (!artist) {
      return res.status(404).json({ error: 'Artist not found' });
    }

    if (artist.brand_id !== req.user.brand_id) {
      return res.status(403).json({ error: 'Read-only access: this artist belongs to a sub-label' });
    }

    if (await isArtistLocked(artist, artist.brand_id)) {
      return res.status(403).json({ error: 'This artist is locked due to plan limits and cannot be modified' });
    }

    const oldPayoutPoint = artist.payout_point;
    const oldHoldPayouts = artist.hold_payouts;

    // Update the artist with new settings
    await artist.update({ 
      payout_point: payout_point !== undefined ? payout_point : artist.payout_point,
      hold_payouts: hold_payouts !== undefined ? hold_payouts : artist.hold_payouts
    });

    // Notify artist of payout settings change if payout point changed
    if (payout_point !== undefined && payout_point !== oldPayoutPoint) {
      try {
        const artistAccess = await ArtistAccess.findAll({
          where: {
            artist_id: artistId,
            status: 'Accepted' // SECURITY: Only send notifications to accepted users
          },
          include: [{ model: User, as: 'user' }]
        });

        const recipients = artistAccess
          .filter(access => access.user?.email_address)
          .map(access => access.user!.email_address);

        if (recipients.length > 0) {
          const updaterName = req.user.first_name && req.user.last_name 
            ? `${req.user.first_name} ${req.user.last_name}`.trim() 
            : req.user.email_address;

          await sendPayoutPointNotification(
            recipients,
            artist.name,
            payout_point,
            updaterName,
            artist.brand,
            artist.id
          );
        }

        // Create in-app notifications
        const notifyUserIds = await getArtistTeamAndAdminUserIds(artist.id, req.user.brand_id);
        await createNotificationsForUsers(notifyUserIds, req.user.brand_id, 'payout_point_updated', `Payout threshold updated for ${artist.name}`, undefined, `/artist?select=${artist.id}&redirect=/financial`);
      } catch (emailError) {
        console.error('Failed to send payout point notification:', emailError);
        // Continue with the process even if email fails
      }
    }

    res.json({
      message: 'Payout settings updated successfully',
      payout_point: artist.payout_point,
      hold_payouts: artist.hold_payouts
    });
  } catch (error) {
    console.error('Update payout settings error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const getArtistBalance = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const artistId = parseInt(id as string, 10);

    const childBrandsForBalance = req.user.is_admin
      ? await Brand.findAll({ where: { parent_brand: req.user.brand_id }, attributes: ['id'] })
      : [];
    const allowedBrandIdsForBalance = [req.user.brand_id, ...childBrandsForBalance.map((b: any) => b.id)];

    const artist = await Artist.findOne({
      where: {
        id: artistId,
        brand_id: { [Op.in]: allowedBrandIdsForBalance }
      }
    });

    if (!artist) {
      return res.status(404).json({ error: 'Artist not found' });
    }

    // Calculate total royalties
    const totalRoyalties = await Royalty.sum('amount', {
      where: { artist_id: artistId }
    }) || 0;

    // Calculate total payments
    const totalPayments = await Payment.sum('amount', {
      where: { artist_id: artistId, status: 'succeeded' }
    }) || 0;

    const balance = totalRoyalties - totalPayments;

    res.json({
      artist_id: artistId,
      artist_name: artist.name,
      total_royalties: totalRoyalties,
      total_payments: totalPayments,
      current_balance: balance,
      payout_point: artist.payout_point,
      ready_for_payout: balance >= artist.payout_point
    });
  } catch (error) {
    console.error('Get artist balance error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Multer configuration for memory storage (for S3 upload)
const storage = multer.memoryStorage();

const fileFilter = (req: any, file: any, cb: any) => {
  // Accept only image files
  if (file.mimetype.startsWith('image/')) {
    cb(null, true);
  } else {
    cb(new Error('Only image files are allowed'), false);
  }
};

export const upload = multer({
  storage: storage,
  fileFilter: fileFilter,
  limits: {
    fileSize: 10 * 1024 * 1024 // 10MB limit
  }
});

// Multer configuration for document uploads (allows various file types)
const documentFileFilter = (req: any, file: any, cb: any) => {
  // Accept documents: PDF, DOC, DOCX, XLS, XLSX, TXT
  const allowedMimeTypes = [
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'text/plain',
    'image/jpeg',
    'image/png',
    'image/gif'
  ];
  
  if (allowedMimeTypes.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error('Only document and image files are allowed'), false);
  }
};

export const documentUpload = multer({
  storage: storage,
  fileFilter: documentFileFilter,
  limits: {
    fileSize: 25 * 1024 * 1024 // 25MB limit for documents
  }
});

// Get artist photos
export const getArtistPhotos = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const artistId = parseInt(id as string, 10);

    // Verify artist exists and user has access (including child brands for admins)
    const childBrandsForPhotos = req.user.is_admin
      ? await Brand.findAll({ where: { parent_brand: req.user.brand_id }, attributes: ['id'] })
      : [];
    const allowedBrandIdsForPhotos = [req.user.brand_id, ...childBrandsForPhotos.map((b: any) => b.id)];

    const artist = await Artist.findOne({
      where: {
        id: artistId,
        brand_id: { [Op.in]: allowedBrandIdsForPhotos }
      }
    });

    if (!artist) {
      return res.status(404).json({ error: 'Artist not found' });
    }

    const photos = await ArtistImage.findAll({
      where: { artist_id: artistId },
      order: [['display_order', 'ASC'], ['date_uploaded', 'DESC']],
      attributes: ['id', 'path', 'credits', 'date_uploaded', 'exclude_from_epk', 'display_order']
    });

    // Transform the response to match frontend expectations
    const transformedPhotos = photos.map(photo => {
      // Extract filename from S3 URL or use the path directly if it's already a filename
      let filename;
      let photoUrl;
      
      try {
        const url = new URL(photo.path);
        filename = path.basename(url.pathname);
        // For S3 URLs, use the direct S3 URL
        photoUrl = photo.path;
      } catch (e) {
        filename = path.basename(photo.path);
        // For local files (legacy), use relative path
        photoUrl = photo.path;
      }
      
      return {
        id: photo.id,
        filename: filename,
        caption: photo.credits || '',
        upload_date: photo.date_uploaded,
        url: photoUrl,
        exclude_from_epk: photo.exclude_from_epk,
        display_order: photo.display_order
      };
    });

    res.json({ photos: transformedPhotos });
  } catch (error) {
    console.error('Get artist photos error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Upload artist photos
export const uploadArtistPhotos = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const artistId = parseInt(id as string, 10);

    // Verify artist exists and user has access (including child brands for admins)
    const childBrandsForUpload = req.user.is_admin
      ? await Brand.findAll({ where: { parent_brand: req.user.brand_id }, attributes: ['id'] })
      : [];
    const allowedBrandIdsForUpload = [req.user.brand_id, ...childBrandsForUpload.map((b: any) => b.id)];

    const artist = await Artist.findOne({
      where: {
        id: artistId,
        brand_id: { [Op.in]: allowedBrandIdsForUpload }
      }
    });

    if (!artist) {
      return res.status(404).json({ error: 'Artist not found' });
    }

    if (artist.brand_id !== req.user.brand_id) {
      return res.status(403).json({ error: 'Read-only access: this artist belongs to a sub-label' });
    }

    if (await isArtistLocked(artist, artist.brand_id)) {
      return res.status(403).json({ error: 'This artist is locked due to plan limits and cannot be modified' });
    }

    if (!req.files || !Array.isArray(req.files) || req.files.length === 0) {
      return res.status(400).json({ error: 'No files uploaded' });
    }

    // Get current max display_order for this artist
    const maxOrderResult = await ArtistImage.findOne({
      where: { artist_id: artistId },
      order: [['display_order', 'DESC']],
      attributes: ['display_order']
    });
    let nextOrder = (maxOrderResult?.display_order ?? 0) + 1;

    const uploadedPhotos = [];

    for (const file of req.files as Express.Multer.File[]) {
      // Check storage limit before uploading this file
      const storageCheck = await checkStorageLimitForBrand(req.user.brand_id, file.size);
      if (!storageCheck.allowed) {
        return res.status(402).json({ error: 'LIMIT_REACHED', limit_type: 'storage' });
      }

      // Generate unique filename
      const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
      const extension = path.extname(file.originalname);
      const fileName = `artist-${id}-${uniqueSuffix}${extension}`;

      try {
        // Upload to S3
        const result = await uploadToS3({
          Bucket: process.env.S3_BUCKET!,
          Key: fileName,
          Body: file.buffer,
          ContentType: file.mimetype
        });

        // Save to database with S3 URL and file size
        const artistImage = await ArtistImage.create({
          path: result.Location,
          credits: '', // Empty caption initially
          artist_id: parseInt(id as string),
          date_uploaded: new Date(),
          display_order: nextOrder++,
          file_size: file.size,
        });

        uploadedPhotos.push({
          id: artistImage.id,
          filename: fileName,
          caption: '',
          upload_date: artistImage.date_uploaded,
          url: result.Location
        });
      } catch (uploadError) {
        console.error('S3 upload error:', uploadError);
        return res.status(500).json({ error: 'Failed to upload photo to S3' });
      }
    }

    res.json({
      success: true,
      message: `${uploadedPhotos.length} photo(s) uploaded successfully`,
      photos: uploadedPhotos
    });
  } catch (error) {
    console.error('Upload artist photos error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Reorder artist photos
export const reorderArtistPhotos = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const artistId = parseInt(id as string, 10);
    const { photoIds } = req.body;

    if (!Array.isArray(photoIds) || photoIds.length === 0) {
      return res.status(400).json({ error: 'photoIds must be a non-empty array' });
    }

    // Verify artist exists and user has access (including child brands for admins)
    const childBrandsForReorder = req.user.is_admin
      ? await Brand.findAll({ where: { parent_brand: req.user.brand_id }, attributes: ['id'] })
      : [];
    const allowedBrandIdsForReorder = [req.user.brand_id, ...childBrandsForReorder.map((b: any) => b.id)];

    const artist = await Artist.findOne({
      where: {
        id: artistId,
        brand_id: { [Op.in]: allowedBrandIdsForReorder }
      }
    });

    if (!artist) {
      return res.status(404).json({ error: 'Artist not found' });
    }

    if (artist.brand_id !== req.user.brand_id) {
      return res.status(403).json({ error: 'Read-only access: this artist belongs to a sub-label' });
    }

    if (await isArtistLocked(artist, artist.brand_id)) {
      return res.status(403).json({ error: 'This artist is locked due to plan limits and cannot be modified' });
    }

    // Verify all photos belong to this artist
    const photos = await ArtistImage.findAll({
      where: { artist_id: artistId },
      attributes: ['id']
    });
    const artistPhotoIds = new Set(photos.map(p => p.id));

    for (const photoId of photoIds) {
      if (!artistPhotoIds.has(photoId)) {
        return res.status(400).json({ error: `Photo ${photoId} does not belong to this artist` });
      }
    }

    // Update display_order in a transaction
    const t = await sequelize.transaction();
    try {
      for (let i = 0; i < photoIds.length; i++) {
        await ArtistImage.update(
          { display_order: i + 1 },
          { where: { id: photoIds[i] }, transaction: t }
        );
      }
      await t.commit();
    } catch (err) {
      await t.rollback();
      throw err;
    }

    res.json({ success: true, message: 'Photos reordered successfully' });
  } catch (error) {
    console.error('Reorder artist photos error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Update photo caption
export const updatePhotoCaption = async (req: AuthRequest, res: Response) => {
  try {
    const { id, photoId } = req.params;
    const artistId = parseInt(id as string, 10);
    const photoIdNum = parseInt(photoId as string, 10);
    
    // Validate request body exists
    if (!req.body || typeof req.body !== 'object') {
      return res.status(400).json({ error: 'Request body is required' });
    }
    
    const { caption } = req.body;

    // Verify artist exists and user has access (including child brands for admins)
    const childBrandsForCaption = req.user.is_admin
      ? await Brand.findAll({ where: { parent_brand: req.user.brand_id }, attributes: ['id'] })
      : [];
    const allowedBrandIdsForCaption = [req.user.brand_id, ...childBrandsForCaption.map((b: any) => b.id)];

    const artist = await Artist.findOne({
      where: {
        id: artistId,
        brand_id: { [Op.in]: allowedBrandIdsForCaption }
      }
    });

    if (!artist) {
      return res.status(404).json({ error: 'Artist not found' });
    }

    if (artist.brand_id !== req.user.brand_id) {
      return res.status(403).json({ error: 'Read-only access: this artist belongs to a sub-label' });
    }

    if (await isArtistLocked(artist, artist.brand_id)) {
      return res.status(403).json({ error: 'This artist is locked due to plan limits and cannot be modified' });
    }

    // Find and update the photo
    const photo = await ArtistImage.findOne({
      where: {
        id: photoIdNum,
        artist_id: artistId
      }
    });

    if (!photo) {
      return res.status(404).json({ error: 'Photo not found' });
    }

    await photo.update({
      credits: caption || ''
    });

    res.json({
      success: true,
      message: 'Photo caption updated successfully'
    });
  } catch (error) {
    console.error('Update photo caption error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Toggle photo exclude from EPK
export const togglePhotoExcludeFromEPK = async (req: AuthRequest, res: Response) => {
  try {
    const { id, photoId } = req.params;
    const artistId = parseInt(id as string, 10);
    const photoIdNum = parseInt(photoId as string, 10);

    if (isNaN(artistId) || isNaN(photoIdNum)) {
      return res.status(400).json({ error: 'Invalid artist ID or photo ID' });
    }

    // Verify artist exists and user has access (including child brands for admins)
    const childBrandsForEpk = req.user.is_admin
      ? await Brand.findAll({ where: { parent_brand: req.user.brand_id }, attributes: ['id'] })
      : [];
    const allowedBrandIdsForEpk = [req.user.brand_id, ...childBrandsForEpk.map((b: any) => b.id)];

    const artist = await Artist.findOne({
      where: {
        id: artistId,
        brand_id: { [Op.in]: allowedBrandIdsForEpk }
      }
    });

    if (!artist) {
      return res.status(404).json({ error: 'Artist not found' });
    }

    if (artist.brand_id !== req.user.brand_id) {
      return res.status(403).json({ error: 'Read-only access: this artist belongs to a sub-label' });
    }

    if (await isArtistLocked(artist, artist.brand_id)) {
      return res.status(403).json({ error: 'This artist is locked due to plan limits and cannot be modified' });
    }

    // Find and update the photo
    const photo = await ArtistImage.findOne({
      where: {
        id: photoIdNum,
        artist_id: artistId
      }
    });

    if (!photo) {
      return res.status(404).json({ error: 'Photo not found' });
    }

    await photo.update({
      exclude_from_epk: !photo.exclude_from_epk
    });

    res.json({
      success: true,
      exclude_from_epk: photo.exclude_from_epk,
      message: photo.exclude_from_epk ? 'Photo excluded from EPK' : 'Photo included in EPK'
    });
  } catch (error) {
    console.error('Toggle photo exclude from EPK error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Set artist photo as profile photo
export const setAsProfilePhoto = async (req: AuthRequest, res: Response) => {
  try {
    const { id, photoId } = req.params;
    const artistId = parseInt(id as string, 10);
    const photoIdNum = parseInt(photoId as string, 10);

    // Verify artist exists and user has access (including child brands for admins)
    const childBrandsForProfile = req.user.is_admin
      ? await Brand.findAll({ where: { parent_brand: req.user.brand_id }, attributes: ['id'] })
      : [];
    const allowedBrandIdsForProfile = [req.user.brand_id, ...childBrandsForProfile.map((b: any) => b.id)];

    const artist = await Artist.findOne({
      where: {
        id: artistId,
        brand_id: { [Op.in]: allowedBrandIdsForProfile }
      }
    });

    if (!artist) {
      return res.status(404).json({ error: 'Artist not found' });
    }

    if (artist.brand_id !== req.user.brand_id) {
      return res.status(403).json({ error: 'Read-only access: this artist belongs to a sub-label' });
    }

    if (await isArtistLocked(artist, artist.brand_id)) {
      return res.status(403).json({ error: 'This artist is locked due to plan limits and cannot be modified' });
    }

    // Find the photo
    const photo = await ArtistImage.findOne({
      where: {
        id: photoIdNum,
        artist_id: artistId
      }
    });

    if (!photo) {
      return res.status(404).json({ error: 'Photo not found' });
    }

    // Update artist to use this photo as profile photo
    await artist.update({
      profile_photo: photo.path,
      profile_photo_id: photo.id
    });

    res.json({
      success: true,
      message: 'Profile photo updated successfully'
    });
  } catch (error) {
    console.error('Set as profile photo error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Delete artist photo
export const deleteArtistPhoto = async (req: AuthRequest, res: Response) => {
  try {
    const { id, photoId } = req.params;
    const artistId = parseInt(id as string, 10);
    const photoIdNum = parseInt(photoId as string, 10);

    // Verify artist exists and user has access (including child brands for admins)
    const childBrandsForDelete = req.user.is_admin
      ? await Brand.findAll({ where: { parent_brand: req.user.brand_id }, attributes: ['id'] })
      : [];
    const allowedBrandIdsForDelete = [req.user.brand_id, ...childBrandsForDelete.map((b: any) => b.id)];

    const artist = await Artist.findOne({
      where: {
        id: artistId,
        brand_id: { [Op.in]: allowedBrandIdsForDelete }
      }
    });

    if (!artist) {
      return res.status(404).json({ error: 'Artist not found' });
    }

    if (artist.brand_id !== req.user.brand_id) {
      return res.status(403).json({ error: 'Read-only access: this artist belongs to a sub-label' });
    }

    if (await isArtistLocked(artist, artist.brand_id)) {
      return res.status(403).json({ error: 'This artist is locked due to plan limits and cannot be modified' });
    }

    // Find the photo
    const photo = await ArtistImage.findOne({
      where: {
        id: photoIdNum,
        artist_id: artistId
      }
    });

    if (!photo) {
      return res.status(404).json({ error: 'Photo not found' });
    }

    // Delete the file from S3
    try {
      // Extract the key from the S3 URL
      const url = new URL(photo.path);
      const key = url.pathname.substring(1); // Remove leading '/'

      await deleteFromS3({
        Bucket: process.env.S3_BUCKET!,
        Key: key
      });
    } catch (fileError) {
      console.error('Error deleting file from S3:', fileError);
      // Continue with database deletion even if S3 deletion fails
    }

    // Delete from database
    await photo.destroy();

    // If this photo was set as the profile photo, clear both profile_photo and profile_photo_id
    if (artist.profile_photo_id === photoIdNum) {
      await artist.update({ 
        profile_photo: null,
        profile_photo_id: null 
      });
    }

    res.json({
      success: true,
      message: 'Photo deleted successfully'
    });
  } catch (error) {
    console.error('Delete artist photo error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Get artist releases
export const getArtistReleases = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const artistId = parseInt(id as string, 10);

    // Verify artist exists and user has access (including sublabel artists for parent brand admins)
    const childBrandsForReleases = req.user.is_admin
      ? await Brand.findAll({ where: { parent_brand: req.user.brand_id }, attributes: ['id'] })
      : [];
    const allowedBrandIdsForReleases = [req.user.brand_id, ...childBrandsForReleases.map((b: any) => b.id)];

    const artist = await Artist.findOne({
      where: {
        id: artistId,
        brand_id: { [Op.in]: allowedBrandIdsForReleases }
      }
    });

    if (!artist) {
      return res.status(404).json({ error: 'Artist not found' });
    }

    const canViewFinances = await canAccessArtist(req.user, artistId, 'can_view_royalties');

    // Get releases for this artist with royalty information
    const releases = await Release.findAll({
      include: [
        {
          model: ReleaseArtist,
          as: 'releaseArtists',
          where: { artist_id: artistId },
          required: true
        },
        {
          model: Artist,
          as: 'artists',
          through: {
            attributes: [
              'streaming_royalty_percentage',
              'streaming_royalty_type',
              'sync_royalty_percentage',
              'sync_royalty_type',
              'download_royalty_percentage',
              'download_royalty_type',
              'physical_royalty_percentage',
              'physical_royalty_type'
            ]
          }
        },
        {
          model: Song,
          as: 'songs',
          through: { attributes: ['track_number'] },
          include: [
            {
              model: SongAuthor,
              as: 'authors'
            },
            {
              model: SongComposer,
              as: 'composers'
            },
            {
              model: SongCollaborator,
              as: 'collaborators',
              include: [
                {
                  model: Artist,
                  as: 'artist',
                  attributes: ['id', 'name']
                }
              ]
            }
          ],
          order: [['track_number', 'ASC']]
        }
      ],
      where: { brand_id: { [Op.in]: allowedBrandIdsForReleases } },
      order: [['release_date', 'DESC']]
    });

    // Build response with all needed financial data
    const releaseInfo = await Promise.all(releases.map(async (release: any) => {
      const releaseArtist = release.releaseArtists[0];

      // All recuperable expenses (including merch) are keyed by release_id
      const recuperableExpenseSum = await RecuperableExpense.sum('expense_amount', {
        where: { release_id: release.id, brand_id: (release as any).brand_id },
      }) || 0;

      // Get total earnings for this release
      const totalEarnings = await Earning.sum('amount', {
        where: { release_id: release.id }
      }) || 0;

      // Get total royalties for this artist for this release
      const totalRoyalties = await Royalty.sum('amount', {
        where: { 
          artist_id: artistId,
          release_id: release.id 
        }
      }) || 0;

      return {
        id: release.id,
        catalog_number: release.catalog_no,
        title: release.title,
        UPC: release.UPC || '',
        spotify_link: release.spotify_link || '',
        apple_music_link: release.apple_music_link || '',
        youtube_link: release.youtube_link || '',
        cover_art: release.cover_art || '',
        release_date: release.release_date,
        status: release.status,
        description: release.description || '',
        liner_notes: release.liner_notes || '',
        catalog_no: release.catalog_no,
        exclude_from_epk: release.exclude_from_epk,
        sync_royalty_percentage: releaseArtist.sync_royalty_percentage,
        sync_royalty_type: releaseArtist.sync_royalty_type,
        streaming_royalty_percentage: releaseArtist.streaming_royalty_percentage,
        streaming_royalty_type: releaseArtist.streaming_royalty_type,
        download_royalty_percentage: releaseArtist.download_royalty_percentage,
        download_royalty_type: releaseArtist.download_royalty_type,
        physical_royalty_percentage: releaseArtist.physical_royalty_percentage,
        physical_royalty_type: releaseArtist.physical_royalty_type,
        recuperable_expense_balance: canViewFinances ? recuperableExpenseSum : null,
        total_earnings: canViewFinances ? totalEarnings : null,
        total_royalties: canViewFinances ? totalRoyalties : null,
        artists: release.artists?.map((artist: any) => ({
          artist_id: artist.id,
          name: artist.name,
          streaming_royalty_percentage: artist.ReleaseArtist?.streaming_royalty_percentage || 0,
          streaming_royalty_type: artist.ReleaseArtist?.streaming_royalty_type || 'Revenue',
          sync_royalty_percentage: artist.ReleaseArtist?.sync_royalty_percentage || 0,
          sync_royalty_type: artist.ReleaseArtist?.sync_royalty_type || 'Revenue',
          download_royalty_percentage: artist.ReleaseArtist?.download_royalty_percentage || 0,
          download_royalty_type: artist.ReleaseArtist?.download_royalty_type || 'Revenue',
          physical_royalty_percentage: artist.ReleaseArtist?.physical_royalty_percentage || 0,
          physical_royalty_type: artist.ReleaseArtist?.physical_royalty_type || 'Revenue'
        })) || [],
        songs: (release.songs || []).map((song: any) => ({
          ...song.toJSON(),
          track_number: song.ReleaseSong?.track_number ?? song.release_song?.track_number ?? null
        }))
      };
    }));

    res.json({ 
      releases: releaseInfo,
      artist: {
        id: artist.id,
        name: artist.name
      },
      isAdmin: req.user.is_admin || false 
    });
  } catch (error) {
    console.error('Get artist releases error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Update royalty percentages for releases
export const updateRoyalties = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const { id } = req.params;
    const artistId = parseInt(id as string, 10);
    const { releases } = req.body;

    // Verify artist belongs to user's brand (or a child brand)
    const childBrandsForRoyalties = await Brand.findAll({ where: { parent_brand: req.user.brand_id }, attributes: ['id'] });
    const allowedBrandIdsForRoyalties = [req.user.brand_id, ...childBrandsForRoyalties.map((b: any) => b.id)];

    const artist = await Artist.findOne({
      where: {
        id: artistId,
        brand_id: { [Op.in]: allowedBrandIdsForRoyalties }
      }
    });

    if (!artist) {
      return res.status(404).json({ error: 'Artist not found' });
    }

    if (artist.brand_id !== req.user.brand_id) {
      return res.status(403).json({ error: 'Read-only access: this artist belongs to a sub-label' });
    }

    if (await isArtistLocked(artist, artist.brand_id)) {
      return res.status(403).json({ error: 'This artist is locked due to plan limits and cannot be modified' });
    }

    // Update each release's royalty percentages
    for (const releaseData of releases) {
      await ReleaseArtist.update({
        sync_royalty_percentage: releaseData.sync_royalty_percentage / 100, // Convert from percentage
        streaming_royalty_percentage: releaseData.streaming_royalty_percentage / 100,
        download_royalty_percentage: releaseData.download_royalty_percentage / 100,
        physical_royalty_percentage: releaseData.physical_royalty_percentage / 100
      }, {
        where: {
          artist_id: artistId,
          release_id: releaseData.release_id
        }
      });
    }

    res.json({ message: 'Royalties updated successfully' });
  } catch (error) {
    console.error('Update royalties error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Note: addRecuperableExpense moved to releaseController.ts

// Get artist team members
export const getArtistTeam = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const artistId = parseInt(id as string, 10);

    // Verify artist exists and user has access (including child brands for admins)
    const childBrandsForTeam = req.user.is_admin
      ? await Brand.findAll({ where: { parent_brand: req.user.brand_id }, attributes: ['id'] })
      : [];
    const allowedBrandIdsForTeam = [req.user.brand_id, ...childBrandsForTeam.map((b: any) => b.id)];

    const artist = await Artist.findOne({
      where: {
        id: artistId,
        brand_id: { [Op.in]: allowedBrandIdsForTeam }
      }
    });

    if (!artist) {
      return res.status(404).json({ error: 'Artist not found' });
    }

    // Get team members for this artist, validate brand
    const teamMembers = await ArtistAccess.findAll({
      where: { artist_id: artistId },
      include: [
        {
          model: User,
          as: 'user',
          attributes: ['id', 'first_name', 'last_name', 'email_address'],
          where: { brand_id: { [Op.in]: allowedBrandIdsForTeam } }
        }
      ]
    });

    // Transform team members to match frontend interface
    const transformedTeamMembers = teamMembers.map(access => ({
      id: access.user_id,
      name: access.user ? `${access.user.first_name || ''} ${access.user.last_name || ''}`.trim() || 'Unknown' : 'Unknown',
      email: access.user?.email_address || 'Unknown',
      status: access.status,
      invited_date: access.createdAt ? access.createdAt.toISOString() : new Date().toISOString()
    }));

    res.json({ teamMembers: transformedTeamMembers });
  } catch (error) {
    console.error('Get artist team error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Invite team member
export const inviteTeamMember = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const artistId = parseInt(id as string, 10);
    const { email } = req.body;

    if (!email) {
      return res.status(400).json({ error: 'Email is required' });
    }

    // Verify artist exists and user has access (including child brands for admins)
    const childBrandsForInvite = req.user.is_admin
      ? await Brand.findAll({ where: { parent_brand: req.user.brand_id }, attributes: ['id'] })
      : [];
    const allowedBrandIdsForInvite = [req.user.brand_id, ...childBrandsForInvite.map((b: any) => b.id)];

    const artist = await Artist.findOne({
      where: {
        id: artistId,
        brand_id: { [Op.in]: allowedBrandIdsForInvite }
      }
    });

    if (!artist) {
      return res.status(404).json({ error: 'Artist not found' });
    }

    if (artist.brand_id !== req.user.brand_id) {
      return res.status(403).json({ error: 'Read-only access: this artist belongs to a sub-label' });
    }

    if (await isArtistLocked(artist, artist.brand_id)) {
      return res.status(403).json({ error: 'This artist is locked due to plan limits and cannot be modified' });
    }

    // Look this up before anything is saved
    const frontendUrl = await findBrandFrontendUrl(artist.brand_id);
    if (!frontendUrl) {
      return res.status(400).json({ error: "Your label doesn't have a domain yet. Connect one before sending invites." });
    }

    // Check if user exists
    let user = await User.findOne({ where: { email_address: email, brand_id: artist.brand_id } });
    
    if (!user) {
      // Create a new user with pending status, scoped to the artist's brand
      user = await User.create({
        email_address: email,
        brand_id: artist.brand_id,
        is_admin: false
      });
    }

    // Check if team member already exists
    const existingAccess = await ArtistAccess.findOne({
      where: { artist_id: artistId, user_id: user.id }
    });

    if (existingAccess) {
      return res.status(409).json({ error: 'User is already a team member' });
    }

    // Generate cryptographically strong invite hash
    const inviteHash = generateSecureToken();

    // Create artist access — use 'Invited' so the activation flow doesn't re-send this email
    const access = await ArtistAccess.create({
      artist_id: parseInt(id as string),
      user_id: user.id,
      status: 'Invited',
      invite_hash: inviteHash
    });

    // Get brand info for email branding (use artist's brand for correct domain/styling)
    const brand = await Brand.findByPk(artist.brand_id);

    // Generate invitation URL scoped to the artist's brand domain
    const inviteUrl = `${frontendUrl}/invite/accept?hash=${inviteHash}`;

    // Send invitation email
    try {
      await sendTeamInviteEmail(
        user.email_address,
        artist.name,
        req.user.first_name && req.user.last_name
          ? `${req.user.first_name} ${req.user.last_name}`.trim()
          : req.user.email_address,
        inviteUrl,
        {
          id: artist.brand_id,
          brand_color: brand?.brand_color || '#1595e7',
          logo_url: brand?.logo_url || ''
        }
      );
    } catch (emailError) {
      console.error('Failed to send invitation email:', emailError);
      // Continue with the process even if email fails
    }

    // Create in-app notification for invited user
    await createNotification(user.id, req.user.brand_id, 'team_invite', `You've been invited to join ${artist.name}'s team`, undefined, `/invite/accept?hash=${inviteHash}`);

    const teamMember = {
      id: user.id,
      name: user.first_name && user.last_name ? `${user.first_name} ${user.last_name}`.trim() : '',
      email: user.email_address,
      status: access.status,
      invited_date: access.createdAt ? access.createdAt.toISOString() : new Date().toISOString(),
      invite_hash: inviteHash
    };

    res.json({
      success: true,
      message: 'Team member invited successfully',
      teamMember
    });
  } catch (error) {
    console.error('Invite team member error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Resend team member invitation
export const resendTeamInvite = async (req: AuthRequest, res: Response) => {
  try {
    const { id, memberId } = req.params;
    const artistId = parseInt(id as string, 10);
    const memberIdNum = parseInt(memberId as string, 10);

    // Verify artist exists and user has access (including child brands for admins)
    const childBrandsForResend = req.user.is_admin
      ? await Brand.findAll({ where: { parent_brand: req.user.brand_id }, attributes: ['id'] })
      : [];
    const allowedBrandIdsForResend = [req.user.brand_id, ...childBrandsForResend.map((b: any) => b.id)];

    const artist = await Artist.findOne({
      where: {
        id: artistId,
        brand_id: { [Op.in]: allowedBrandIdsForResend }
      }
    });

    if (!artist) {
      return res.status(404).json({ error: 'Artist not found' });
    }

    if (artist.brand_id !== req.user.brand_id) {
      return res.status(403).json({ error: 'Read-only access: this artist belongs to a sub-label' });
    }

    if (await isArtistLocked(artist, artist.brand_id)) {
      return res.status(403).json({ error: 'This artist is locked due to plan limits and cannot be modified' });
    }

    // Find the team member and validate brand
    const access = await ArtistAccess.findOne({
      where: { artist_id: artistId, user_id: memberIdNum },
      include: [{
        model: User,
        as: 'user',
        where: { brand_id: { [Op.in]: allowedBrandIdsForResend } }
      }]
    });

    if (!access) {
      return res.status(404).json({ error: 'Team member not found' });
    }

    // Get brand info for email branding (use artist's brand for correct domain/styling)
    const brand = await Brand.findByPk(artist.brand_id);

    // Generate invitation URL scoped to the artist's brand domain
    const frontendUrl = await findBrandFrontendUrl(artist.brand_id);
    if (!frontendUrl) {
      return res.status(400).json({ error: "Your label doesn't have a domain yet. Connect one before sending invites." });
    }
    const inviteUrl = `${frontendUrl}/invite/accept?hash=${access.invite_hash}`;

    // Send invitation email
    try {
      await sendTeamInviteEmail(
        access.user.email_address,
        artist.name,
        req.user.first_name && req.user.last_name
          ? `${req.user.first_name} ${req.user.last_name}`.trim()
          : req.user.email_address,
        inviteUrl,
        {
          id: req.user.brand_id,
          brand_color: brand?.brand_color || '#1595e7',
          logo_url: brand?.logo_url || ''
        }
      );
      res.json({
        success: true,
        message: 'Invitation resent successfully'
      });
    } catch (emailError) {
      console.error('Failed to send invitation email:', emailError);
      // Continue with the process even if email fails
      res.status(500).json({ error: 'Internal server error' });
    }
  } catch (error) {
    console.error('Resend team invite error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Remove team member
export const removeTeamMember = async (req: AuthRequest, res: Response) => {
  try {
    const { id, memberId } = req.params;
    const artistId = parseInt(id as string, 10);
    const memberIdNum = parseInt(memberId as string, 10);

    // Verify artist exists and user has access (including child brands for admins)
    const childBrandsForRemove = req.user.is_admin
      ? await Brand.findAll({ where: { parent_brand: req.user.brand_id }, attributes: ['id'] })
      : [];
    const allowedBrandIdsForRemove = [req.user.brand_id, ...childBrandsForRemove.map((b: any) => b.id)];

    const artist = await Artist.findOne({
      where: {
        id: artistId,
        brand_id: { [Op.in]: allowedBrandIdsForRemove }
      }
    });

    if (!artist) {
      return res.status(404).json({ error: 'Artist not found' });
    }

    if (artist.brand_id !== req.user.brand_id) {
      return res.status(403).json({ error: 'Read-only access: this artist belongs to a sub-label' });
    }

    if (await isArtistLocked(artist, artist.brand_id)) {
      return res.status(403).json({ error: 'This artist is locked due to plan limits and cannot be modified' });
    }

    // Find and remove the team member access, validate brand
    const access = await ArtistAccess.findOne({
      where: { artist_id: artistId, user_id: memberIdNum },
      include: [{
        model: User,
        as: 'user',
        where: { brand_id: { [Op.in]: allowedBrandIdsForRemove } }
      }]
    });

    if (!access) {
      return res.status(404).json({ error: 'Team member not found' });
    }

    await access.destroy();

    res.json({
      success: true,
      message: 'Team member removed successfully'
    });
  } catch (error) {
    console.error('Remove team member error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// PAYMENT METHODS MANAGEMENT
export const getPaymentMethods = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const artistId = parseInt(id as string, 10);

    // Verify artist belongs to user's brand (or a child brand for admins)
    const childBrandsForPaymentMethods = req.user.is_admin
      ? await Brand.findAll({ where: { parent_brand: req.user.brand_id }, attributes: ['id'] })
      : [];
    const allowedBrandIdsForPaymentMethods = [req.user.brand_id, ...childBrandsForPaymentMethods.map((b: any) => b.id)];

    const artist = await Artist.findOne({
      where: {
        id: artistId,
        brand_id: { [Op.in]: allowedBrandIdsForPaymentMethods }
      }
    });

    if (!artist) {
      return res.status(404).json({ error: 'Artist not found' });
    }

    const paymentMethods = await PaymentMethod.findAll({
      where: { artist_id: artistId },
      order: [['is_default_for_artist', 'DESC']]
    });

    res.json({ 
      paymentMethods,
      artist: {
        id: artist.id,
        name: artist.name
      }
    });
  } catch (error) {
    console.error('Get payment methods error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const addPaymentMethod = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const artistId = parseInt(id as string, 10);
    const {
      type,
      account_name,
      account_number_or_email,
      bank_code,
      is_default = false
    } = req.body;

    if (!type || !account_name || !account_number_or_email) {
      return res.status(400).json({ 
        error: 'Type, account name, and account number/email are required' 
      });
    }

    // Verify artist belongs to user's brand (or a child brand for admins)
    const childBrandsForAddPM = req.user.is_admin
      ? await Brand.findAll({ where: { parent_brand: req.user.brand_id }, attributes: ['id'] })
      : [];
    const allowedBrandIdsForAddPM = [req.user.brand_id, ...childBrandsForAddPM.map((b: any) => b.id)];

    const artist = await Artist.findOne({
      where: {
        id: artistId,
        brand_id: { [Op.in]: allowedBrandIdsForAddPM }
      }
    });

    if (!artist) {
      return res.status(404).json({ error: 'Artist not found' });
    }

    if (artist.brand_id !== req.user.brand_id) {
      return res.status(403).json({ error: 'Read-only access: this artist belongs to a sub-label' });
    }

    if (await isArtistLocked(artist, artist.brand_id)) {
      return res.status(403).json({ error: 'This artist is locked due to plan limits and cannot be modified' });
    }

    // If this is set as default, remove default from other methods
    if (is_default) {
      await PaymentMethod.update(
        { is_default_for_artist: false },
        { where: { artist_id: artistId } }
      );
    }

    const paymentMethod = await PaymentMethod.create({
      artist_id: artistId,
      type,
      account_name,
      account_number_or_email,
      bank_code: bank_code || 'N/A',
      is_default_for_artist: is_default
    });

    // Send email notification to team members
    try {
      // Get brand info
      const brand = await Brand.findByPk(req.user.brand_id);

      // Get all team members for this artist
      const artistAccess = await ArtistAccess.findAll({
        where: {
          artist_id: artistId,
          status: 'Accepted' // SECURITY: Only send notifications to accepted users
        },
        include: [{ model: User, as: 'user' }]
      });

      const recipients = artistAccess
        .filter(access => access.user?.email_address)
        .map(access => access.user!.email_address);

      if (recipients.length > 0) {
        const updaterName = req.user.first_name && req.user.last_name 
          ? `${req.user.first_name} ${req.user.last_name}`.trim() 
          : req.user.email_address;

        await sendPaymentMethodNotification(
          recipients,
          artist.name,
          {
            type,
            account_name,
            account_number_or_email
          },
          updaterName,
          brand,
          artist.id
        );

        // Create in-app notifications
        const notifyUserIds = await getArtistTeamAndAdminUserIds(artist.id, req.user.brand_id);
        await createNotificationsForUsers(notifyUserIds, req.user.brand_id, 'payment_method_updated', `Payment method updated for ${artist.name}`, undefined, `/artist?select=${artist.id}&redirect=/financial`);
      }
    } catch (emailError) {
      console.error('Failed to send payment method notification:', emailError);
      // Continue with the process even if email fails
    }

    res.status(201).json({
      message: 'Payment method added successfully',
      payment_method: paymentMethod
    });
  } catch (error) {
    console.error('Add payment method error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const deletePaymentMethod = async (req: AuthRequest, res: Response) => {
  try {
    const { id, paymentMethodId } = req.params;
    const artistId = parseInt(id as string, 10);
    const paymentMethodIdNum = parseInt(paymentMethodId as string, 10);

    // Verify artist belongs to user's brand (or a child brand for admins)
    const childBrandsForDeletePM = req.user.is_admin
      ? await Brand.findAll({ where: { parent_brand: req.user.brand_id }, attributes: ['id'] })
      : [];
    const allowedBrandIdsForDeletePM = [req.user.brand_id, ...childBrandsForDeletePM.map((b: any) => b.id)];

    const artist = await Artist.findOne({
      where: {
        id: artistId,
        brand_id: { [Op.in]: allowedBrandIdsForDeletePM }
      }
    });

    if (!artist) {
      return res.status(404).json({ error: 'Artist not found' });
    }

    if (artist.brand_id !== req.user.brand_id) {
      return res.status(403).json({ error: 'Read-only access: this artist belongs to a sub-label' });
    }

    if (await isArtistLocked(artist, artist.brand_id)) {
      return res.status(403).json({ error: 'This artist is locked due to plan limits and cannot be modified' });
    }

    // Find the payment method
    const paymentMethod = await PaymentMethod.findOne({
      where: {
        id: paymentMethodIdNum,
        artist_id: artistId
      }
    });

    if (!paymentMethod) {
      return res.status(404).json({ error: 'Payment method not found' });
    }

    // Check if this is the only payment method
    const paymentMethodCount = await PaymentMethod.count({
      where: { artist_id: artistId }
    });

    if (paymentMethodCount === 1) {
      return res.status(400).json({ 
        error: 'Cannot delete the only payment method. Add another payment method first.' 
      });
    }

    // If this was the default payment method, set another one as default
    if (paymentMethod.is_default_for_artist) {
      const otherPaymentMethod = await PaymentMethod.findOne({
        where: { 
          artist_id: artistId,
          id: { [require('sequelize').Op.ne]: paymentMethodIdNum }
        }
      });

      if (otherPaymentMethod) {
        await otherPaymentMethod.update({ is_default_for_artist: true });
      }
    }

    await paymentMethod.destroy();

    res.json({
      message: 'Payment method deleted successfully'
    });
  } catch (error) {
    console.error('Delete payment method error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const setDefaultPaymentMethod = async (req: AuthRequest, res: Response) => {
  try {
    const { id, paymentMethodId } = req.params;
    const artistId = parseInt(id as string, 10);
    const paymentMethodIdNum = parseInt(paymentMethodId as string, 10);

    // Verify artist belongs to user's brand (or a child brand for admins)
    const childBrandsForSetDefaultPM = req.user.is_admin
      ? await Brand.findAll({ where: { parent_brand: req.user.brand_id }, attributes: ['id'] })
      : [];
    const allowedBrandIdsForSetDefaultPM = [req.user.brand_id, ...childBrandsForSetDefaultPM.map((b: any) => b.id)];

    const artist = await Artist.findOne({
      where: {
        id: artistId,
        brand_id: { [Op.in]: allowedBrandIdsForSetDefaultPM }
      }
    });

    if (!artist) {
      return res.status(404).json({ error: 'Artist not found' });
    }

    if (artist.brand_id !== req.user.brand_id) {
      return res.status(403).json({ error: 'Read-only access: this artist belongs to a sub-label' });
    }

    if (await isArtistLocked(artist, artist.brand_id)) {
      return res.status(403).json({ error: 'This artist is locked due to plan limits and cannot be modified' });
    }

    // Find the payment method
    const paymentMethod = await PaymentMethod.findOne({
      where: {
        id: paymentMethodIdNum,
        artist_id: artistId
      }
    });

    if (!paymentMethod) {
      return res.status(404).json({ error: 'Payment method not found' });
    }

    // Remove default from all other payment methods for this artist
    await PaymentMethod.update(
      { is_default_for_artist: false },
      { where: { artist_id: artistId } }
    );

    // Set this payment method as default
    await paymentMethod.update({ is_default_for_artist: true });

    res.json({
      message: 'Default payment method updated successfully',
      payment_method: paymentMethod
    });
  } catch (error) {
    console.error('Set default payment method error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Get artist documents
export const getArtistDocuments = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const artistId = parseInt(id as string, 10);

    // Verify artist exists and user has access (including child brands for admins)
    const childBrandsForDocs = req.user.is_admin
      ? await Brand.findAll({ where: { parent_brand: req.user.brand_id }, attributes: ['id'] })
      : [];
    const allowedBrandIdsForDocs = [req.user.brand_id, ...childBrandsForDocs.map((b: any) => b.id)];

    const artist = await Artist.findOne({
      where: {
        id: artistId,
        brand_id: { [Op.in]: allowedBrandIdsForDocs }
      }
    });

    if (!artist) {
      return res.status(404).json({ error: 'Artist not found' });
    }

    const documents = await ArtistDocument.findAll({
      where: { artist_id: artistId },
      order: [['date_uploaded', 'DESC']],
      attributes: ['id', 'title', 'path', 'date_uploaded']
    });

    // Transform the response to match frontend expectations
    const transformedDocuments = documents.map(doc => {
      // Extract filename from S3 URL or use the path directly if it's already a filename
      let filename;
      let documentUrl;
      
      try {
        const url = new URL(doc.path);
        filename = path.basename(url.pathname);
        // For S3 URLs, use the direct S3 URL
        documentUrl = doc.path;
      } catch (e) {
        filename = path.basename(doc.path);
        // For local files (legacy), use relative path
        documentUrl = doc.path;
      }
      
      return {
        id: doc.id,
        title: doc.title || filename,
        filename: filename,
        upload_date: doc.date_uploaded,
        url: documentUrl
      };
    });

    res.json({ documents: transformedDocuments });
  } catch (error) {
    console.error('Get artist documents error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Upload artist document
export const uploadArtistDocument = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const artistId = parseInt(id as string, 10);
    
    // Validate request body exists
    if (!req.body || typeof req.body !== 'object') {
      return res.status(400).json({ error: 'Request body is required' });
    }
    
    const { title } = req.body;

    // Verify artist exists and user has access (including child brands for admins)
    const childBrandsForUploadDoc = req.user.is_admin
      ? await Brand.findAll({ where: { parent_brand: req.user.brand_id }, attributes: ['id'] })
      : [];
    const allowedBrandIdsForUploadDoc = [req.user.brand_id, ...childBrandsForUploadDoc.map((b: any) => b.id)];

    const artist = await Artist.findOne({
      where: {
        id: artistId,
        brand_id: { [Op.in]: allowedBrandIdsForUploadDoc }
      }
    });

    if (!artist) {
      return res.status(404).json({ error: 'Artist not found' });
    }

    if (artist.brand_id !== req.user.brand_id) {
      return res.status(403).json({ error: 'Read-only access: this artist belongs to a sub-label' });
    }

    if (await isArtistLocked(artist, artist.brand_id)) {
      return res.status(403).json({ error: 'This artist is locked due to plan limits and cannot be modified' });
    }

    if (!req.file) {
      return res.status(400).json({ error: 'No document uploaded' });
    }

    if (!title || title.trim() === '') {
      return res.status(400).json({ error: 'Document title is required' });
    }

    // Generate unique filename
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    const extension = path.extname(req.file.originalname);
    const fileName = `artist-document-${id}-${uniqueSuffix}${extension}`;

    // Check storage limit before uploading
    const docStorageCheck = await checkStorageLimitForBrand(req.user.brand_id, req.file.size);
    if (!docStorageCheck.allowed) {
      return res.status(402).json({ error: 'LIMIT_REACHED', limit_type: 'storage' });
    }

    try {
      // Upload to S3
      const result = await uploadToS3({
        Bucket: process.env.S3_BUCKET!,
        Key: fileName,
        Body: req.file.buffer,
        ContentType: req.file.mimetype
      });

      // Save to database with S3 URL and file size
      const artistDocument = await ArtistDocument.create({
        title: title.trim(),
        path: result.Location,
        artist_id: parseInt(id as string),
        date_uploaded: new Date(),
        file_size: req.file.size,
      });

      res.json({
        success: true,
        message: 'Document uploaded successfully',
        document: {
          id: artistDocument.id,
          title: artistDocument.title,
          filename: fileName,
          upload_date: artistDocument.date_uploaded,
          url: result.Location
        }
      });
    } catch (uploadError) {
      console.error('S3 upload error:', uploadError);
      return res.status(500).json({ error: 'Failed to upload document to S3' });
    }
  } catch (error) {
    console.error('Upload artist document error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Delete artist document
export const deleteArtistDocument = async (req: AuthRequest, res: Response) => {
  try {
    const { id, documentId } = req.params;
    const artistId = parseInt(id as string, 10);
    const documentIdNum = parseInt(documentId as string, 10);

    // Verify artist exists and user has access (including child brands for admins)
    const childBrandsForDeleteDoc = req.user.is_admin
      ? await Brand.findAll({ where: { parent_brand: req.user.brand_id }, attributes: ['id'] })
      : [];
    const allowedBrandIdsForDeleteDoc = [req.user.brand_id, ...childBrandsForDeleteDoc.map((b: any) => b.id)];

    const artist = await Artist.findOne({
      where: {
        id: artistId,
        brand_id: { [Op.in]: allowedBrandIdsForDeleteDoc }
      }
    });

    if (!artist) {
      return res.status(404).json({ error: 'Artist not found' });
    }

    if (artist.brand_id !== req.user.brand_id) {
      return res.status(403).json({ error: 'Read-only access: this artist belongs to a sub-label' });
    }

    if (await isArtistLocked(artist, artist.brand_id)) {
      return res.status(403).json({ error: 'This artist is locked due to plan limits and cannot be modified' });
    }

    // Find the document
    const document = await ArtistDocument.findOne({
      where: {
        id: documentIdNum,
        artist_id: artistId
      }
    });

    if (!document) {
      return res.status(404).json({ error: 'Document not found' });
    }

    // Delete the file from S3
    try {
      // Extract the key from the S3 URL
      const url = new URL(document.path);
      const key = url.pathname.substring(1); // Remove leading '/'

      await deleteFromS3({
        Bucket: process.env.S3_BUCKET!,
        Key: key
      });
    } catch (fileError) {
      console.error('Error deleting file from S3:', fileError);
      // Continue with database deletion even if S3 deletion fails
    }

    // Delete from database
    await document.destroy();

    res.json({
      success: true,
      message: 'Document deleted successfully'
    });
  } catch (error) {
    console.error('Delete artist document error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Update EPK settings
export const updateEPKSettings = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const artistId = parseInt(id as string, 10);
    const { epk_template } = req.body;

    const childBrandsForEPK = req.user.is_admin
      ? await Brand.findAll({ where: { parent_brand: req.user.brand_id }, attributes: ['id'] })
      : [];
    const allowedBrandIdsForEPK = [req.user.brand_id, ...childBrandsForEPK.map((b: any) => b.id)];

    // Check if user has access to this artist
    const writeAccess = await checkArtistWriteAccess(artistId, req.user.id, req.user.brand_id, req.user.is_admin, allowedBrandIdsForEPK);
    if (writeAccess.status === 'not_found') {
      return res.status(404).json({ error: 'Artist not found or access denied' });
    }
    if (writeAccess.status === 'forbidden') {
      return res.status(403).json({ error: writeAccess.reason });
    }
    const artist = writeAccess.artist;

    if (artist.brand_id !== req.user.brand_id) {
      return res.status(403).json({ error: 'Read-only access: this artist belongs to a sub-label' });
    }

    if (await isArtistLocked(artist, artist.brand_id)) {
      return res.status(403).json({ error: 'This artist is locked due to plan limits and cannot be modified' });
    }

    // Build update object based on provided fields
    const updateData: any = {};

    // Handle epk_template if provided
    if (epk_template !== undefined && epk_template !== null) {
      const templateValue = parseInt(epk_template, 10);

      // Validate template value (0 = disabled, 1 or 2 = active templates)
      if (![0, 1, 2].includes(templateValue)) {
        return res.status(400).json({ error: 'EPK template must be 0, 1, or 2' });
      }

      updateData.epk_template = templateValue;
    }

    // Add additional EPK settings here in the future
    // Example:
    // if (epk_show_releases !== undefined) {
    //   updateData.epk_show_releases = epk_show_releases;
    // }

    // Check if there's anything to update
    if (Object.keys(updateData).length === 0) {
      return res.status(400).json({ error: 'No EPK settings provided to update' });
    }

    // Update the EPK settings
    await artist.update(updateData);

    res.json({
      success: true,
      message: 'EPK settings updated successfully',
      settings: updateData
    });
  } catch (error) {
    console.error('Update EPK settings error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};