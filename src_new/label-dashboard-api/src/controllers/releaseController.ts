import { Request, Response } from 'express';
import axios from 'axios';
import { fn, col, literal, Op } from 'sequelize';
import { sequelize } from '../config/database';
import { Release, Artist, ReleaseArtist, Brand, Earning, RecuperableExpense, Song, ReleaseSong, SongCollaborator, SongAuthor, SongComposer, Songwriter, ArtistAccess, User, Royalty, Domain, Product } from '../models';
import path from 'path';
import type { ZipArchive as ZipArchiveType } from 'archiver';
const getZipArchive = async (opts: ConstructorParameters<typeof ZipArchiveType>[0]): Promise<ZipArchiveType> => {
  const { ZipArchive } = await import('archiver');
  return new ZipArchive(opts);
};
import { Document, Packer, Paragraph, TextRun, ExternalHyperlink, Table, TableRow, TableCell, WidthType, BorderStyle, ShadingType, HeightRule, TableLayoutType, LineRuleType } from 'docx';
import { sendReleaseSubmissionNotification, sendReleasePendingNotification } from '../utils/emailService';
import { createNotificationsForUsers, getBrandAdminUserIds, getBrandAndParentAdminUserIds, getArtistTeamUserIds } from '../utils/notificationService';
import { uploadToS3, deleteFromS3, headS3Object, getS3ObjectStream } from '../utils/s3Service';
import { getEffectiveLimitsForBrand, checkStorageLimitForBrand } from '../services/subscriptionService';
import { getLockedArtistIds } from '../utils/artistUtils';
import { canAccessRelease, getAccessibleArtistIds, getAccessibleReleaseIds } from '../utils/artistAccess';

interface AuthRequest extends Request {
  user?: any;
  file?: Express.Multer.File;
}

// Returns IDs of all direct child brands for the given brand
async function getChildBrandIds(brandId: number): Promise<number[]> {
  const children = await Brand.findAll({ where: { parent_brand: brandId }, attributes: ['id'] });
  return children.map((b: any) => b.id);
}

export const getReleases = async (req: AuthRequest, res: Response) => {
  try {
    const { child_brand_id } = req.query;

    let brandId = req.user.brand_id;
    const isAdmin = req.user.is_admin;
    const accessibleIds = isAdmin ? [] : await getAccessibleReleaseIds(req.user);
    const financeIds = new Set(isAdmin ? [] : await getAccessibleReleaseIds(req.user, 'can_view_royalties'));

    if (child_brand_id) {
      // Verify the requested brand is a direct child of the authenticated user's brand
      const childBrand = await Brand.findOne({
        where: { id: parseInt(child_brand_id as string), parent_brand: req.user.brand_id }
      });
      if (!childBrand) {
        return res.status(403).json({ error: 'Access denied: not a direct child brand' });
      }
      brandId = (childBrand as any).id;
    }

    const [rawReleases, lockedIds] = await Promise.all([
      Release.findAll({
        where: { brand_id: brandId, ...(isAdmin ? {} : { id: { [Op.in]: accessibleIds } }) },
        include: [
          { model: Brand, as: 'brand' },
          {
            model: Artist,
            as: 'artists',
            through: { attributes: ['streaming_royalty_percentage', 'sync_royalty_percentage'] }
          },
          { model: Earning, as: 'earnings', separate: true },
          { model: RecuperableExpense, as: 'expenses', separate: true }
        ],
        order: [['release_date', 'DESC']]
      }),
      getLockedArtistIds(brandId),
    ]);

    // Exclude releases where every associated artist is locked.
    // If a release has at least one non-locked artist it remains available.
    const releases = lockedIds.size === 0
      ? rawReleases
      : rawReleases.filter((release: any) => {
          const artists: any[] = release.artists || [];
          return artists.length === 0 || artists.some((a: any) => !lockedIds.has(a.id));
        });

    res.json({
      releases: isAdmin ? releases : releases.map((release: any) =>
        financeIds.has(release.id) ? release : { ...release.toJSON(), earnings: [], expenses: [] }),
    });
  } catch (error) {
    console.error('Get releases error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const getRelease = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const releaseId = parseInt(id as string, 10);

    if (isNaN(releaseId)) {
      return res.status(400).json({ error: 'Invalid release ID' });
    }

    const childBrandIds = req.user.is_admin ? await getChildBrandIds(req.user.brand_id) : [];
    const allowedBrandIds = [req.user.brand_id, ...childBrandIds];

    const release = await Release.findOne({
      where: {
        id: releaseId,
        brand_id: { [Op.in]: allowedBrandIds }
      },
      attributes: [
        'id', 'title', 'catalog_no', 'UPC', 'spotify_link', 'apple_music_link',
        'youtube_link', 'release_date', 'status', 'cover_art', 'description',
        'liner_notes', 'brand_id'
      ],
      include: [
        { model: Brand, as: 'brand' },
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
              model: SongCollaborator,
              as: 'collaborators',
              separate: true,
              include: [{ model: Artist, as: 'artist' }]
            },
            {
              model: SongAuthor,
              as: 'authors',
              separate: true,
              include: [{ model: Songwriter, as: 'songwriter' }]
            },
            {
              model: SongComposer,
              as: 'composers',
              separate: true,
              include: [{ model: Songwriter, as: 'songwriter' }]
            }
          ]
        },
        { model: Earning, as: 'earnings', separate: true },
        { model: RecuperableExpense, as: 'expenses', separate: true }
      ]
    });

    if (!release) {
      return res.status(404).json({ error: 'Release not found' });
    }

    // Flatten track_number from join table and sort songs
    const releaseJson = release.toJSON() as any;

    if (releaseJson.songs) {
      releaseJson.songs = releaseJson.songs
        .map((song: any) => ({
          ...song,
          track_number: song.release_song?.track_number ?? song.track_number,
          release_song: undefined
        }))
        .sort((a: any, b: any) => (a.track_number || 0) - (b.track_number || 0));
    }

    // Annotate each artist with their locked status
    if (releaseJson.artists && releaseJson.artists.length > 0) {
      const lockedIds = await getLockedArtistIds(req.user.brand_id);
      releaseJson.artists = releaseJson.artists.map((a: any) => ({
        ...a,
        locked: lockedIds.has(a.id)
      }));
    }

    if (!(await canAccessRelease(req.user, releaseId, 'can_view_royalties'))) {
      releaseJson.earnings = [];
      releaseJson.expenses = [];
    }

    res.json({ release: releaseJson });
  } catch (error) {
    console.error('Get release error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Only admins set royalty splits. Artists added by anyone else start at 0% until an admin sets them (merch keeps its default).
const NO_SPLITS = {
  streaming_royalty_percentage: 0,
  streaming_royalty_type: 'Revenue',
  sync_royalty_percentage: 0,
  sync_royalty_type: 'Revenue',
  download_royalty_percentage: 0,
  download_royalty_type: 'Revenue',
  physical_royalty_percentage: 0,
  physical_royalty_type: 'Revenue'
} as const;

export const createRelease = async (req: AuthRequest, res: Response) => {
  try {
    // Validate request body exists
    if (!req.body || typeof req.body !== 'object') {
      return res.status(400).json({ error: 'Request body is required' });
    }

    let {
      title,
      catalog_no,
      UPC,
      spotify_link,
      apple_music_link,
      youtube_link,
      release_date,
      status,
      description,
      liner_notes,
    } = req.body;

    // Parse artists early — multipart form data sends it as a JSON string
    let artists = req.body.artists;
    if (typeof artists === 'string') {
      try { artists = JSON.parse(artists); } catch { artists = null; }
    }

    // Without one of their own artists on it, a non-admin couldn't open the release they create
    if (!req.user.is_admin) {
      const accessibleIds = await getAccessibleArtistIds(req.user);
      if (!Array.isArray(artists) || !artists.some((a: any) => accessibleIds.includes(Number(a?.artist_id)))) {
        return res.status(403).json({ error: 'Add at least one artist you have access to' });
      }
    }

    // Auto-generate catalog number for non-admins if not provided
    if (!catalog_no) {
      if (!req.user.is_admin) {
        // Generate catalog number for non-admin submissions
        const lastRelease = await Release.findOne({
          where: { brand_id: req.user.brand_id },
          order: [['id', 'DESC']]
        });

        let nextNumber = 1;
        if (lastRelease && lastRelease.catalog_no) {
          const match = lastRelease.catalog_no.match(/(\d+)$/);
          if (match) {
            nextNumber = parseInt(match[1], 10) + 1;
          }
        }

        catalog_no = `TBD${String(nextNumber).padStart(3, '0')}`;
      } else {
        return res.status(400).json({ error: 'Catalog number is required for admin' });
      }
    }

    // Check if catalog number already exists
    const existingRelease = await Release.findOne({
      where: { catalog_no }
    });

    if (existingRelease) {
      return res.status(409).json({ error: 'Catalog number already exists' });
    }

    // Enforce plan releases-per-artist limit.
    // Draft and For Submission releases don't count — only Live and Pending do.
    // Only check if the release is being created directly in a counted status.
    const COUNTED_RELEASE_STATUSES = ['Live', 'Pending'];
    const creationStatus = req.body.status || 'Draft';
    if (artists && artists.length > 0 && COUNTED_RELEASE_STATUSES.includes(creationStatus)) {
      const limits = await getEffectiveLimitsForBrand(req.user.brand_id);
      if (limits && limits.limit_releases_per_artist !== null) {
        const artistIds = artists.map((a: any) => a.artist_id).filter(Boolean);
        for (const artistId of artistIds) {
          const releaseCount = await ReleaseArtist.count({
            where: { artist_id: artistId },
            include: [{ model: Release, as: 'release', where: { status: { [Op.in]: COUNTED_RELEASE_STATUSES } }, required: true }],
          });
          if (releaseCount >= limits.limit_releases_per_artist) {
            return res.status(402).json({
              error: 'LIMIT_REACHED',
              limit_type: 'releases_per_artist',
              limit: limits.limit_releases_per_artist,
            });
          }
        }
      }
    }

    // Block creating releases for locked or inactive artists
    if (artists && artists.length > 0) {
      const artistIds = artists.map((a: any) => a.artist_id).filter(Boolean);
      if (artistIds.length > 0) {
        const [lockedIds, inactiveArtists] = await Promise.all([
          getLockedArtistIds(req.user.brand_id),
          Artist.findAll({ where: { id: artistIds, status: 'Inactive' }, attributes: ['id'] }),
        ]);
        const inactiveIds = new Set(inactiveArtists.map((a: any) => a.id));
        if (artistIds.some((id: number) => lockedIds.has(id) || inactiveIds.has(id))) {
          return res.status(403).json({ error: 'Cannot create a release for a locked or inactive artist' });
        }
      }
    }

    // Handle cover art file upload to S3
    let coverArtUrl = null;
    let coverArtFileSize: number | undefined;
    if (req.file) {
      const storageCheck = await checkStorageLimitForBrand(req.user.brand_id, req.file.size);
      if (!storageCheck.allowed) {
        return res.status(402).json({ error: 'LIMIT_REACHED', limit_type: 'storage' });
      }
      try {
        // Generate unique filename for S3
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
        const extension = path.extname(req.file.originalname);
        const fileName = `cover-art/${catalog_no}-${uniqueSuffix}${extension}`;

        // Upload to S3
        const result = await uploadToS3({
          Bucket: process.env.S3_BUCKET!,
          Key: fileName,
          Body: req.file.buffer,
          ContentType: req.file.mimetype
        });
        coverArtUrl = result.Location;
        coverArtFileSize = req.file.size;
      } catch (uploadError) {
        console.error('S3 upload error:', uploadError);
        return res.status(500).json({ error: 'Failed to upload cover art' });
      }
    }

    // Set default status based on user role
    if (!status) {
      status = req.user.is_admin ? 'Pending' : 'Draft';
    }

    const release = await Release.create({
      title,
      catalog_no,
      UPC: req.user.is_admin ? UPC : null,
      spotify_link: req.user.is_admin ? spotify_link : null,
      apple_music_link: req.user.is_admin ? apple_music_link : null,
      youtube_link: req.user.is_admin ? youtube_link : null,
      release_date,
      status,
      cover_art: coverArtUrl,
      cover_art_file_size: coverArtFileSize,
      description,
      liner_notes,
      brand_id: req.user.brand_id
    });

    // Add artist associations if provided
    let parsedArtists = artists;
    if (typeof artists === 'string') {
      try {
        parsedArtists = JSON.parse(artists);
      } catch (error) {
        parsedArtists = null;
      }
    }

    if (parsedArtists && Array.isArray(parsedArtists)) {
      for (const artistData of parsedArtists) {
        // For admins, use provided royalty percentages; for non-admins, ignore them and use 0
        const royaltyData = req.user.is_admin ? {
          streaming_royalty_percentage: artistData.streaming_royalty_percentage || 0.5,
          streaming_royalty_type: artistData.streaming_royalty_type || 'Revenue',
          sync_royalty_percentage: artistData.sync_royalty_percentage || 0.5,
          sync_royalty_type: artistData.sync_royalty_type || 'Revenue',
          download_royalty_percentage: artistData.download_royalty_percentage || 0.5,
          download_royalty_type: artistData.download_royalty_type || 'Revenue',
          physical_royalty_percentage: artistData.physical_royalty_percentage || 0.2,
          physical_royalty_type: artistData.physical_royalty_type || 'Revenue'
        } : NO_SPLITS;

        await ReleaseArtist.create({
          release_id: release.id,
          artist_id: artistData.artist_id,
          ...royaltyData
        });
      }
    }

    // Fetch the complete release with associations
    const completeRelease = await Release.findByPk(release.id, {
      include: [
        { 
          model: Artist, 
          as: 'artists',
          through: { attributes: ['streaming_royalty_percentage', 'sync_royalty_percentage'] }
        }
      ]
    });

    res.status(201).json({
      message: 'Release created successfully',
      release: completeRelease
    });
  } catch (error) {
    console.error('Create release error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const updateRelease = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const releaseId = parseInt(id as string, 10);
    
    if (isNaN(releaseId)) {
      return res.status(400).json({ error: 'Invalid release ID' });
    }

    // Validate request body exists
    if (!req.body || typeof req.body !== 'object') {
      return res.status(400).json({ error: 'Request body is required' });
    }

    const {
      title,
      catalog_no,
      UPC,
      spotify_link,
      apple_music_link,
      youtube_link,
      release_date,
      status,
      description,
      liner_notes,
      artists // Array of { artist_id, royalty_percentages } for updating splits
    } = req.body;

    // Handle cover art file upload to S3
    let coverArtUrl = null;
    let newCoverArtFileSize: number | undefined;
    if (req.file) {
      const storageCheck = await checkStorageLimitForBrand(req.user.brand_id, req.file.size);
      if (!storageCheck.allowed) {
        return res.status(402).json({ error: 'LIMIT_REACHED', limit_type: 'storage' });
      }
      try {
        // Generate unique filename for S3
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
        const extension = path.extname(req.file.originalname);
        const fileName = `cover-art/${releaseId}-${uniqueSuffix}${extension}`;

        // Upload to S3
        const result = await uploadToS3({
          Bucket: process.env.S3_BUCKET!,
          Key: fileName,
          Body: req.file.buffer,
          ContentType: req.file.mimetype
        });
        coverArtUrl = result.Location;
        newCoverArtFileSize = req.file.size;
      } catch (uploadError) {
        console.error('S3 upload error:', uploadError);
        return res.status(500).json({ error: 'Failed to upload cover art' });
      }
    }

    const childBrandIdsForUpdate = req.user.is_admin ? await getChildBrandIds(req.user.brand_id) : [];
    const allowedBrandIdsForUpdate = [req.user.brand_id, ...childBrandIdsForUpdate];

    const release = await Release.findOne({
      where: {
        id: releaseId,
        brand_id: { [Op.in]: allowedBrandIdsForUpdate }
      }
    });

    if (!release) {
      return res.status(404).json({ error: 'Release not found' });
    }

    let parsedArtists = artists;
    if (typeof artists === 'string') {
      try {
        parsedArtists = JSON.parse(artists);
      } catch (error) {
        parsedArtists = null;
      }
    }

    // Removing an artist deletes their split, so non-admins can only change the artists on a draft
    if (!req.user.is_admin && Array.isArray(parsedArtists)) {
      if (release.status !== 'Draft') {
        return res.status(403).json({ error: 'Cannot change the artists on non-draft releases. Contact your label administrator.' });
      }
      const accessibleIds = await getAccessibleArtistIds(req.user);
      if (!parsedArtists.some((a: any) => accessibleIds.includes(Number(a?.artist_id)))) {
        return res.status(403).json({ error: 'Keep at least one artist you have access to' });
      }
    }

    // Block adding locked or inactive artists as new collaborators.
    // Editing a release that already has locked/inactive collaborators is allowed.
    const parsedArtistsForLockCheck = typeof artists === 'string' ? (() => { try { return JSON.parse(artists); } catch { return null; } })() : artists;
    if (Array.isArray(parsedArtistsForLockCheck) && parsedArtistsForLockCheck.length > 0) {
      const incomingArtistIds: number[] = parsedArtistsForLockCheck.map((a: any) => a.artist_id).filter(Boolean);
      if (incomingArtistIds.length > 0) {
        const [lockedIds, existingReleaseArtists, inactiveArtists] = await Promise.all([
          getLockedArtistIds(req.user.brand_id),
          ReleaseArtist.findAll({ where: { release_id: releaseId } }),
          Artist.findAll({ where: { id: incomingArtistIds, status: 'Inactive' }, attributes: ['id'] }),
        ]);
        const existingArtistIds = new Set(existingReleaseArtists.map((ra: any) => ra.artist_id));
        const inactiveIds = new Set(inactiveArtists.map((a: any) => a.id));
        const hasNewRestrictedArtist = incomingArtistIds.some(
          (id: number) => (lockedIds.has(id) || inactiveIds.has(id)) && !existingArtistIds.has(id)
        );
        if (hasNewRestrictedArtist) {
          return res.status(403).json({ error: 'Cannot add a locked or inactive artist as a collaborator' });
        }
      }
    }

    // Save original status before update for email notification check
    const originalStatus = release.status;

    // Check per-artist release limit when transitioning from a free status into a counted status.
    // Free: Draft, For Submission, Taken Down. Counted: Live, Pending.
    const COUNTED_STATUSES = ['Live', 'Pending'];
    const FREE_STATUSES = ['Draft', 'For Submission', 'Taken Down'];
    if (status && FREE_STATUSES.includes(originalStatus) && COUNTED_STATUSES.includes(status) && req.user.is_admin) {
      const limits = await getEffectiveLimitsForBrand(req.user.brand_id);
      if (limits && limits.limit_releases_per_artist !== null) {
        const releaseArtists = await ReleaseArtist.findAll({ where: { release_id: releaseId } });
        for (const ra of releaseArtists) {
          const releaseCount = await ReleaseArtist.count({
            where: { artist_id: (ra as any).artist_id },
            include: [{ model: Release, as: 'release', attributes: [], where: { status: { [Op.in]: COUNTED_STATUSES } }, required: true }],
          });
          if (releaseCount >= limits.limit_releases_per_artist) {
            return res.status(402).json({ error: 'LIMIT_REACHED', limit_type: 'releases_per_artist', limit: limits.limit_releases_per_artist });
          }
        }
      }
    }

    // Delete old cover art from S3 if new one is uploaded
    if (coverArtUrl && release.cover_art && release.cover_art.startsWith('https://')) {
      try {
        const oldUrl = new URL(release.cover_art);
        const oldKey = oldUrl.pathname.substring(1);
        
        await deleteFromS3({
          Bucket: process.env.S3_BUCKET!,
          Key: oldKey
        });
      } catch (deleteError) {
        console.error('Error deleting old cover art:', deleteError);
      }
    }

    // Prepare update data based on user role
    const updateData: any = {
      title: title || release.title,
      release_date: release_date !== undefined ? release_date : release.release_date,
      cover_art: coverArtUrl || release.cover_art,
      cover_art_file_size: newCoverArtFileSize !== undefined ? newCoverArtFileSize : release.cover_art_file_size,
      description: description !== undefined ? description : release.description,
      liner_notes: liner_notes !== undefined ? liner_notes : release.liner_notes
    };

    // Only allow admins to update these fields
    if (req.user.is_admin) {
      updateData.catalog_no = catalog_no !== undefined ? catalog_no : release.catalog_no;
      updateData.UPC = UPC !== undefined ? UPC : release.UPC;
      updateData.spotify_link = spotify_link !== undefined ? spotify_link : release.spotify_link;
      updateData.apple_music_link = apple_music_link !== undefined ? apple_music_link : release.apple_music_link;
      updateData.youtube_link = youtube_link !== undefined ? youtube_link : release.youtube_link;
      updateData.status = status || release.status;
    } else {
      // Allow non-admins to submit drafts for review
      if (status === 'For Submission' && release.status === 'Draft') {
        // Block submission only if all release artists are locked or deactivated
        const raRecords = await ReleaseArtist.findAll({ where: { release_id: releaseId } });
        if (raRecords.length > 0) {
          const artistIds = raRecords.map((ra: any) => ra.artist_id);
          const [lockedIds, artistRecords] = await Promise.all([
            getLockedArtistIds(req.user.brand_id),
            Artist.findAll({ where: { id: artistIds }, attributes: ['id', 'status'] })
          ]);
          const allRestricted = artistRecords.every((a: any) =>
            lockedIds.has(a.id) || a.status === 'Inactive'
          );
          if (allRestricted) {
            return res.status(403).json({ error: 'Cannot submit a release for a locked or deactivated artist' });
          }
        }
        updateData.status = 'For Submission';
      }
    }

    await release.update(updateData);

    if (Array.isArray(parsedArtists) && !req.user.is_admin) {
      // Change who is on the release, but leave existing splits alone
      const artistIds = [...new Set(parsedArtists.map((a: any) => Number(a?.artist_id)).filter(Boolean))];
      const existing = await ReleaseArtist.findAll({ where: { release_id: releaseId }, attributes: ['artist_id'] });
      const existingIds = existing.map(ra => ra.artist_id);

      await ReleaseArtist.destroy({ where: { release_id: releaseId, artist_id: { [Op.notIn]: artistIds } } });
      for (const artistId of artistIds.filter(artistId => !existingIds.includes(artistId))) {
        await ReleaseArtist.create({ release_id: releaseId, artist_id: artistId, ...NO_SPLITS });
      }
    } else if (Array.isArray(parsedArtists)) {
      // Validate that royalty percentages add up correctly
      const totalStreamingRoyalty = parsedArtists.reduce((sum, artist) => 
        sum + (artist.streaming_royalty_percentage || 0), 0);
      
      if (totalStreamingRoyalty > 1.0) {
        return res.status(400).json({ 
          error: 'Total streaming royalty percentages cannot exceed 100%' 
        });
      }

      // Remove existing artist associations
      await ReleaseArtist.destroy({
        where: { release_id: releaseId }
      });

      // Add updated artist associations
      for (const artistData of parsedArtists) {
        await ReleaseArtist.create({
          release_id: releaseId,
          artist_id: artistData.artist_id,
          streaming_royalty_percentage: artistData.streaming_royalty_percentage ?? 0.5,
          streaming_royalty_type: artistData.streaming_royalty_type || 'Revenue',
          sync_royalty_percentage: artistData.sync_royalty_percentage ?? 0.5,
          sync_royalty_type: artistData.sync_royalty_type || 'Revenue',
          download_royalty_percentage: artistData.download_royalty_percentage ?? 0.5,
          download_royalty_type: artistData.download_royalty_type || 'Revenue',
          physical_royalty_percentage: artistData.physical_royalty_percentage ?? 0.2,
          physical_royalty_type: artistData.physical_royalty_type || 'Revenue'
        });
      }
    }

    // Fetch updated release with all associations
    const updatedRelease = await Release.findByPk(id as string, {
      include: [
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
              model: SongCollaborator,
              as: 'collaborators',
              separate: true,
              include: [{ model: Artist, as: 'artist' }]
            },
            {
              model: SongAuthor,
              as: 'authors',
              separate: true,
              include: [{ model: Songwriter, as: 'songwriter' }]
            },
            {
              model: SongComposer,
              as: 'composers',
              separate: true,
              include: [{ model: Songwriter, as: 'songwriter' }]
            }
          ]
        }
      ]
    });

    // Send email notification if release was submitted for review
    if (originalStatus === 'Draft' && updateData.status === 'For Submission') {
      try {
        // Get track count for the notification
        const trackCount = await ReleaseSong.count({
          where: { release_id: release.id }
        });

        // Get artist names from the updated release
        const artistNames = updatedRelease?.artists?.map((a: any) => a.name).join(', ') || 'Unknown Artist';

        // Send notification to admins
        await sendReleaseSubmissionNotification(
          {
            id: updatedRelease!.id,
            title: updatedRelease!.title,
            catalog_no: updatedRelease!.catalog_no,
            release_date: updatedRelease!.release_date.toString(),
            track_count: trackCount
          },
          artistNames,
          req.user.brand_id
        );

        // Create in-app notifications for brand admins and parent brand admins
        const releaseBrandId = (release as any).brand_id ?? req.user.brand_id;
        const adminIds = await getBrandAndParentAdminUserIds(releaseBrandId);
        await createNotificationsForUsers(adminIds, req.user.brand_id, 'release_submitted', `Release submitted: ${updatedRelease!.title}`, `By ${artistNames}`, `/music/releases/edit/${updatedRelease!.id}`);
      } catch (emailError) {
        console.error('Error sending release submission notification:', emailError);
        // Don't fail the request if email fails
      }
    }

    // Send email notification to artist team members if release status changed to Pending
    if (originalStatus !== 'Pending' && updateData.status === 'Pending') {
      try {
        // Get track count for the notification
        const trackCount = await ReleaseSong.count({
          where: { release_id: release.id }
        });

        // Get artist names from the updated release
        const artistNames = updatedRelease?.artists?.map((a: any) => a.name).join(', ') || 'Unknown Artist';

        // Get all artist IDs associated with this release
        const artistIds = updatedRelease?.artists?.map((a: any) => a.id) || [];

        // Get all team members for all artists on this release
        const artistAccessRecords = await ArtistAccess.findAll({
          where: {
            artist_id: artistIds,
            status: 'Accepted'
          },
          include: [{ model: User, as: 'user' }]
        });

        // Get unique team member emails
        const teamEmails = [...new Set(
          artistAccessRecords
            .filter(access => (access as any).user?.email_address)
            .map(access => (access as any).user!.email_address)
        )];

        // Send notification to team members
        await sendReleasePendingNotification(
          {
            id: updatedRelease!.id,
            title: updatedRelease!.title,
            catalog_no: updatedRelease!.catalog_no,
            release_date: updatedRelease!.release_date.toString(),
            track_count: trackCount
          },
          artistNames,
          teamEmails,
          req.user.brand_id
        );

        // Create in-app notifications for artist team members
        const uniqueTeamIds = [...new Set(artistAccessRecords.map((a: any) => a.user_id))];
        await createNotificationsForUsers(uniqueTeamIds, req.user.brand_id, 'release_pending', `Release is on the way: ${updatedRelease!.title}`, undefined, `/music/releases/edit/${updatedRelease!.id}`);
      } catch (emailError) {
        console.error('Error sending release pending notification:', emailError);
        // Don't fail the request if email fails
      }
    }

    res.json({
      message: 'Release updated successfully',
      release: updatedRelease
    });
  } catch (error) {
    console.error('Update release error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Toggle release exclude from EPK
export const toggleReleaseExcludeFromEPK = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const releaseId = parseInt(id as string, 10);

    if (isNaN(releaseId)) {
      return res.status(400).json({ error: 'Invalid release ID' });
    }

    // Find release and verify brand access
    const release = await Release.findOne({
      where: { 
        id: releaseId,
        brand_id: req.user.brand_id 
      }
    });

    if (!release) {
      return res.status(404).json({ error: 'Release not found' });
    }

    // Toggle the exclude_from_epk flag
    await release.update({ 
      exclude_from_epk: !release.exclude_from_epk 
    });

    res.json({
      success: true,
      exclude_from_epk: release.exclude_from_epk,
      message: release.exclude_from_epk ? 'Release excluded from EPK' : 'Release included in EPK'
    });
  } catch (error) {
    console.error('Toggle release exclude from EPK error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const deleteRelease = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const { id } = req.params;
    const releaseId = parseInt(id as string, 10);

    if (isNaN(releaseId)) {
      return res.status(400).json({ error: 'Invalid release ID' });
    }

    const release = await Release.findOne({
      where: {
        id: releaseId,
        brand_id: req.user.brand_id
      },
      include: [
        {
          model: Song,
          as: 'songs',
          through: { attributes: [] }
        }
      ]
    });

    if (!release) {
      return res.status(404).json({ error: 'Release not found' });
    }

    // Only allow deletion of Draft releases
    if (release.status !== 'Draft') {
      return res.status(400).json({ error: 'Only Draft releases can be deleted' });
    }

    // Get song objects linked to this release (for S3 cleanup)
    const linkedSongs: any[] = release.songs || [];
    const songIds = linkedSongs.map((song: any) => song.id);

    // Remove all release-song links for this release
    await ReleaseSong.destroy({ where: { release_id: releaseId } });

    // Find orphaned songs (no longer linked to any release) and delete them
    if (songIds.length > 0) {
      for (const song of linkedSongs) {
        const remainingLinks = await ReleaseSong.count({ where: { song_id: song.id } });
        if (remainingLinks === 0) {
          // Delete audio files from S3
          if (song.audio_file) {
            try {
              await deleteFromS3({ Bucket: process.env.S3_BUCKET_MASTERS!, Key: song.audio_file });
            } catch (s3Error) {
              console.error('S3 delete error (WAV):', s3Error);
            }
          }
          if (song.audio_file_mp3) {
            try {
              await deleteFromS3({ Bucket: process.env.S3_BUCKET_MASTERS!, Key: song.audio_file_mp3 });
            } catch (s3Error) {
              console.error('S3 delete error (MP3):', s3Error);
            }
          }
          // Delete song-related records
          await SongCollaborator.destroy({ where: { song_id: song.id } });
          await SongAuthor.destroy({ where: { song_id: song.id } });
          await SongComposer.destroy({ where: { song_id: song.id } });
          await Song.destroy({ where: { id: song.id } });
        }
      }
    }

    // 3. Delete royalties linked to earnings of this release
    const earnings = await Earning.findAll({ where: { release_id: releaseId } });
    const earningIds = earnings.map((e: any) => e.id);
    if (earningIds.length > 0) {
      await Royalty.destroy({ where: { earning_id: earningIds } });
    }

    // 4. Delete royalties directly linked to this release
    await Royalty.destroy({ where: { release_id: releaseId } });

    // 5. Delete earnings
    await Earning.destroy({ where: { release_id: releaseId } });

    // 6. Delete recuperable expenses
    await RecuperableExpense.destroy({ where: { release_id: releaseId } });

    // 7. Delete release-artist associations
    await ReleaseArtist.destroy({ where: { release_id: releaseId } });

    // 8. Delete cover art from S3
    if (release.cover_art && release.cover_art.startsWith('https://')) {
      try {
        const coverArtKey = new URL(release.cover_art).pathname.substring(1);
        await deleteFromS3({ Bucket: process.env.S3_BUCKET!, Key: coverArtKey });
      } catch (s3Error) {
        console.error('S3 delete error (cover art):', s3Error);
      }
    }

    // 9. Finally, delete the release itself
    await release.destroy();

    res.json({ message: 'Release deleted successfully' });
  } catch (error) {
    console.error('Delete release error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const getReleaseEarnings = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const releaseId = parseInt(id as string, 10);
    
    if (isNaN(releaseId)) {
      return res.status(400).json({ error: 'Invalid release ID' });
    }

    const release = await Release.findOne({
      where: { 
        id: releaseId,
        brand_id: req.user.brand_id 
      }
    });

    if (!release) {
      return res.status(404).json({ error: 'Release not found' });
    }

    const earnings = await Earning.findAll({
      where: { release_id: releaseId },
      order: [['date_recorded', 'DESC']]
    });

    const totalEarnings = earnings.reduce((sum, earning) => sum + (earning.amount || 0), 0);

    res.json({
      release_id: releaseId,
      release_title: release.title,
      catalog_no: release.catalog_no,
      total_earnings: totalEarnings,
      earnings
    });
  } catch (error) {
    console.error('Get release earnings error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const getReleaseExpenses = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const releaseId = parseInt(id as string, 10);
    
    if (isNaN(releaseId)) {
      return res.status(400).json({ error: 'Invalid release ID' });
    }
    const page = parseInt(req.query.page as string) || 1;
    const limit = parseInt(req.query.limit as string) || 10;
    const offset = (page - 1) * limit;

    const childBrandIds = await getChildBrandIds(req.user.brand_id);
    const allowedBrandIds = [req.user.brand_id, ...childBrandIds];

    const release = await Release.findOne({
      where: {
        id: releaseId,
        brand_id: { [Op.in]: allowedBrandIds }
      }
    });

    if (!release) {
      return res.status(404).json({ error: 'Release not found' });
    }

    // All recuperable expenses (including merch for linked products) are keyed by release_id
    const expenseScope = { release_id: releaseId };

    // Get total count for pagination
    const totalCount = await RecuperableExpense.count({ where: expenseScope });

    // Get paginated expenses
    const expenses = await RecuperableExpense.findAll({
      where: expenseScope,
      include: [{ model: Product, as: 'product', required: false, attributes: ['id', 'name', 'sku'] }],
      order: [['date_recorded', 'DESC']],
      limit,
      offset
    });

    const totalExpenses = await RecuperableExpense.sum('expense_amount', { where: expenseScope });

    const totalPages = Math.ceil(totalCount / limit);

    res.json({
      release_id: releaseId,
      release_title: release.title,
      catalog_no: release.catalog_no,
      total_expenses: totalExpenses || 0,
      expenses,
      pagination: {
        current_page: page,
        total_pages: totalPages,
        total_count: totalCount,
        per_page: limit,
        has_next: page < totalPages,
        has_prev: page > 1
      }
    });
  } catch (error) {
    console.error('Get release expenses error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Add release expense
export const addReleaseExpense = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const { id } = req.params;
    const releaseId = parseInt(id as string, 10);
    
    if (isNaN(releaseId)) {
      return res.status(400).json({ error: 'Invalid release ID' });
    }

    // Validate request body exists
    if (!req.body || typeof req.body !== 'object') {
      return res.status(400).json({ error: 'Request body is required' });
    }

    const { 
      expense_description,
      expense_amount,
      date_recorded
    } = req.body;

    if (!expense_description || !expense_amount) {
      return res.status(400).json({ 
        error: 'Description and amount are required' 
      });
    }

    // Verify release belongs to user's brand
    const release = await Release.findOne({
      where: { 
        id: releaseId,
        brand_id: req.user.brand_id 
      }
    });

    if (!release) {
      return res.status(404).json({ error: 'Release not found' });
    }

    const expense = await RecuperableExpense.create({
      release_id: releaseId,
      expense_description,
      expense_amount: parseFloat(expense_amount),
      date_recorded: date_recorded ? new Date(date_recorded) : new Date(),
      brand_id: req.user.brand_id
    });

    res.status(201).json({
      message: 'Recuperable expense added successfully',
      expense
    });
  } catch (error) {
    console.error('Add release expense error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const generateCatalogNumber = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    
    if (!brandId) {
      return res.status(400).json({ error: 'Brand ID is required' });
    }

    // Get brand settings to retrieve catalog prefix
    const brand = await Brand.findByPk(brandId);
    const prefix = brand?.catalog_prefix || 'REL';

    // Find all releases with catalog numbers starting with the prefix for this brand
    const releases = await Release.findAll({
      where: {
        brand_id: brandId,
        catalog_no: {
          [Op.like]: `${prefix}%`
        }
      },
      attributes: ['catalog_no'],
      order: [['catalog_no', 'DESC']]
    });

    let highestNumber = 0;
    
    // Extract numeric parts and find the highest
    for (const release of releases) {
      const catalogNo = release.catalog_no;
      if (catalogNo && catalogNo.startsWith(prefix)) {
        const numericPart = catalogNo.substring(prefix.length);
        const number = parseInt(numericPart, 10);
        if (!isNaN(number) && number > highestNumber) {
          highestNumber = number;
        }
      }
    }

    const nextCatalogNumber = `${prefix}${String(highestNumber + 1).padStart(3, '0')}`;

    res.json({
      catalog_number: nextCatalogNumber
    });
  } catch (error) {
    console.error('Generate catalog number error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Download masters (cover art + audio files) as a zip
export const downloadMasters = async (req: AuthRequest, res: Response) => {
  try {
    // Ensure user is authenticated
    if (!req.user || !req.user.brand_id) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    // Validate required environment variables
    if (!process.env.S3_BUCKET || !process.env.S3_BUCKET_MASTERS) {
      console.error('Missing required S3 environment variables');
      return res.status(500).json({ error: 'Server configuration error' });
    }

    const { id } = req.params;
    const releaseId = parseInt(id as string, 10);

    if (isNaN(releaseId)) {
      return res.status(400).json({ error: 'Invalid release ID' });
    }

    // Get release with songs and artists (allow parent label to access child brand releases)
    const childBrandIds = await getChildBrandIds(req.user.brand_id);
    const allowedBrandIds = [req.user.brand_id, ...childBrandIds];

    const release = await Release.findOne({
      where: {
        id: releaseId,
        brand_id: { [Op.in]: allowedBrandIds }
      },
      include: [
        {
          model: Artist,
          as: 'artists'
        }
      ]
    });

    if (!release) {
      return res.status(404).json({ error: 'Release not found' });
    }

    // Get songs for this release via join table, filtered to those with audio files
    const releaseSongs = await ReleaseSong.findAll({
      where: { release_id: releaseId },
      include: [{
        model: Song,
        as: 'song',
        where: { audio_file: { [Op.ne]: null } },
        required: true
      }],
      order: [['track_number', 'ASC']]
    });

    const songs = releaseSongs.map((rs: any) => ({
      ...rs.song.toJSON(),
      track_number: rs.track_number
    }));
    const artists = (release as any).artists || [];

    // Check if there are any audio files to download
    if (songs.length === 0 && !release.cover_art) {
      return res.status(404).json({ error: 'No masters available for this release' });
    }

    // Create zip filename: "catalog_no - artist name - release title"
    const artistName = artists.length > 0 ? artists[0].name : 'Unknown Artist';
    const rawFileName = `${release.catalog_no} - ${artistName} - ${release.title}`;

    // Sanitize filename for ASCII compatibility (remove special chars, keep safe ones)
    let sanitizedFileName = rawFileName
      .replace(/[^a-zA-Z0-9\s\-_.]/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    // Fallback if sanitization produces an empty filename
    if (!sanitizedFileName || sanitizedFileName.length === 0) {
      sanitizedFileName = `release-${releaseId}`;
    }

    sanitizedFileName += '.zip';

    // Escape double quotes in filename to prevent header injection
    const escapedFileName = sanitizedFileName.replace(/"/g, '\\"');

    // Use RFC 5987 encoding for better international character support
    const encodedFileName = encodeURIComponent(rawFileName + '.zip');

    // Set response headers for zip download with both ASCII and UTF-8 encoded filenames
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${escapedFileName}"; filename*=UTF-8''${encodedFileName}`);

    // Create zip archive
    const archive = await getZipArchive({ zlib: { level: 6 } });

    // Handle archiver errors
    archive.on('error', (err) => {
      console.error('Archiver error:', err);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to create zip file' });
      }
    });

    // Pipe archive to response
    archive.pipe(res);

    // Add cover art if available
    if (release.cover_art && release.cover_art.startsWith('https://')) {
      try {
        const coverArtUrl = new URL(release.cover_art);
        const coverArtKey = coverArtUrl.pathname.substring(1);

        // Get file extension from URL
        const coverArtExtension = path.extname(coverArtKey) || '.jpg';
        const coverArtFileName = `cover${coverArtExtension}`;

        // Validate file exists in S3 before streaming
        await headS3Object({
          Bucket: process.env.S3_BUCKET!,
          Key: coverArtKey
        });

        // File exists, now create stream and add to zip
        const coverArtResult = await getS3ObjectStream({
          Bucket: process.env.S3_BUCKET!,
          Key: coverArtKey
        });

        archive.append(coverArtResult.Body, { name: coverArtFileName });
      } catch (error) {
        console.error('Error adding cover art to zip:', error);
        // Continue without cover art - file doesn't exist or access denied
      }
    }

    // Add audio files
    for (const song of songs) {
      if (song.audio_file) {
        try {
          // Get file extension
          const audioExtension = path.extname(song.audio_file) || '.wav';

          // Create filename: "Artist - Album - 01 - Song Title.wav"
          const trackNumberPadded = String(song.track_number).padStart(2, '0');
          const audioFileName = `${artistName} - ${release.title} - ${trackNumberPadded} - ${song.title}${audioExtension}`
            .replace(/[^a-zA-Z0-9\s\-_.]/g, '')
            .replace(/\s+/g, ' ')
            .trim();

          // Validate file exists in S3 before streaming
          await headS3Object({
            Bucket: process.env.S3_BUCKET_MASTERS!,
            Key: song.audio_file
          });

          // File exists, now create stream and add to zip
          const audioResult = await getS3ObjectStream({
            Bucket: process.env.S3_BUCKET_MASTERS!,
            Key: song.audio_file
          });

          archive.append(audioResult.Body, { name: audioFileName });
        } catch (error) {
          console.error(`Error adding song ${song.id} to zip:`, error);
          // Continue with other songs - file doesn't exist or access denied
        }
      }
    }

    // Finalize the archive
    await archive.finalize();

  } catch (error) {
    console.error('Download masters error:', error);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Internal server error' });
    }
  }
};

// Download MP3s for a release as a ZIP file
export const downloadMp3s = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user || !req.user.brand_id) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    if (!process.env.S3_BUCKET || !process.env.S3_BUCKET_MASTERS) {
      console.error('Missing required S3 environment variables');
      return res.status(500).json({ error: 'Server configuration error' });
    }

    const { id } = req.params;
    const releaseId = parseInt(id as string, 10);

    if (isNaN(releaseId)) {
      return res.status(400).json({ error: 'Invalid release ID' });
    }

    const childBrandIds = await getChildBrandIds(req.user.brand_id);
    const allowedBrandIds = [req.user.brand_id, ...childBrandIds];

    const release = await Release.findOne({
      where: { id: releaseId, brand_id: { [Op.in]: allowedBrandIds } },
      include: [{ model: Artist, as: 'artists' }]
    });

    if (!release) {
      return res.status(404).json({ error: 'Release not found' });
    }

    const releaseSongs = await ReleaseSong.findAll({
      where: { release_id: releaseId },
      include: [{
        model: Song,
        as: 'song',
        where: { audio_file_mp3: { [Op.ne]: null } },
        required: true
      }],
      order: [['track_number', 'ASC']]
    });

    if (releaseSongs.length === 0) {
      return res.status(404).json({ error: 'No MP3s available for this release' });
    }

    const songs = releaseSongs.map((rs: any) => ({
      ...rs.song.toJSON(),
      track_number: rs.track_number
    }));
    const artists = (release as any).artists || [];

    const artistName = artists.length > 0 ? artists[0].name : 'Unknown Artist';
    const rawFileName = `${release.catalog_no} - ${artistName} - ${release.title} (MP3)`;

    let sanitizedFileName = rawFileName
      .replace(/[^a-zA-Z0-9\s\-_.]/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    if (!sanitizedFileName || sanitizedFileName.length === 0) {
      sanitizedFileName = `release-${releaseId}-mp3`;
    }

    sanitizedFileName += '.zip';
    const escapedFileName = sanitizedFileName.replace(/"/g, '\\"');
    const encodedFileName = encodeURIComponent(rawFileName + '.zip');

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${escapedFileName}"; filename*=UTF-8''${encodedFileName}`);

    const archive = await getZipArchive({ zlib: { level: 6 } });

    archive.on('error', (err) => {
      console.error('Archiver error:', err);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to create zip file' });
      }
    });

    archive.pipe(res);

    // Add cover art if available
    if (release.cover_art && release.cover_art.startsWith('https://')) {
      try {
        const coverArtUrl = new URL(release.cover_art);
        const coverArtKey = coverArtUrl.pathname.substring(1);
        const coverArtExtension = path.extname(coverArtKey) || '.jpg';
        const coverArtFileName = `cover${coverArtExtension}`;

        await headS3Object({
          Bucket: process.env.S3_BUCKET!,
          Key: coverArtKey
        });

        const coverArtResult = await getS3ObjectStream({
          Bucket: process.env.S3_BUCKET!,
          Key: coverArtKey
        });

        archive.append(coverArtResult.Body, { name: coverArtFileName });
      } catch (error) {
        console.error('Error adding cover art to MP3 zip:', error);
      }
    }

    for (const song of songs) {
      if (song.audio_file_mp3) {
        try {
          const trackNumberPadded = String(song.track_number).padStart(2, '0');
          const audioFileName = `${artistName} - ${release.title} - ${trackNumberPadded} - ${song.title}.mp3`
            .replace(/[^a-zA-Z0-9\s\-_.]/g, '')
            .replace(/\s+/g, ' ')
            .trim();

          await headS3Object({
            Bucket: process.env.S3_BUCKET_MASTERS!,
            Key: song.audio_file_mp3
          });

          const audioResult = await getS3ObjectStream({
            Bucket: process.env.S3_BUCKET_MASTERS!,
            Key: song.audio_file_mp3
          });

          archive.append(audioResult.Body, { name: audioFileName });
        } catch (error) {
          console.error(`Error adding song ${song.id} MP3 to zip:`, error);
        }
      }
    }

    await archive.finalize();

  } catch (error) {
    console.error('Download MP3s error:', error);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Internal server error' });
    }
  }
};

// Download Priority Pitch as a DOCX file
export const downloadPriorityPitch = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user || !req.user.brand_id) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const { id } = req.params;
    const releaseId = parseInt(id as string, 10);

    if (isNaN(releaseId)) {
      return res.status(400).json({ error: 'Invalid release ID' });
    }

    const childBrandIds = await getChildBrandIds(req.user.brand_id);
    const allowedBrandIds = [req.user.brand_id, ...childBrandIds];

    const release = await Release.findOne({
      where: {
        id: releaseId,
        brand_id: { [Op.in]: allowedBrandIds }
      },
      include: [
        { model: Artist, as: 'artists' }
      ]
    });

    if (!release) {
      return res.status(404).json({ error: 'Release not found' });
    }

    // Block priority pitch generation only if all release artists are locked or deactivated
    const releaseArtists = (release as any).artists ?? [];
    if (releaseArtists.length > 0) {
      const lockedIds = await getLockedArtistIds(req.user.brand_id);
      const allRestricted = releaseArtists.every((a: any) =>
        lockedIds.has(a.id) || a.status === 'Inactive'
      );
      if (allRestricted) {
        return res.status(403).json({ error: 'Cannot generate a priority pitch for a locked or deactivated artist' });
      }
    }

    // Get songs via join table with all associations
    const releaseSongs = await ReleaseSong.findAll({
      where: { release_id: releaseId },
      include: [{
        model: Song,
        as: 'song',
        include: [
          { model: SongCollaborator, as: 'collaborators', include: [{ model: Artist, as: 'artist' }] },
          { model: SongAuthor, as: 'authors', include: [{ model: Songwriter, as: 'songwriter' }] },
          { model: SongComposer, as: 'composers', include: [{ model: Songwriter, as: 'songwriter' }] }
        ]
      }],
      order: [['track_number', 'ASC']]
    });

    const brand = await Brand.findByPk(req.user.brand_id, {
      include: [{ model: Domain, as: 'domains', attributes: ['domain_name'] }]
    });
    const artists = (release as any).artists || [];
    const songs = releaseSongs.map((rs: any) => ({
      ...rs.song.toJSON(),
      track_number: rs.track_number
    }));

    // Build public download URLs
    let artistPhotosLink = '';
    let listeningLink = '';
    let downloadLink = '';
    const serverUrl = process.env.SERVER_URL || `http://localhost:${process.env.PORT || 3000}`;
    if (brand?.domains && (brand.domains as any[]).length > 0) {
      const brandDomain = (brand.domains as any[])[0].domain_name;
      if (artists.length > 0) {
        artistPhotosLink = `${serverUrl}/api/public/epk/${artists[0].id}/photos/download`;
        listeningLink = `https://${brandDomain}/public/player/${artists[0].id}/${release.id}`;
      }
      if (release.UPC && release.UPC.trim()) {
        downloadLink = `${serverUrl}/api/public/epk/release/${encodeURIComponent(release.UPC.trim())}/download`;
      }
    }

    const artistName = artists.map((a: any) => a.name).join(', ') || '';
    const isrcCodes = songs.map((s: any) => s.isrc).filter(Boolean).join(', ');

    // Build artist bio (combine bios from all artists, strip HTML)
    const stripHtml = (html: string) => html.replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();
    const artistBio = artists
      .map((a: any) => a.bio ? stripHtml(a.bio) : '')
      .filter(Boolean)
      .join('\n\n');

    // Build social media info from all artists
    const socialMediaLines: string[] = [];
    for (const artist of artists) {
      const prefix = artists.length > 1 ? `${artist.name}: ` : '';
      if (artist.facebook_handle) socialMediaLines.push(`${prefix}FB – facebook.com/${artist.facebook_handle}`);
      if (artist.instagram_handle) socialMediaLines.push(`${prefix}IG – instagram.com/${artist.instagram_handle}`);
      if (artist.twitter_handle) socialMediaLines.push(`${prefix}X – x.com/${artist.twitter_handle}`);
      if (artist.tiktok_handle) socialMediaLines.push(`${prefix}TikTok – tiktok.com/@${artist.tiktok_handle}`);
      if (artist.youtube_channel) socialMediaLines.push(`${prefix}YouTube – ${artist.youtube_channel}`);
    }
    const socialMedia = socialMediaLines.join('\n');

    // Extract Spotify ID from link
    let spotifyId = '';
    if (release.spotify_link) {
      const spotifyMatch = release.spotify_link.match(/(?:track|album|artist)\/([a-zA-Z0-9]+)/);
      if (spotifyMatch) spotifyId = spotifyMatch[1];
    }

    // Extract Apple ID from link
    let appleId = '';
    if (release.apple_music_link) {
      const appleMatch = release.apple_music_link.match(/\/(\d+)(?:\?|$)/);
      if (appleMatch) appleId = appleMatch[1];
    }

    // Strip HTML tags from description
    const aboutRelease = release.description ? stripHtml(release.description) : '';

    // Format release date
    let releaseDateFormatted = '';
    let releaseDateYMD = '';
    if (release.release_date) {
      const d = new Date(release.release_date);
      releaseDateFormatted = d.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
      releaseDateYMD = `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
    }

    const cellBorders = {
      top: { style: BorderStyle.SINGLE, size: 4, color: '000000' },
      bottom: { style: BorderStyle.SINGLE, size: 4, color: '000000' },
      left: { style: BorderStyle.SINGLE, size: 4, color: '000000' },
      right: { style: BorderStyle.SINGLE, size: 4, color: '000000' },
    };

    const cellSpacing = { after: 0, before: 0, line: 240, lineRule: LineRuleType.AUTO };

    // Helper to create a table row: label cell + value cell
    const createRow = (label: string, value: string, options?: { valueShading?: string }): TableRow => {
      const lines = (value || ' ').split('\n');
      const valueParagraphs = lines.map(line =>
        new Paragraph({
          spacing: cellSpacing,
          children: [
            new TextRun({ text: line || ' ', font: 'Calibri', size: 22, color: '201f1e' }),
          ],
        }),
      );

      const valueCellProps: any = {
        width: { size: 5790, type: WidthType.DXA },
        borders: cellBorders,
        children: valueParagraphs,
      };
      if (options?.valueShading) {
        valueCellProps.shading = { type: ShadingType.CLEAR, fill: options.valueShading };
      }

      return new TableRow({
        height: { value: 260, rule: HeightRule.ATLEAST },
        children: [
          new TableCell({
            width: { size: 3559, type: WidthType.DXA },
            borders: cellBorders,
            children: [
              new Paragraph({
                spacing: cellSpacing,
                children: [
                  new TextRun({ text: label, font: 'Calibri', size: 22, color: '201f1e' }),
                ],
              }),
            ],
          }),
          new TableCell(valueCellProps),
        ],
      });
    };

    const table = new Table({
      width: { size: 9349, type: WidthType.DXA },
      indent: { size: 216, type: WidthType.DXA },
      layout: TableLayoutType.FIXED,
      rows: [
        createRow('LEVEL OF PRIORITY', '', { valueShading: 'bfbfbf' }),
        createRow('ARTIST NAME', artistName),
        createRow('RELEASE TITLE / KEY TRACK', release.title || ''),
        createRow('RELEASE DATE', releaseDateFormatted),
        createRow('LABEL', brand?.brand_name || ''),
        createRow('GENRE/MOOD', ''),
        createRow('PRODUCT TYPE', 'Audio'),
        createRow('UPC', release.UPC || ''),
        new TableRow({
          height: { value: 260, rule: HeightRule.ATLEAST },
          children: [
            new TableCell({
              width: { size: 3559, type: WidthType.DXA },
              borders: cellBorders,
              children: [
                new Paragraph({
                  spacing: cellSpacing,
                  children: [
                    new TextRun({ text: 'ISRC', font: 'Calibri', size: 22, color: '201f1e' }),
                  ],
                }),
              ],
            }),
            new TableCell({
              width: { size: 5790, type: WidthType.DXA },
              borders: cellBorders,
              children: [
                new Paragraph({
                  spacing: cellSpacing,
                  children: songs.length === 1 && songs[0].isrc
                    ? [new TextRun({ text: songs[0].isrc, font: 'Calibri', size: 22, color: '201f1e' })]
                    : songs.length > 1
                      ? [new TextRun({ text: 'Please add ISRC for the carrier track.', font: 'Calibri', size: 22, color: 'FF0000' })]
                      : [new TextRun({ text: ' ', font: 'Calibri', size: 22, color: '201f1e' })],
                }),
              ],
            }),
          ],
        }),
        createRow('SPOTIFY ID', spotifyId),
        createRow('APPLE ID', appleId),
        new TableRow({
          height: { value: 260, rule: HeightRule.ATLEAST },
          children: [
            new TableCell({
              width: { size: 3559, type: WidthType.DXA },
              borders: cellBorders,
              children: [
                new Paragraph({
                  spacing: cellSpacing,
                  children: [
                    new TextRun({ text: 'LISTENING LINK', font: 'Calibri', size: 22, color: '201f1e' }),
                  ],
                }),
              ],
            }),
            new TableCell({
              width: { size: 5790, type: WidthType.DXA },
              borders: cellBorders,
              children: [
                new Paragraph({
                  spacing: cellSpacing,
                  children: (listeningLink || downloadLink)
                    ? [
                        ...(listeningLink ? [new ExternalHyperlink({
                          link: listeningLink,
                          children: [
                            new TextRun({ text: 'Listen', font: 'Calibri', size: 22, color: '0563C1', underline: {} }),
                          ],
                        })] : []),
                        ...(listeningLink && downloadLink ? [new TextRun({ text: '  ', font: 'Calibri', size: 22 })] : []),
                        ...(downloadLink ? [new ExternalHyperlink({
                          link: downloadLink,
                          children: [
                            new TextRun({ text: 'Download', font: 'Calibri', size: 22, color: '0563C1', underline: {} }),
                          ],
                        })] : []),
                      ]
                    : [new TextRun({ text: release.spotify_link || release.apple_music_link || release.youtube_link || ' ', font: 'Calibri', size: 22, color: '201f1e' })],
                }),
              ],
            }),
          ],
        }),
        new TableRow({
          height: { value: 260, rule: HeightRule.ATLEAST },
          children: [
            new TableCell({
              width: { size: 3559, type: WidthType.DXA },
              borders: cellBorders,
              children: [
                new Paragraph({
                  spacing: cellSpacing,
                  children: [
                    new TextRun({ text: 'ARTIST PHOTOS (DP LINK)', font: 'Calibri', size: 22, color: '201f1e' }),
                  ],
                }),
              ],
            }),
            new TableCell({
              width: { size: 5790, type: WidthType.DXA },
              borders: cellBorders,
              children: [
                new Paragraph({
                  spacing: cellSpacing,
                  children: artistPhotosLink
                    ? [new ExternalHyperlink({
                        link: artistPhotosLink,
                        children: [
                          new TextRun({ text: 'Link to artist photos (download)', font: 'Calibri', size: 22, color: '0563C1', underline: {} }),
                        ],
                      })]
                    : [new TextRun({ text: ' ', font: 'Calibri', size: 22, color: '201f1e' })],
                }),
              ],
            }),
          ],
        }),
        createRow('ARTIST BIO', artistBio),
        createRow('SOCIAL MEDIA (URL + followers)', socialMedia),
        createRow('ABOUT THE RELEASE', aboutRelease),
        createRow('RELEASE TIMELINE', `${releaseDateYMD || '<Date (YYYY/MM/DD)>'} - Release date of "${release.title || ''}"`),
        createRow('KEY MESSAGE', ''),
        createRow('TARGET MARKETS', ''),
        createRow('TARGET AUDIENCE (core fans persona)', ''),
        createRow('CAMPAIGN IDEAS', ''),
        createRow('MARKETING TIMELINE', `${releaseDateYMD || '<Date (YYYY/MM/DD)>'} - Release date of "${release.title || ''}"`),
        createRow('MARKETING BUDGET OUTLINE', ''),
        createRow('PROMOTION ACTIVITIES', ''),
        createRow('SOCIAL MEDIA DIRECTION', ''),
        createRow('DEDICATED PLANS - DSP', ''),
        createRow('MOCK-UP OF DEDICATED ASSETS (DP LINK)', ''),
        createRow('PR SET-UP', ''),
        createRow('EXPECTED RESULTS FROM THE PITCH', ''),
      ],
    });

    const doc = new Document({
      sections: [
        {
          children: [
            // Title
            new Paragraph({
              spacing: { after: 200 },
              children: [
                new TextRun({ text: 'PRIORITY PITCH', font: 'Calibri', size: 22, color: '201f1e' }),
              ],
            }),
            // Spacer
            new Paragraph({ children: [] }),
            // Table
            table,
          ],
        },
      ],
    });

    const buffer = await Packer.toBuffer(doc);

    // Build filename
    const rawFileName = `Priority Pitch - ${artistName || 'Unknown Artist'} - ${release.title || 'Untitled'}`;
    const sanitizedFileName = rawFileName
      .replace(/[^a-zA-Z0-9\s\-_.]/g, '')
      .replace(/\s+/g, ' ')
      .trim() || `priority-pitch-${releaseId}`;
    const escapedFileName = (sanitizedFileName + '.docx').replace(/"/g, '\\"');
    const encodedFileName = encodeURIComponent(rawFileName + '.docx');

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    res.setHeader('Content-Disposition', `attachment; filename="${escapedFileName}"; filename*=UTF-8''${encodedFileName}`);
    res.send(buffer);

  } catch (error) {
    console.error('Download priority pitch error:', error);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Internal server error' });
    }
  }
};

export const getDiscography = async (req: AuthRequest, res: Response) => {
  try {
    const {
      page = '1',
      limit = '20',
      sortBy = 'release_date',
      sortDirection = 'desc',
      status,
      search
    } = req.query;

    const pageNum = parseInt(page as string) || 1;
    const pageSize = parseInt(limit as string) || 20;
    const offset = (pageNum - 1) * pageSize;

    const allowedSortColumns = ['release_date', 'title', 'catalog_no', 'status'];
    const sortColumn = allowedSortColumns.includes(sortBy as string) ? (sortBy as string) : 'release_date';
    const direction = (sortDirection as string)?.toUpperCase() === 'ASC' ? 'ASC' : 'DESC';

    const childBrandIdsForDisc = req.user.is_admin ? await getChildBrandIds(req.user.brand_id) : [];
    const allBrandIdsForDisc = [req.user.brand_id, ...childBrandIdsForDisc];

    const where: any = { brand_id: { [Op.in]: allBrandIdsForDisc } };
    if (status && status !== 'all') {
      where.status = status;
    }
    if (search && (search as string).trim()) {
      const q = `%${(search as string).trim()}%`;
      // Find release IDs matching by artist name via a separate query to avoid literal table alias issues
      const artistMatchedReleases = await Release.findAll({
        where: { brand_id: { [Op.in]: allBrandIdsForDisc } },
        include: [{
          model: Artist,
          as: 'artists',
          where: { name: { [Op.iLike]: q } },
          required: true,
          through: { attributes: [] }
        }],
        attributes: ['id'],
        raw: true
      });
      const artistMatchedIds: number[] = artistMatchedReleases.map((r: any) => r.id);
      where[Op.or] = [
        { title: { [Op.iLike]: q } },
        { catalog_no: { [Op.iLike]: q } },
        { UPC: { [Op.iLike]: q } },
        ...(artistMatchedIds.length > 0 ? [{ id: { [Op.in]: artistMatchedIds } }] : []),
      ];
    }

    const [{ count, rows: releases }, statusCountRows] = await Promise.all([
      Release.findAndCountAll({
        where,
        include: [
          {
            model: Artist,
            as: 'artists',
            attributes: ['id', 'name', 'profile_photo'],
            through: { attributes: [] }
          },
          {
            model: Brand,
            as: 'brand',
            attributes: ['id', 'brand_name']
          }
        ],
        attributes: ['id', 'title', 'catalog_no', 'UPC', 'cover_art', 'release_date', 'status', 'brand_id'],
        order: [[sortColumn, direction]],
        limit: pageSize,
        offset,
        distinct: true
      }),
      Release.findAll({
        where: { brand_id: { [Op.in]: allBrandIdsForDisc } },
        attributes: ['status', [fn('COUNT', col('id')), 'count']],
        group: ['status'],
        raw: true
      })
    ]);

    const statusCounts: Record<string, number> = {};
    for (const row of statusCountRows as any[]) {
      statusCounts[row.status] = parseInt(row.count, 10);
    }

    const totalPages = Math.ceil(count / pageSize);

    res.json({
      releases,
      statusCounts,
      pagination: {
        current_page: pageNum,
        total_pages: totalPages,
        total_count: count,
        per_page: pageSize,
        has_next: pageNum < totalPages,
        has_prev: pageNum > 1
      }
    });
  } catch (error) {
    console.error('Get discography error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const autoscanLinks = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const releaseId = parseInt(id as string, 10);

    const childBrandIds = await getChildBrandIds(req.user.brand_id);
    const allowedBrandIds = [req.user.brand_id, ...childBrandIds];

    const release = await Release.findOne({
      where: { id: releaseId, brand_id: { [Op.in]: allowedBrandIds } },
      include: [
        { model: Artist, as: 'artists', through: { attributes: [] } },
        { model: Song, as: 'songs', through: { attributes: [] }, attributes: ['isrc'] },
      ],
      attributes: ['id', 'title'],
    });

    if (!release) {
      return res.status(404).json({ error: 'Release not found' });
    }

    const releaseData = release as any;
    const title: string = releaseData.title || '';
    const artistName: string = releaseData.artists?.[0]?.name || '';
    const titleLower = title.toLowerCase();
    const artistLower = artistName.toLowerCase();
    const firstIsrc: string | undefined = releaseData.songs?.find((s: any) => s.isrc)?.isrc;

    const results: {
      spotify_link?: string;
      apple_music_link?: string;
      youtube_link?: string;
    } = {};

    const spotifyClientId = process.env.SPOTIFY_CLIENT_ID;
    const spotifyClientSecret = process.env.SPOTIFY_CLIENT_SECRET;
    const youtubeApiKey = process.env.YOUTUBE_API_KEY;

    const getSpotifyToken = async (): Promise<string | null> => {
      if (!spotifyClientId || !spotifyClientSecret) return null;
      try {
        const tokenRes = await axios.post(
          'https://accounts.spotify.com/api/token',
          'grant_type=client_credentials',
          {
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
              Authorization: 'Basic ' + Buffer.from(`${spotifyClientId}:${spotifyClientSecret}`).toString('base64'),
            },
            timeout: 8000,
          }
        );
        return tokenRes.data.access_token || null;
      } catch (e: any) {
        console.error('[Autoscan Spotify] token error:', e?.message);
        return null;
      }
    };

    // -------------------------------------------------------------------------
    // Apple Music
    // -------------------------------------------------------------------------

    // ISRC: iTunes song search by ISRC returns collectionViewUrl (album URL) directly
    if (firstIsrc) {
      try {
        const itunesRes = await axios.get('https://itunes.apple.com/search', {
          params: { term: firstIsrc, entity: 'song', limit: 5 },
          timeout: 8000,
        });
        const items: any[] = itunesRes.data.results || [];
        const match = items.find((r: any) => r.collectionViewUrl);
        if (match?.collectionViewUrl) results.apple_music_link = match.collectionViewUrl;
      } catch (e: any) {
        console.error('[Autoscan iTunes ISRC] error:', e?.message);
      }
    }

    // Fallback: artist + title album search
    if (!results.apple_music_link) {
      try {
        const itunesRes = await axios.get('https://itunes.apple.com/search', {
          params: { term: `${artistName} ${title}`.trim(), entity: 'album', limit: 10 },
          timeout: 8000,
        });
        const items: any[] = itunesRes.data.results || [];
        const match =
          items.find((r: any) => r.collectionViewUrl && r.collectionName?.toLowerCase() === titleLower) ||
          items.find((r: any) => r.collectionViewUrl && r.collectionName?.toLowerCase().includes(titleLower)) ||
          items.find((r: any) => r.collectionViewUrl);
        if (match?.collectionViewUrl) results.apple_music_link = match.collectionViewUrl;
      } catch (e: any) {
        console.error('[Autoscan iTunes] error:', e?.message);
      }
    }

    // -------------------------------------------------------------------------
    // Spotify
    // -------------------------------------------------------------------------
    const spotifyToken = await getSpotifyToken();
    if (spotifyToken) {
      // ISRC: search by ISRC returns the exact track; grab its album URL
      if (firstIsrc) {
        try {
          const isrcRes = await axios.get('https://api.spotify.com/v1/search', {
            params: { q: `isrc:${firstIsrc}`, type: 'track', limit: 1 },
            headers: { Authorization: `Bearer ${spotifyToken}` },
            timeout: 8000,
          });
          const track = isrcRes.data.tracks?.items?.[0];
          if (track?.album?.external_urls?.spotify) {
            results.spotify_link = track.album.external_urls.spotify;
          }
        } catch (e: any) {
          console.error('[Autoscan Spotify ISRC] error:', e?.message);
        }
      }

      // Fallback: artist + title album search
      if (!results.spotify_link) {
        try {
          const searchRes = await axios.get('https://api.spotify.com/v1/search', {
            params: { q: `album:${title} artist:${artistName}`, type: 'album', limit: 10 },
            headers: { Authorization: `Bearer ${spotifyToken}` },
            timeout: 8000,
          });
          const items: any[] = searchRes.data.albums?.items || [];
          const match =
            items.find((a: any) => a.external_urls?.spotify && a.name?.toLowerCase() === titleLower) ||
            items.find((a: any) => a.external_urls?.spotify && a.name?.toLowerCase().includes(titleLower)) ||
            items.find((a: any) => a.external_urls?.spotify);
          if (match?.external_urls?.spotify) results.spotify_link = match.external_urls.spotify;
        } catch (e: any) {
          console.error('[Autoscan Spotify] error:', e?.message);
        }
      }
    }

    // -------------------------------------------------------------------------
    // YouTube: Topic channel lookup → channel-scoped playlist search →
    //          general playlist search → video search
    // -------------------------------------------------------------------------
    if (youtubeApiKey) {
      try {
        // Step 1: find the "Artist - Topic" channel
        const chRes = await axios.get('https://www.googleapis.com/youtube/v3/search', {
          params: { part: 'snippet', q: `${artistName} - Topic`, type: 'channel', maxResults: 5, key: youtubeApiKey },
          timeout: 8000,
        });
        const topicChannels: any[] = chRes.data.items || [];
        console.log('[Autoscan YouTube] topic channel search results:', topicChannels.map((c: any) => ({ title: c.snippet?.title, id: c.id?.channelId })));
        const topicChannel = topicChannels.find((c: any) =>
          (c.snippet?.title || '').toLowerCase() === `${artistLower} - topic`
        );

        if (topicChannel?.id?.channelId) {
          const channelId = topicChannel.id.channelId;
          console.log('[Autoscan YouTube] found Topic channel:', channelId);

          // Step 2a: use YouTube Music Innertube browse API to get album playlists
          // (YouTube Data API v3 cannot retrieve playlists from auto-generated Topic channels)
          try {
            const browseRes = await axios.post(
              'https://music.youtube.com/youtubei/v1/browse',
              {
                context: {
                  client: { clientName: 'WEB_REMIX', clientVersion: '1.20230501.01.00', hl: 'en' },
                },
                browseId: channelId,
              },
              {
                headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' },
                timeout: 10000,
              }
            );
            // Extract all OLAK5uy_ playlist IDs from the response
            const browseStr = JSON.stringify(browseRes.data);
            const olakMatches = [...new Set(browseStr.match(/OLAK5uy_[a-zA-Z0-9_-]+/g) || [])];
            console.log('[Autoscan YouTube] Innertube OLAK playlist IDs:', olakMatches);

            if (olakMatches.length > 0) {
              const plDetailsRes = await axios.get('https://www.googleapis.com/youtube/v3/playlists', {
                params: { part: 'snippet', id: olakMatches.slice(0, 50).join(','), maxResults: 50, key: youtubeApiKey },
                timeout: 8000,
              });
              const plDetails: any[] = plDetailsRes.data.items || [];
              console.log('[Autoscan YouTube] OLAK playlists:', plDetails.map((p: any) => ({ title: p.snippet?.title, id: p.id })));

              const plMatch =
                plDetails.find((p: any) => p.snippet?.title?.toLowerCase() === titleLower) ||
                plDetails.find((p: any) => p.snippet?.title?.toLowerCase().includes(titleLower));
              if (plMatch?.id) {
                results.youtube_link = `https://www.youtube.com/playlist?list=${plMatch.id}`;
              }
            }
          } catch (innertubeErr: any) {
            console.error('[Autoscan YouTube] Innertube error:', innertubeErr?.message);
          }

          // Step 2b: if no playlist found, find the best-matching video on the Topic channel
          // (Topic channel videos are officially licensed content — not "random")
          if (!results.youtube_link) {
            const chVidRes = await axios.get('https://www.googleapis.com/youtube/v3/search', {
              params: { part: 'snippet', channelId, q: title, type: 'video', maxResults: 10, key: youtubeApiKey },
              timeout: 8000,
            });
            const chVidItems: any[] = chVidRes.data.items || [];
            console.log('[Autoscan YouTube] Topic channel videos:', chVidItems.map((v: any) => ({ title: v.snippet?.title, id: v.id?.videoId })));
            const chVidMatch =
              chVidItems.find((v: any) => v.id?.videoId && v.snippet?.title?.toLowerCase() === titleLower) ||
              chVidItems.find((v: any) => v.id?.videoId && v.snippet?.title?.toLowerCase().includes(titleLower)) ||
              chVidItems.find((v: any) => v.id?.videoId);
            if (chVidMatch?.id?.videoId) {
              results.youtube_link = `https://www.youtube.com/watch?v=${chVidMatch.id.videoId}`;
            }
          }
        }

        // Step 3: general playlist search — prioritise official channels, fall back to title match
        if (!results.youtube_link) {
          const plRes = await axios.get('https://www.googleapis.com/youtube/v3/search', {
            params: { part: 'snippet', q: `"${artistName}" "${title}"`, type: 'playlist', maxResults: 10, key: youtubeApiKey },
            timeout: 8000,
          });
          const plItems: any[] = plRes.data.items || [];
          console.log('[Autoscan YouTube] general playlists:', plItems.map((p: any) => ({ title: p.snippet?.title, channel: p.snippet?.channelTitle, id: p.id?.playlistId })));
          const plMatch =
            plItems.find((p: any) => p.id?.playlistId && (p.snippet?.channelTitle || '').toLowerCase() === `${artistLower} - topic`) ||
            plItems.find((p: any) => p.id?.playlistId && (p.snippet?.channelTitle || '').toLowerCase() === artistLower) ||
            plItems.find((p: any) => p.id?.playlistId && (p.snippet?.channelTitle || '').toLowerCase().includes(artistLower)) ||
            plItems.find((p: any) => p.id?.playlistId && p.snippet?.title?.toLowerCase().includes(titleLower));
          if (plMatch?.id?.playlistId) {
            results.youtube_link = `https://www.youtube.com/playlist?list=${plMatch.id.playlistId}`;
          }
        }

        // Step 4: last resort — general video search on official channels
        if (!results.youtube_link) {
          const vidRes = await axios.get('https://www.googleapis.com/youtube/v3/search', {
            params: { part: 'snippet', q: `${artistName} ${title}`, type: 'video', videoCategoryId: '10', maxResults: 10, key: youtubeApiKey },
            timeout: 8000,
          });
          const vidItems: any[] = vidRes.data.items || [];
          console.log('[Autoscan YouTube] general videos:', vidItems.map((v: any) => ({ title: v.snippet?.title, channel: v.snippet?.channelTitle, id: v.id?.videoId })));
          const vidMatch =
            vidItems.find((v: any) => v.id?.videoId && (v.snippet?.channelTitle || '').toLowerCase() === `${artistLower} - topic`) ||
            vidItems.find((v: any) => v.id?.videoId && (v.snippet?.channelTitle || '').toLowerCase() === artistLower) ||
            vidItems.find((v: any) => v.id?.videoId && (v.snippet?.channelTitle || '').toLowerCase().includes(artistLower));
          if (vidMatch?.id?.videoId) {
            results.youtube_link = `https://www.youtube.com/watch?v=${vidMatch.id.videoId}`;
          }
        }

        console.log('[Autoscan YouTube] final result:', results.youtube_link || 'not found');
      } catch (e: any) {
        console.error('[Autoscan YouTube] error:', e?.message);
      }
    }

    res.json({ results });
  } catch (error) {
    console.error('Autoscan links error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};