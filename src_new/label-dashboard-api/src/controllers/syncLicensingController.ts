import { Request, Response } from 'express';
import { Op } from 'sequelize';
import type { ZipArchive as ZipArchiveType } from 'archiver';
const getZipArchive = async (opts: ConstructorParameters<typeof ZipArchiveType>[0]): Promise<ZipArchiveType> => {
  const { ZipArchive } = await import('archiver');
  return new ZipArchive(opts);
};
import { Readable } from 'stream';
import ExcelJS from 'exceljs';
import Groq from 'groq-sdk';
import { SyncLicensingPitch, SyncLicensingPitchSong, Song, Release, ReleaseSong, Artist, User, Brand, SongAuthor, SongComposer, Songwriter } from '../models';
import { getS3ObjectStream } from '../utils/s3Service';
import { generateSongSummaryBackground } from '../utils/songAI';
import { getEffectiveLimitsForBrand } from '../services/subscriptionService';

/**
 * Escape SQL LIKE wildcard characters so user input is treated as literal text.
 */
function escapeLikeWildcards(value: string): string {
  return value.replace(/[%_]/g, '\\$&');
}

/**
 * Helper function to enrich songs with artist data from their releases.
 * Uses batch fetching to avoid N+1 query problem - fetches all releases in a single query.
 */
async function enrichSongsWithArtists(songs: Song[]): Promise<any[]> {
  const songsData = songs.map(song => song.toJSON() as any);

  // Normalize: pick the first release from the many-to-many and expose it as `release`
  for (const songData of songsData) {
    if (songData.releases?.length) {
      songData.release = songData.releases[0];
    } else {
      songData.release = null;
    }
    delete songData.releases;
  }

  // Collect unique release IDs
  const releaseIds = [...new Set(
    songsData
      .filter(s => s.release?.id)
      .map(s => s.release.id)
  )];

  if (releaseIds.length === 0) {
    return songsData;
  }

  // Batch fetch all releases with their artists in a single query
  const releases = await Release.findAll({
    where: { id: releaseIds },
    include: [
      {
        model: Artist,
        as: 'artists',
        attributes: ['id', 'name'],
        through: { attributes: [] }
      }
    ]
  });

  // Create a map for quick lookup
  const releaseArtistsMap = new Map<number, any[]>();
  for (const release of releases) {
    const releaseData = release.toJSON() as any;
    releaseArtistsMap.set(releaseData.id, releaseData.artists || []);
  }

  // Enrich songs with cached artist data
  for (const songData of songsData) {
    if (songData.release?.id) {
      songData.release.artists = releaseArtistsMap.get(songData.release.id) || [];
    }
  }

  return songsData;
}

/**
 * Helper function to fetch songs with releases and artists for a single pitch.
 */
async function getSongsForPitch(pitchId: number): Promise<any[]> {
  const songs = await Song.findAll({
    include: [
      {
        model: SyncLicensingPitch,
        as: 'pitches',
        where: { id: pitchId },
        attributes: [],
        through: { attributes: [] }
      },
      {
        model: Release,
        as: 'releases',
        attributes: ['id', 'title', 'cover_art'],
        through: { attributes: [] }
      },
      {
        model: SongAuthor,
        as: 'authors',
        attributes: ['id']
      },
      {
        model: SongComposer,
        as: 'composers',
        attributes: ['id']
      }
    ]
  });

  return enrichSongsWithArtists(songs);
}

/**
 * Helper function to enrich a single pitch with its songs.
 */
async function enrichPitchWithSongs(pitch: any): Promise<any> {
  const pitchData = pitch.toJSON ? pitch.toJSON() : pitch;
  pitchData.songs = await getSongsForPitch(pitchData.id);
  return pitchData;
}

/**
 * Batch-fetch songs for multiple pitches in two queries (songs + release artists)
 * instead of 2N queries. Returns a map of pitchId -> enriched song data.
 */
async function getSongsForPitches(pitchIds: number[]): Promise<Map<number, any[]>> {
  if (pitchIds.length === 0) return new Map();

  // Single query: fetch all songs linked to any of the given pitches
  const pitchSongRows = await SyncLicensingPitchSong.findAll({
    where: { pitch_id: pitchIds },
    include: [
      {
        model: Song,
        as: 'song',
        include: [
          {
            model: Release,
            as: 'releases',
            attributes: ['id', 'title', 'cover_art'],
            through: { attributes: [] }
          },
          {
            model: SongAuthor,
            as: 'authors',
            attributes: ['id']
          },
          {
            model: SongComposer,
            as: 'composers',
            attributes: ['id']
          }
        ]
      }
    ]
  });

  // Deduplicate songs and track which pitches they belong to
  const pitchSongsMap = new Map<number, Song[]>();
  for (const row of pitchSongRows) {
    const rowData = row.toJSON() as any;
    const pitchId = rowData.pitch_id;
    if (!rowData.song) continue;

    if (!pitchSongsMap.has(pitchId)) {
      pitchSongsMap.set(pitchId, []);
    }
    pitchSongsMap.get(pitchId)!.push(rowData.song);
  }

  // Collect all unique songs for a single batch artist enrichment
  const allSongsMap = new Map<number, any>();
  for (const songs of pitchSongsMap.values()) {
    for (const song of songs) {
      if (!allSongsMap.has(song.id)) {
        // Normalize many-to-many: pick first release and expose as `release`
        if (song.releases?.length) {
          (song as any).release = song.releases[0];
        } else {
          (song as any).release = null;
        }
        delete song.releases;
        allSongsMap.set(song.id, song);
      }
    }
  }
  const allSongs = Array.from(allSongsMap.values());

  // Single query: batch fetch release artists for all songs
  const releaseIds = [...new Set(
    allSongs.filter(s => s.release?.id).map(s => s.release.id)
  )];

  const releaseArtistsMap = new Map<number, any[]>();
  if (releaseIds.length > 0) {
    const releases = await Release.findAll({
      where: { id: releaseIds },
      include: [{
        model: Artist,
        as: 'artists',
        attributes: ['id', 'name'],
        through: { attributes: [] }
      }]
    });
    for (const release of releases) {
      const rd = release.toJSON() as any;
      releaseArtistsMap.set(rd.id, rd.artists || []);
    }
  }

  // Apply artist data to all songs
  for (const song of allSongs) {
    if (song.release?.id) {
      song.release.artists = releaseArtistsMap.get(song.release.id) || [];
    }
  }

  // Build the final map: pitchId -> enriched songs (using the shared song objects)
  const result = new Map<number, any[]>();
  for (const pitchId of pitchIds) {
    const songs = pitchSongsMap.get(pitchId) || [];
    result.set(pitchId, songs.map(s => allSongsMap.get(s.id) || s));
  }

  return result;
}

/**
 * Get all sync licensing pitches for the current brand
 */
export const getPitches = async (req: Request, res: Response) => {
  try {
    const brandId = (req as any).user?.brand_id;
    const page = parseInt(req.query.page as string) || 1;
    const limit = parseInt(req.query.limit as string) || 20;
    const offset = (page - 1) * limit;

    // Search & sort params
    const searchTitle = (req.query.title as string || '').trim().substring(0, 100);
    const searchDescription = (req.query.description as string || '').trim().substring(0, 100);
    const sortField = req.query.sort_field as string || 'createdAt';
    const sortOrder = (req.query.sort_order as string || 'DESC').toUpperCase();

    if (!brandId) {
      return res.status(400).json({ error: 'Brand ID is required' });
    }

    // Whitelist sort fields and order
    const allowedSortFields = ['title', 'createdAt'];
    const allowedSortOrders = ['ASC', 'DESC'];
    const safeSortField = allowedSortFields.includes(sortField) ? sortField : 'createdAt';
    const safeSortOrder = allowedSortOrders.includes(sortOrder) ? sortOrder : 'DESC';

    // Status filter — default to excluding Deleted
    const statusParam = (req.query.status as string || '').trim();
    const allowedStatuses = ['Draft', 'Sent', 'Deleted'];
    const statusFilter = allowedStatuses.includes(statusParam) ? statusParam : null;

    // Build where clause with search filters
    const where: any = { brand_id: brandId };
    if (statusFilter) {
      where.status = statusFilter;
    } else {
      where.status = { [Op.ne]: 'Deleted' };
    }
    if (searchTitle) {
      where.title = { [Op.like]: `%${escapeLikeWildcards(searchTitle)}%` };
    }
    if (searchDescription) {
      where.description = { [Op.like]: `%${escapeLikeWildcards(searchDescription)}%` };
    }

    // Get pitches with creator only
    const { count, rows: pitches } = await SyncLicensingPitch.findAndCountAll({
      where,
      order: [[safeSortField, safeSortOrder]],
      limit,
      offset,
      distinct: true,
      include: [
        {
          model: User,
          as: 'creator',
          attributes: ['id', 'first_name', 'last_name', 'username']
        }
      ]
    });

    // Batch-fetch songs for all pitches in 2 queries instead of 2N
    const pitchIds = pitches.map(p => p.id);
    const songsMap = await getSongsForPitches(pitchIds);
    const pitchesWithSongs = pitches.map(pitch => {
      const pitchData = pitch.toJSON() as any;
      pitchData.songs = songsMap.get(pitchData.id) || [];
      return pitchData;
    });

    res.json({
      pitches: pitchesWithSongs,
      pagination: {
        total: count,
        page,
        limit,
        totalPages: Math.ceil(count / limit)
      }
    });
  } catch (error) {
    console.error('Error fetching sync licensing pitches:', error);
    res.status(500).json({ error: 'Failed to fetch sync licensing pitches' });
  }
};

/**
 * Get a single sync licensing pitch by ID
 */
export const getPitch = async (req: Request, res: Response) => {
  try {
    const brandId = (req as any).user?.brand_id;
    const { id } = req.params;
    const pitchId = parseInt(id as string, 10);

    if (!pitchId || isNaN(pitchId) || pitchId <= 0) {
      return res.status(400).json({ error: 'Valid pitch ID is required' });
    }

    const pitch = await SyncLicensingPitch.findOne({
      where: { id: pitchId, brand_id: brandId },
      include: [
        {
          model: User,
          as: 'creator',
          attributes: ['id', 'first_name', 'last_name', 'username']
        }
      ]
    });

    if (!pitch) {
      return res.status(404).json({ error: 'Pitch not found' });
    }

    const pitchWithSongs = await enrichPitchWithSongs(pitch);
    res.json({ pitch: pitchWithSongs });
  } catch (error) {
    console.error('Error fetching sync licensing pitch:', error);
    res.status(500).json({ error: 'Failed to fetch sync licensing pitch' });
  }
};

/**
 * Create a new sync licensing pitch
 */
export const createPitch = async (req: Request, res: Response) => {
  try {
    const brandId = (req as any).user?.brand_id;
    const userId = (req as any).user?.id;
    const { title, description, status, song_ids } = req.body;

    if (!brandId) {
      return res.status(400).json({ error: 'Brand ID is required' });
    }

    if (!title || title.trim() === '') {
      return res.status(400).json({ error: 'Title is required' });
    }

    // Enforce plan sync pitches per month limit
    const limits = await getEffectiveLimitsForBrand(brandId);
    if (limits && limits.limit_sync_pitches_per_month !== null) {
      const now = new Date();
      const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
      const monthEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
      const countThisMonth = await SyncLicensingPitch.count({
        where: {
          brand_id: brandId,
          status: { [Op.notIn]: ['Deleted'] },
          createdAt: { [Op.gte]: monthStart, [Op.lt]: monthEnd },
        },
      });
      if (countThisMonth >= limits.limit_sync_pitches_per_month) {
        return res.status(402).json({
          error: 'LIMIT_REACHED',
          limit_type: 'sync_pitches',
          limit: limits.limit_sync_pitches_per_month,
        });
      }
    }

    const allowedStatuses = ['Draft', 'Sent'];
    const pitchStatus = allowedStatuses.includes(status) ? status : 'Draft';

    // Create the pitch
    const pitch = await SyncLicensingPitch.create({
      brand_id: brandId,
      title: title.trim(),
      description: description?.trim() || null,
      status: pitchStatus,
      created_by: userId
    });

    // Add songs if provided
    if (song_ids && Array.isArray(song_ids) && song_ids.length > 0) {
      // Verify all songs belong to this brand
      const songs = await Song.findAll({
        where: {
          id: song_ids,
          brand_id: brandId
        }
      });

      if (songs.length !== song_ids.length) {
        // Some songs don't belong to this brand or don't exist
        await pitch.destroy();
        return res.status(400).json({ error: 'One or more songs are invalid' });
      }

      // Create pitch-song associations
      const pitchSongs = song_ids.map((songId: number) => ({
        pitch_id: pitch.id,
        song_id: songId
      }));
      await SyncLicensingPitchSong.bulkCreate(pitchSongs);
    }

    // Fetch the complete pitch with associations
    const completePitch = await SyncLicensingPitch.findByPk(pitch.id, {
      include: [
        {
          model: User,
          as: 'creator',
          attributes: ['id', 'first_name', 'last_name', 'username']
        }
      ]
    });

    const pitchWithSongs = await enrichPitchWithSongs(completePitch);
    res.status(201).json({ pitch: pitchWithSongs });
  } catch (error) {
    console.error('Error creating sync licensing pitch:', error);
    res.status(500).json({ error: 'Failed to create sync licensing pitch' });
  }
};

/**
 * Update a sync licensing pitch
 */
export const updatePitch = async (req: Request, res: Response) => {
  try {
    const brandId = (req as any).user?.brand_id;
    const { id } = req.params;
    const pitchId = parseInt(id as string, 10);
    const { title, description, status, song_ids } = req.body;

    if (!pitchId || isNaN(pitchId) || pitchId <= 0) {
      return res.status(400).json({ error: 'Valid pitch ID is required' });
    }

    const pitch = await SyncLicensingPitch.findOne({
      where: { id: pitchId, brand_id: brandId }
    });

    if (!pitch) {
      return res.status(404).json({ error: 'Pitch not found' });
    }

    // Update basic fields
    if (title !== undefined) {
      if (title.trim() === '') {
        return res.status(400).json({ error: 'Title cannot be empty' });
      }
      pitch.title = title.trim();
    }
    if (description !== undefined) {
      pitch.description = description?.trim() || null;
    }
    const allowedStatuses = ['Draft', 'Sent', 'Deleted'];
    if (status !== undefined && allowedStatuses.includes(status)) {
      pitch.status = status;
    }

    await pitch.save();

    // Update songs if provided
    if (song_ids !== undefined && Array.isArray(song_ids)) {
      // Verify all songs belong to this brand
      if (song_ids.length > 0) {
        const songs = await Song.findAll({
          where: {
            id: song_ids,
            brand_id: brandId
          }
        });

        if (songs.length !== song_ids.length) {
          return res.status(400).json({ error: 'One or more songs are invalid' });
        }
      }

      // Remove existing associations
      await SyncLicensingPitchSong.destroy({
        where: { pitch_id: pitchId }
      });

      // Create new associations
      if (song_ids.length > 0) {
        const pitchSongs = song_ids.map((songId: number) => ({
          pitch_id: pitchId,
          song_id: songId
        }));
        await SyncLicensingPitchSong.bulkCreate(pitchSongs);
      }
    }

    // Fetch the complete pitch with associations
    const completePitch = await SyncLicensingPitch.findByPk(pitchId, {
      include: [
        {
          model: User,
          as: 'creator',
          attributes: ['id', 'first_name', 'last_name', 'username']
        }
      ]
    });

    const pitchWithSongs = await enrichPitchWithSongs(completePitch);
    res.json({ pitch: pitchWithSongs });
  } catch (error) {
    console.error('Error updating sync licensing pitch:', error);
    res.status(500).json({ error: 'Failed to update sync licensing pitch' });
  }
};

/**
 * Delete a sync licensing pitch
 */
/**
 * Search songs for adding to a pitch (only songs with master audio)
 */
export const searchSongs = async (req: Request, res: Response) => {
  try {
    const brandId = (req as any).user?.brand_id;
    const search = req.query.search as string || '';
    const limit = parseInt(req.query.limit as string) || 20;

    if (!brandId) {
      return res.status(400).json({ error: 'Brand ID is required' });
    }

    const whereClause: any = {
      brand_id: brandId,
      // Only include songs that have master audio files
      audio_file: { [Op.and]: [{ [Op.ne]: null }, { [Op.ne]: '' }] }
    };

    if (search.trim()) {
      const escapedSearch = escapeLikeWildcards(search.trim());
      const likeCondition = { [Op.like]: `%${escapedSearch}%` };

      // Find release IDs where an artist name matches the search
      const matchingReleases = await Release.findAll({
        attributes: ['id'],
        include: [{
          model: Artist,
          as: 'artists',
          where: { name: likeCondition },
          attributes: [],
          through: { attributes: [] }
        }]
      });
      const matchingReleaseIds = matchingReleases.map(r => r.id);

      // Find song IDs linked to those releases via the ReleaseSong join table
      let matchingSongIds: number[] = [];
      if (matchingReleaseIds.length > 0) {
        const releaseSongRows = await ReleaseSong.findAll({
          where: { release_id: { [Op.in]: matchingReleaseIds } },
          attributes: ['song_id']
        });
        matchingSongIds = releaseSongRows.map((rs: any) => rs.song_id);
      }

      whereClause[Op.or] = [
        { title: likeCondition },
        ...(matchingSongIds.length > 0
          ? [{ id: { [Op.in]: matchingSongIds } }]
          : [])
      ];
    }

    const songs = await Song.findAll({
      where: whereClause,
      limit,
      order: [['title', 'ASC']],
      include: [
        {
          model: Release,
          as: 'releases',
          attributes: ['id', 'title', 'cover_art'],
          through: { attributes: [] }
        },
        {
          model: SongAuthor,
          as: 'authors',
          attributes: ['id']
        },
        {
          model: SongComposer,
          as: 'composers',
          attributes: ['id']
        }
      ]
    });

    const songsWithArtists = await enrichSongsWithArtists(songs);

    res.json({ songs: songsWithArtists });
  } catch (error) {
    console.error('Error searching songs:', error);
    res.status(500).json({ error: 'Failed to search songs' });
  }
};

/**
 * Download masters for a pitch as a zip file
 */
export const downloadMasters = async (req: Request, res: Response) => {
  try {
    const brandId = (req as any).user?.brand_id;
    const { id } = req.params;
    const pitchId = parseInt(id as string, 10);

    if (!pitchId || isNaN(pitchId) || pitchId <= 0) {
      return res.status(400).json({ error: 'Valid pitch ID is required' });
    }

    // Get the pitch
    const pitch = await SyncLicensingPitch.findOne({
      where: { id: pitchId, brand_id: brandId }
    });

    if (!pitch) {
      return res.status(404).json({ error: 'Pitch not found' });
    }

    // Get songs with audio files for this pitch
    const songs = await Song.findAll({
      where: {
        audio_file: { [Op.and]: [{ [Op.ne]: null }, { [Op.ne]: '' }] }
      },
      include: [
        {
          model: SyncLicensingPitch,
          as: 'pitches',
          where: { id: pitchId },
          attributes: [],
          through: { attributes: [] }
        },
        {
          model: Release,
          as: 'releases',
          attributes: ['id', 'title'],
          through: { attributes: [] }
        }
      ]
    });

    if (songs.length === 0) {
      return res.status(404).json({ error: 'No songs with master audio found in this pitch' });
    }

    // Sanitize pitch title for filename
    const sanitizedTitle = pitch.title
      .replace(/[^a-zA-Z0-9\s\-_]/g, '')
      .replace(/\s+/g, '_')
      .trim();

    // Set response headers for zip download
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${sanitizedTitle}_masters.zip"`);

    // Create zip archive
    const archive = await getZipArchive({ zlib: { level: 5 } });

    // Handle archive errors
    archive.on('error', (err) => {
      console.error('Archive error:', err);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to create zip archive' });
      }
    });

    // Pipe archive to response
    archive.pipe(res);

    // Add each song's audio file to the archive
    for (const song of songs) {
      const songData = song.toJSON() as any;
      if (songData.audio_file) {
        try {
          // Get the file stream from S3
          const streamResult = await getS3ObjectStream({
            Bucket: process.env.S3_BUCKET_MASTERS!,
            Key: songData.audio_file
          });

          // Extract original filename from the S3 key or use song title
          const s3Key = songData.audio_file;
          const originalFilename = s3Key.substring(s3Key.lastIndexOf('/') + 1);

          // Create a clean filename: "Song Title - Release Title.ext"
          const extension = originalFilename.substring(originalFilename.lastIndexOf('.')) || '.wav';
          const releaseTitle = songData.releases?.[0]?.title || 'Unknown Release';
          const cleanFilename = `${songData.title} - ${releaseTitle}${extension}`
            .replace(/[^a-zA-Z0-9\s\-_.]/g, '')
            .replace(/\s+/g, ' ')
            .trim();

          // Add file to archive
          archive.append(streamResult.Body as Readable, { name: cleanFilename });
        } catch (s3Error) {
          console.error(`Failed to fetch audio for song ${songData.id}:`, s3Error);
          // Continue with other files
        }
      }
    }

    // Finalize the archive
    await archive.finalize();
  } catch (error) {
    console.error('Error downloading masters:', error);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Failed to download masters' });
    }
  }
};

/**
 * Download lyrics for a pitch as a text file
 */
export const downloadLyrics = async (req: Request, res: Response) => {
  try {
    const brandId = (req as any).user?.brand_id;
    const { id } = req.params;
    const pitchId = parseInt(id as string, 10);

    if (!pitchId || isNaN(pitchId) || pitchId <= 0) {
      return res.status(400).json({ error: 'Valid pitch ID is required' });
    }

    // Get the pitch
    const pitch = await SyncLicensingPitch.findOne({
      where: { id: pitchId, brand_id: brandId }
    });

    if (!pitch) {
      return res.status(404).json({ error: 'Pitch not found' });
    }

    // Get songs with lyrics for this pitch
    const songs = await Song.findAll({
      where: {
        lyrics: { [Op.and]: [{ [Op.ne]: null }, { [Op.ne]: '' }] }
      },
      include: [
        {
          model: SyncLicensingPitch,
          as: 'pitches',
          where: { id: pitchId },
          attributes: [],
          through: { attributes: [] }
        },
        {
          model: Release,
          as: 'releases',
          attributes: ['id', 'title'],
          through: { attributes: [] }
        },
        {
          model: SongAuthor,
          as: 'authors',
          include: [
            {
              model: Songwriter,
              as: 'songwriter',
              attributes: ['id', 'name']
            }
          ]
        }
      ],
      order: [['title', 'ASC']]
    });

    if (songs.length === 0) {
      return res.status(404).json({ error: 'No songs with lyrics found in this pitch' });
    }

    // Build the lyrics text content
    let lyricsContent = `LYRICS - ${pitch.title}\n`;
    lyricsContent += `${'='.repeat(50)}\n\n`;

    for (const song of songs) {
      const songData = song.toJSON() as any;
      const releaseTitle = songData.releases?.[0]?.title || 'Unknown Release';

      // Get author names
      const authorNames = songData.authors
        ?.map((author: any) => author.songwriter?.name)
        .filter((name: string | undefined) => name)
        .join(', ') || '';

      lyricsContent += `${songData.title}\n`;
      lyricsContent += `From: ${releaseTitle}\n`;
      if (authorNames) {
        lyricsContent += `Written by: ${authorNames}\n`;
      }
      lyricsContent += `${'-'.repeat(40)}\n\n`;
      lyricsContent += `${songData.lyrics}\n\n`;
      lyricsContent += `${'='.repeat(50)}\n\n`;
    }

    // Sanitize pitch title for filename
    const sanitizedTitle = pitch.title
      .replace(/[^a-zA-Z0-9\s\-_]/g, '')
      .replace(/\s+/g, '_')
      .trim();

    // Set response headers for text file download
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${sanitizedTitle}_lyrics.txt"`);

    res.send(lyricsContent);
  } catch (error) {
    console.error('Error downloading lyrics:', error);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Failed to download lyrics' });
    }
  }
};

/**
 * Download B-Sheet (metadata spreadsheet) for a pitch
 */
export const downloadBSheet = async (req: Request, res: Response) => {
  try {
    const brandId = (req as any).user?.brand_id;
    const { id } = req.params;
    const pitchId = parseInt(id as string, 10);

    if (!pitchId || isNaN(pitchId) || pitchId <= 0) {
      return res.status(400).json({ error: 'Valid pitch ID is required' });
    }

    // Get the pitch
    const pitch = await SyncLicensingPitch.findOne({
      where: { id: pitchId, brand_id: brandId }
    });

    if (!pitch) {
      return res.status(404).json({ error: 'Pitch not found' });
    }

    // Get songs for this pitch with all metadata
    const songs = await Song.findAll({
      include: [
        {
          model: SyncLicensingPitch,
          as: 'pitches',
          where: { id: pitchId },
          attributes: [],
          through: { attributes: [] }
        },
        {
          model: Release,
          as: 'releases',
          attributes: ['id', 'title', 'release_date'],
          through: { attributes: [] }
        },
        {
          model: SongAuthor,
          as: 'authors',
          attributes: ['id', 'share_percentage'],
          include: [
            {
              model: Songwriter,
              as: 'songwriter',
              attributes: ['id', 'name', 'pro_affiliation', 'ipi_number']
            }
          ]
        },
        {
          model: SongComposer,
          as: 'composers',
          attributes: ['id', 'share_percentage'],
          include: [
            {
              model: Songwriter,
              as: 'songwriter',
              attributes: ['id', 'name', 'pro_affiliation', 'ipi_number']
            }
          ]
        }
      ],
      order: [['title', 'ASC']]
    });

    if (songs.length === 0) {
      return res.status(404).json({ error: 'No songs found in this pitch' });
    }

    const songsWithArtists = await enrichSongsWithArtists(songs);

    // Batch-fetch brand names for release label (uses the song's brand, not the user's,
    // so child-brand releases display their own label name)
    const brandIds = [...new Set(songs.map(s => (s as any).brand_id).filter(Boolean))];
    const brands = brandIds.length > 0
      ? await Brand.findAll({ where: { id: brandIds }, attributes: ['id', 'brand_name'] })
      : [];
    const brandNameMap = new Map<number, string>();
    for (const b of brands) {
      const bd = b.toJSON() as any;
      brandNameMap.set(bd.id, bd.brand_name);
    }

    // Create workbook
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('Metadata');

    // TODO: Move publisher info to a brand-level database table so each brand can have its own publisher details
    const PUBLISHER_NAME = process.env.BSHEET_PUBLISHER_NAME || '';
    const PUBLISHER_PRO = process.env.BSHEET_PUBLISHER_PRO || '';
    const PUBLISHER_IPI = process.env.BSHEET_PUBLISHER_IPI || '';
    const PUBLISHER_PHONE = process.env.BSHEET_PUBLISHER_PHONE || '';
    const PUBLISHER_EMAIL = process.env.BSHEET_PUBLISHER_EMAIL || '';
    const PUBLISHER_CUT = 100;

    // Define styles
    const redBoldTitle: Partial<ExcelJS.Font> = { bold: true, size: 22, color: { argb: 'FFFF0000' } };
    const boldFont: Partial<ExcelJS.Font> = { bold: true };
    const requiredStyle: Partial<ExcelJS.Font> = { bold: true, size: 13, color: { argb: 'FFFF0000' } };
    const headerFont: Partial<ExcelJS.Font> = { bold: true, size: 13, color: { argb: 'FF000000' } };
    const dataFont: Partial<ExcelJS.Font> = { size: 12 };
    const instructionFont: Partial<ExcelJS.Font> = { bold: true, size: 12, color: { argb: 'FF000000' } };

    const yellowFill: ExcelJS.FillPattern = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF00' } };
    const orangeFill: ExcelJS.FillPattern = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFF9900' } };
    const pinkFill: ExcelJS.FillPattern = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEAD1DC' } };
    const lightGreenFill: ExcelJS.FillPattern = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9EAD3' } };
    const writerBlueFill: ExcelJS.FillPattern = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFC9DAF8' } };
    const publisherGreenFill: ExcelJS.FillPattern = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9EAD3' } };
    const masterYellowFill: ExcelJS.FillPattern = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF2CC' } };
    const featuredPurpleFill: ExcelJS.FillPattern = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE5DFEC' } };

    const centerAlign: Partial<ExcelJS.Alignment> = { horizontal: 'center', wrapText: true };

    const thinBorder: Partial<ExcelJS.Borders> = {
      top: { style: 'thin', color: { argb: 'FF000000' } },
      left: { style: 'thin', color: { argb: 'FF000000' } },
      bottom: { style: 'thin', color: { argb: 'FF000000' } },
      right: { style: 'thin', color: { argb: 'FF000000' } }
    };

    const bottomBorder: Partial<ExcelJS.Borders> = {
      bottom: { style: 'thin', color: { argb: 'FF000000' } }
    };

    // Row 1: Title
    const row1 = worksheet.addRow(['Please download this split sheet to fill out the infomation of the song(s) that you are submitting.']);
    row1.getCell(1).font = redBoldTitle;

    // Row 2: Certification
    const row2 = worksheet.addRow(['', 'I, THE APPLICANT(S) CERTIFY THAT I HAVE SUBMITTED MY MUSIC LISTED HERE AND ALL INFORMATION IS TRUE AND CORRECT.']);
    row2.getCell(2).font = boldFont;

    // Row 3: Empty
    worksheet.addRow([]);

    // Row 4: Required markers for columns 11-27
    const row4 = worksheet.addRow([]);
    for (let col = 11; col <= 27; col++) {
      const cell = row4.getCell(col);
      cell.value = '*Required';
      cell.font = requiredStyle;
      cell.fill = yellowFill;
      cell.alignment = centerAlign;
    }

    // Row 5: Required markers (col 6-7) and Instructions (col 11+)
    const row5 = worksheet.addRow([]);
    row5.getCell(6).value = '*Required';
    row5.getCell(6).font = requiredStyle;
    row5.getCell(6).fill = yellowFill;
    row5.getCell(6).alignment = centerAlign;
    row5.getCell(7).value = '*Required';
    row5.getCell(7).font = requiredStyle;
    row5.getCell(7).fill = yellowFill;
    row5.getCell(7).alignment = centerAlign;
    // Instructions spanning multiple columns
    const instructionText = 'Make sure to separately fill out the correct information for each writer, publisher, and master holder if there is more than one.';
    row5.getCell(11).value = instructionText;
    row5.getCell(11).font = instructionFont;
    row5.getCell(11).fill = orangeFill;
    worksheet.mergeCells(5, 11, 5, 27);

    // Row 6: Group headers
    const row6 = worksheet.addRow([]);
    // Required markers for col 1-2
    row6.getCell(1).value = '*Required';
    row6.getCell(1).font = requiredStyle;
    row6.getCell(1).fill = yellowFill;
    row6.getCell(1).alignment = centerAlign;
    row6.getCell(2).value = '*Required';
    row6.getCell(2).font = requiredStyle;
    row6.getCell(2).fill = yellowFill;
    row6.getCell(2).alignment = centerAlign;
    // Writer's Info (col 11-17)
    row6.getCell(11).value = "Writer's Info";
    row6.getCell(11).font = headerFont;
    row6.getCell(11).fill = writerBlueFill;
    row6.getCell(11).alignment = centerAlign;
    worksheet.mergeCells(6, 11, 6, 17);
    // Publisher's Info (col 18-23)
    row6.getCell(18).value = "Publisher's Info";
    row6.getCell(18).font = headerFont;
    row6.getCell(18).fill = publisherGreenFill;
    row6.getCell(18).alignment = centerAlign;
    worksheet.mergeCells(6, 18, 6, 23);
    // Master holder's Info (col 24-27)
    row6.getCell(24).value = "Master holder's Info";
    row6.getCell(24).font = headerFont;
    row6.getCell(24).fill = masterYellowFill;
    row6.getCell(24).alignment = centerAlign;
    worksheet.mergeCells(6, 24, 6, 27);
    // Featured Artist's Info (col 28-30)
    row6.getCell(28).value = "Featured Artist's Info";
    row6.getCell(28).font = { bold: true, size: 12, color: { argb: 'FF000000' } };
    row6.getCell(28).fill = featuredPurpleFill;
    row6.getCell(28).alignment = centerAlign;
    worksheet.mergeCells(6, 28, 6, 30);

    // Row 7: Column headers
    const headerRow = worksheet.addRow([
      'Song Title',
      'Artist Name',
      'Song Description',
      'ISRC',
      'PRO Work ID/IPI',
      'Non-exclusive',
      'DBP YouTube/Social Media Promotion',
      'Release Date',
      'Release Label',
      'Album/EP Title',
      "Writer(s) First Name",
      "Writer(s) Last Name",
      "Writer's PRO Society Name",
      "Writer's IPI #",
      "Writer's Phone Number",
      "Writer's Email",
      "Writer's Cut %",
      "Publisher(s) Name",
      "Publisher's PRO Society Name",
      "Publisher's IPI #",
      "Publisher's Phone Number",
      "Publisher's Email",
      "Publisher's Cut %",
      "Master holder(s) Name",
      "Master holder's Phone Number",
      "Master holder's Email",
      "Master holder's Cut %",
      "Featured Artist(s)'s Name and Role",
      "Featured Artist(s)'s Real Name",
      "Featured Artist(s)'s Email",
      'Notes'
    ]);
    // Style all header cells
    for (let col = 1; col <= 31; col++) {
      const cell = headerRow.getCell(col);
      cell.font = headerFont;
      cell.alignment = centerAlign;
      cell.border = thinBorder;
      // Special backgrounds for certain columns
      if (col === 6) cell.fill = pinkFill;
      if (col === 7) cell.fill = lightGreenFill;
    }

    // Add song data
    for (const song of songsWithArtists) {
      const artistNames = song.release?.artists?.map((a: any) => a.name).join(', ') || '';
      const releaseDate = song.release?.release_date
        ? new Date(song.release.release_date).toISOString().split('T')[0]
        : '';
      const releaseTitle = song.release?.title || '';
      const releaseLabel = brandNameMap.get(song.brand_id) || '';

      // Combine authors and composers as writers
      // 50% split evenly among authors, 50% split evenly among composers
      // If someone is both author and composer, consolidate their percentage
      const writerMap = new Map<number, any>();

      const authorCount = song.authors?.filter((a: any) => a.songwriter).length || 0;
      const composerCount = song.composers?.filter((c: any) => c.songwriter).length || 0;
      const authorShare = authorCount > 0 ? 50 / authorCount : 0;
      const composerShare = composerCount > 0 ? 50 / composerCount : 0;

      if (song.authors?.length) {
        for (const author of song.authors) {
          if (author.songwriter) {
            const id = author.songwriter.id;
            if (writerMap.has(id)) {
              // Add author share to existing entry
              writerMap.get(id).share_percentage += authorShare;
            } else {
              writerMap.set(id, {
                ...author.songwriter,
                share_percentage: authorShare
              });
            }
          }
        }
      }
      if (song.composers?.length) {
        for (const composer of song.composers) {
          if (composer.songwriter) {
            const id = composer.songwriter.id;
            if (writerMap.has(id)) {
              // Add composer share to existing entry (person is both author and composer)
              writerMap.get(id).share_percentage += composerShare;
            } else {
              writerMap.set(id, {
                ...composer.songwriter,
                share_percentage: composerShare
              });
            }
          }
        }
      }

      const writers = Array.from(writerMap.values());

      // If no writers, add song with empty writer info
      if (writers.length === 0) {
        const dataRow = worksheet.addRow([
          song.title,
          artistNames,
          '', // Song Description
          song.isrc || '',
          '', // PRO Work ID/IPI
          '✓', // Non-exclusive
          '', // DBP YouTube/Social Media Promotion
          releaseDate,
          releaseLabel, // Release Label
          releaseTitle,
          '', // Writer First Name
          '', // Writer Last Name
          'N/A', // Writer PRO
          'N/A', // Writer IPI
          '', // Writer Phone
          '', // Writer Email
          '', // Writer Cut %
          PUBLISHER_NAME,
          PUBLISHER_PRO,
          PUBLISHER_IPI,
          PUBLISHER_PHONE,
          PUBLISHER_EMAIL,
          PUBLISHER_CUT,
          PUBLISHER_NAME, // Master holder
          PUBLISHER_PHONE,
          PUBLISHER_EMAIL,
          PUBLISHER_CUT,
          '', // Featured Artist Name and Role
          '', // Featured Artist Real Name
          '' // Featured Artist Email
        ]);
        // Apply data row styling to all columns (with bottom border since it's the only row for this song)
        for (let col = 1; col <= 31; col++) {
          const cell = dataRow.getCell(col);
          cell.font = dataFont;
          cell.border = bottomBorder;
          if (col === 6) cell.fill = pinkFill;
        }
      } else {
        // Add row for first writer with all song info
        const firstWriter = writers[0];
        const nameParts = splitName(firstWriter.name || '');

        const dataRow = worksheet.addRow([
          song.title,
          artistNames,
          '', // Song Description
          song.isrc || '',
          '', // PRO Work ID/IPI
          '✓', // Non-exclusive
          '', // DBP YouTube/Social Media Promotion
          releaseDate,
          releaseLabel, // Release Label
          releaseTitle,
          nameParts.firstName,
          nameParts.lastName,
          firstWriter.pro_affiliation || 'N/A',
          firstWriter.ipi_number || 'N/A',
          '', // Writer Phone
          '', // Writer Email
          firstWriter.share_percentage || 100,
          PUBLISHER_NAME,
          PUBLISHER_PRO,
          PUBLISHER_IPI,
          PUBLISHER_PHONE,
          PUBLISHER_EMAIL,
          PUBLISHER_CUT,
          PUBLISHER_NAME, // Master holder
          PUBLISHER_PHONE,
          PUBLISHER_EMAIL,
          PUBLISHER_CUT,
          '', // Featured Artist Name and Role
          '', // Featured Artist Real Name
          '' // Featured Artist Email
        ]);
        // Apply data row styling to all columns (no border for first writer, border added to last)
        const isOnlyWriter = writers.length === 1;
        for (let col = 1; col <= 31; col++) {
          const cell = dataRow.getCell(col);
          cell.font = dataFont;
          if (isOnlyWriter) cell.border = bottomBorder;
          if (col === 6) cell.fill = pinkFill;
        }

        // Add additional rows for remaining writers (with only writer info)
        for (let i = 1; i < writers.length; i++) {
          const writer = writers[i];
          const writerNameParts = splitName(writer.name || '');
          const isLastWriter = i === writers.length - 1;

          const contRow = worksheet.addRow([
            '', // Song Title (empty for continuation rows)
            '', // Artist Name
            '', // Song Description
            '', // ISRC
            '', // PRO Work ID/IPI
            '', // Non-exclusive
            '', // DBP YouTube/Social Media Promotion
            '', // Release Date
            '', // Release Label
            '', // Album/EP Title
            writerNameParts.firstName,
            writerNameParts.lastName,
            writer.pro_affiliation || 'N/A',
            writer.ipi_number || 'N/A',
            '', // Writer Phone
            '', // Writer Email
            writer.share_percentage || 0,
            '', // Publisher (empty for continuation)
            '', // Publisher PRO
            '', // Publisher IPI
            '', // Publisher Phone
            '', // Publisher Email
            '', // Publisher Cut
            '', // Master holder
            '', // Master holder Phone
            '', // Master holder Email
            '', // Master holder Cut
            '', // Featured Artist
            '', // Featured Artist Real Name
            '' // Featured Artist Email
          ]);
          // Apply data row styling to all columns (bottom border only on last writer)
          for (let col = 1; col <= 31; col++) {
            const cell = contRow.getCell(col);
            cell.font = dataFont;
            if (isLastWriter) cell.border = bottomBorder;
          }
        }
      }
    }

    // Set column widths (matching the sample file)
    worksheet.columns = [
      { width: 30.33 }, // Song Title
      { width: 25.11 }, // Artist Name
      { width: 28.00 }, // Song Description
      { width: 17.11 }, // ISRC
      { width: 15.56 }, // PRO Work ID/IPI
      { width: 13.11 }, // Non-exclusive
      { width: 9.44 },  // DBP YouTube
      { width: 16.89 }, // Release Date
      { width: 20.56 }, // Release Label
      { width: 13.78 }, // Album/EP Title
      { width: 17.78 }, // Writer First Name
      { width: 16.78 }, // Writer Last Name
      { width: 38.67 }, // Writer PRO
      { width: 36.67 }, // Writer IPI
      { width: 16.89 }, // Writer Phone
      { width: 23.67 }, // Writer Email
      { width: 10.44 }, // Writer Cut %
      { width: 58.00 }, // Publisher Name
      { width: 16.67 }, // Publisher PRO
      { width: 16.22 }, // Publisher IPI
      { width: 13.11 }, // Publisher Phone
      { width: 19.78 }, // Publisher Email
      { width: 10.33 }, // Publisher Cut %
      { width: 25.00 }, // Master holder Name
      { width: 16.78 }, // Master holder Phone
      { width: 19.67 }, // Master holder Email
      { width: 11.67 }, // Master holder Cut %
      { width: 19.44 }, // Featured Artist Name
      { width: 19.22 }, // Featured Artist Real Name
      { width: 27.00 }, // Featured Artist Email
      { width: 35.89 }  // Notes
    ];

    // Sanitize pitch title for filename
    const sanitizedTitle = pitch.title
      .replace(/[^a-zA-Z0-9\s\-_]/g, '')
      .replace(/\s+/g, '_')
      .trim();

    // Set response headers
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${sanitizedTitle}_b-sheet.xlsx"`);

    // Write to response
    await workbook.xlsx.write(res);
    res.end();
  } catch (error) {
    console.error('Error downloading B-Sheet:', error);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Failed to download B-Sheet' });
    }
  }
};

/**
 * Trigger AI summary generation for a single song.
 * Delegates to the shared songAI utility which uses Essentia for audio analysis.
 * Responds immediately — generation runs in the background.
 * POST /api/sync-licensing/songs/:songId/generate-summary
 */
export const generateSongSummary = async (req: Request, res: Response): Promise<void> => {
  const brandId = (req as any).user?.brand_id;
  const songId = parseInt(req.params.songId as string, 10);

  if (isNaN(songId)) {
    res.status(400).json({ error: 'Invalid song ID' });
    return;
  }

  const song = await Song.findOne({ where: { id: songId, brand_id: brandId } });
  if (!song) {
    res.status(404).json({ error: 'Song not found' });
    return;
  }

  if (!process.env.GROQ_API_KEY) {
    res.status(500).json({ error: 'AI generation is not configured. Set GROQ_API_KEY.' });
    return;
  }

  generateSongSummaryBackground(songId);
  res.json({ song_id: songId, message: 'Summary generation started.' });
};

/**
 * Extract meaningful keywords from a pitch title and description.
 * Strips common stop words and returns unique lowercased tokens of 3+ characters.
 */
function extractKeywords(text: string): string[] {
  const stopWords = new Set([
    'the', 'and', 'for', 'with', 'that', 'this', 'are', 'was', 'has', 'have',
    'but', 'not', 'from', 'they', 'will', 'been', 'our', 'about', 'more',
    'into', 'its', 'also', 'can', 'all', 'any', 'one', 'two', 'use', 'used',
  ]);
  return [...new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter(w => w.length >= 3 && !stopWords.has(w))
  )];
}

/**
 * Get AI-powered song recommendations for a sync licensing pitch.
 *
 * Two-stage approach to minimise Groq token usage:
 *   1. SQL pre-filter — run LIKE queries on ai_summary and title using pitch keywords,
 *      capping candidates at 30 songs.
 *   2. LLM ranking — send only those ~30 candidates to Groq for ranked matching with reasons.
 *
 * POST /api/sync-licensing/:id/recommendations
 */
export const getPitchRecommendations = async (req: Request, res: Response): Promise<void> => {
  try {
    const brandId = (req as any).user?.brand_id;

    // Accept title/description from body (unsaved pitch) or fall back to loading a saved pitch by ID
    let title: string;
    let description: string | undefined;

    if (req.body?.title) {
      title = req.body.title;
      description = req.body.description || undefined;
    } else {
      const pitchId = parseInt(req.params.id as string, 10);
      if (isNaN(pitchId)) {
        res.status(400).json({ error: 'Invalid pitch ID' });
        return;
      }
      const pitch = await SyncLicensingPitch.findOne({ where: { id: pitchId, brand_id: brandId } });
      if (!pitch) {
        res.status(404).json({ error: 'Pitch not found' });
        return;
      }
      title = pitch.title;
      description = pitch.description || undefined;
    }

    const apiKey = process.env.GROQ_API_KEY;
    if (!apiKey) {
      res.status(500).json({ error: 'AI generation is not configured. Set GROQ_API_KEY.' });
      return;
    }

    // --- Stage 1: SQL keyword pre-filter ---
    const pitchText = [title, description].filter(Boolean).join(' ');
    const keywords = extractKeywords(pitchText);

    const baseWhere: any = {
      brand_id: brandId,
      ai_summary: { [Op.and]: [{ [Op.not]: null }, { [Op.ne]: '' }] },
    };

    let candidates: Song[];

    // Require meaningful pitch content — title alone with no keywords is not enough
    const pitchHasEnoughContext = keywords.length >= 3 || (keywords.length >= 2 && description && description.trim().length >= 20);

    if (!pitchHasEnoughContext) {
      res.json({ recommendations: [], insufficient_context: true });
      return;
    }

    if (keywords.length > 0) {
      // Build OR conditions: each keyword matched against ai_summary OR title
      const keywordConditions = keywords.map(kw => {
        const escaped = escapeLikeWildcards(kw);
        return {
          [Op.or]: [
            { ai_summary: { [Op.like]: `%${escaped}%` } },
            { title: { [Op.like]: `%${escaped}%` } },
          ],
        };
      });

      candidates = await Song.findAll({
        where: { ...baseWhere, [Op.or]: keywordConditions },
        attributes: ['id', 'title', 'ai_summary', 'audio_key', 'audio_scale', 'audio_energy', 'audio_danceability', 'audio_loudness', 'audio_mood'],
        limit: 30,
        order: [['title', 'ASC']],
      });

      // If keyword filter returns too few results, fall back to any summarised songs
      if (candidates.length < 5) {
        candidates = await Song.findAll({
          where: baseWhere,
          attributes: ['id', 'title', 'ai_summary', 'audio_key', 'audio_scale', 'audio_energy', 'audio_danceability', 'audio_loudness', 'audio_mood'],
          limit: 30,
          order: [['updatedAt', 'DESC']],
        });
      }
    } else {
      candidates = await Song.findAll({
        where: baseWhere,
        attributes: ['id', 'title', 'ai_summary', 'audio_key', 'audio_scale', 'audio_energy', 'audio_danceability', 'audio_loudness', 'audio_mood'],
        limit: 30,
        order: [['updatedAt', 'DESC']],
      });
    }

    if (candidates.length === 0) {
      res.status(422).json({
        error: 'No songs have AI summaries yet. Generate summaries for your songs first.',
      });
      return;
    }

    // --- Stage 2: LLM ranking of the pre-filtered candidates ---
    const songList = candidates
      .map(s => `[ID:${s.id}] "${s.title}" — ${s.ai_summary}`)
      .join('\n');

    const pitchContext = [
      `Pitch title: "${title}"`,
      description ? `Pitch description: ${description}` : '',
    ].filter(Boolean).join('\n');

    const prompt = `You are a music supervisor assistant helping match songs to a sync licensing opportunity.

${pitchContext}

Below is a pre-filtered set of candidate songs with their IDs and mood/theme descriptions:

${songList}

Return a JSON array of the best-matching songs in order of relevance (up to 10, fewer if fewer candidates exist). Only include songs you are genuinely confident about — omit any song where the match is weak or uncertain. Each element must be an object with:
- "song_id": the integer ID from the list above
- "reason": one sentence explaining why this song fits the pitch
- "confidence": a number from 0 to 100 representing how confident you are in this match (e.g. 90 = very strong match, 60 = plausible but uncertain)

Return ONLY valid JSON — no markdown fences, no preamble, no trailing text. Example format:
[{"song_id":1,"reason":"Upbeat energy matches the dynamic feel of the pitch.","confidence":88}]`;

    const groq = new Groq({ apiKey });
    const completion = await groq.chat.completions.create({
      model: process.env.GROQ_MODEL || 'openai/gpt-oss-120b',
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.3,
    });

    const rawText = completion.choices[0]?.message?.content?.trim() || '';

    let recommendations: { song_id: number; reason: string; confidence?: number }[];
    try {
      recommendations = JSON.parse(rawText);
      if (!Array.isArray(recommendations)) throw new Error('Not an array');
    } catch {
      console.error('Failed to parse LLM recommendations JSON:', rawText);
      res.status(500).json({ error: 'AI returned an unexpected response. Please try again.' });
      return;
    }

    // Validate against the known candidate IDs and enforce 75% confidence threshold
    const CONFIDENCE_THRESHOLD = 75;
    const knownIds = new Set(candidates.map(s => s.id));
    const candidateMap = new Map(candidates.map(s => [s.id, s.toJSON() as any]));

    const validatedBase = recommendations
      .filter(r => typeof r.song_id === 'number' && knownIds.has(r.song_id))
      .filter(r => typeof r.confidence !== 'number' || r.confidence >= CONFIDENCE_THRESHOLD)
      .map(r => ({
        song_id: r.song_id,
        reason: typeof r.reason === 'string' ? r.reason : '',
        confidence: typeof r.confidence === 'number' ? r.confidence : null,
      }));

    // Enrich validated songs with release + artist data (same shape as searchSongs)
    const validatedIds = validatedBase.map(r => r.song_id);
    const enrichedSongs = await Song.findAll({
      where: { id: validatedIds },
      include: [
        { model: Release, as: 'releases', attributes: ['id', 'title', 'cover_art'], through: { attributes: [] } },
        { model: SongAuthor, as: 'authors', attributes: ['id'] },
        { model: SongComposer, as: 'composers', attributes: ['id'] },
      ],
    });
    const enrichedWithArtists = await enrichSongsWithArtists(enrichedSongs);
    const enrichedMap = new Map(enrichedWithArtists.map((s: any) => [s.id, s]));

    const validated = validatedBase.map(r => {
      const s = enrichedMap.get(r.song_id) || {};
      const c = candidateMap.get(r.song_id) || {};
      return {
        song_id: r.song_id,
        title: s.title || c.title || '',
        ai_summary: c.ai_summary || '',
        reason: r.reason,
        confidence: r.confidence,
        audio_key: s.audio_key ?? null,
        audio_scale: s.audio_scale ?? null,
        audio_energy: s.audio_energy ?? null,
        audio_danceability: s.audio_danceability ?? null,
        audio_loudness: s.audio_loudness ?? null,
        audio_mood: s.audio_mood ?? null,
        audio_file_mp3: s.audio_file_mp3 ?? null,
        isrc: s.isrc ?? null,
        lyrics: s.lyrics ?? null,
        authors: s.authors ?? [],
        composers: s.composers ?? [],
        release: s.release ?? null,
      };
    });

    res.json({ recommendations: validated });
  } catch (error: any) {
    console.error('Error getting pitch recommendations:', error);
    res.status(500).json({ error: 'Failed to get recommendations' });
  }
};

/**
 * Helper function to split a full name into first and last name
 * Last name is the last word, first name is everything else
 */
function splitName(fullName: string): { firstName: string; lastName: string } {
  const parts = fullName.trim().split(/\s+/);
  if (parts.length === 0) {
    return { firstName: '', lastName: '' };
  }
  if (parts.length === 1) {
    return { firstName: parts[0], lastName: '' };
  }
  const lastName = parts[parts.length - 1];
  const firstName = parts.slice(0, -1).join(' ');
  return { firstName, lastName };
}
