import { Request, Response } from 'express';
import { Op, fn, col } from 'sequelize';
import { Earning, Royalty, Payment, PaymentMethod, Artist, Release, RecuperableExpense, ReleaseArtist, Brand, ArtistAccess, User, Product, ProductArtist, Song, ReleaseSong, SongCollaborator } from '../models';
import { sequelize } from '../config/database';
import { sendEarningsNotification, sendEarningAdminNotification, sendEmailWithAttachment, getBrandAndParentAdministrators } from '../utils/emailService';
import { createNotificationsForUsers, getArtistTeamAndAdminUserIds, getArtistTeamUserIds, getBrandAndParentAdminUserIds } from '../utils/notificationService';
import { PaymentService } from '../utils/paymentService';
import { calculatePlatformFeeForMusicEarnings, calculatePlatformFeeForMerchEarnings } from '../utils/platformFeeCalculator';
import { getLockedArtistIds, isArtistLocked } from '../utils/artistUtils';
import { getBrandFrontendUrl } from '../utils/brandUtils';
import { getAccessibleArtistIds, getReleaseSongAccess, hideRestrictedSplits, getSongIdsByArtist, inheritSongSplitsFromRelease, pickSplitFields, validateSongSplits } from '../utils/songSplits';
import csv from 'csv-parser';
import * as fuzz from 'fuzzball';
import { Readable } from 'stream';
// @ts-ignore — no type declarations for wink-bm25-text-search
import winkBM25 from 'wink-bm25-text-search';

interface AuthRequest extends Request {
  user?: any;
}

// EARNINGS MANAGEMENT
// Admins can access every artist in their brand; other users only the artists they manage
const canAccessArtist = async (user: any, artistId: number): Promise<boolean> =>
  user.is_admin || (await getAccessibleArtistIds(user)).includes(artistId);

export const addEarning = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const {
      release_id: release_id_param,
      product_id,
      song_id,
      type,
      amount,
      description,
      date_recorded,
      calculate_royalties = false
    } = req.body;
    let release_id = release_id_param;

    if (!amount || !date_recorded) {
      return res.status(400).json({
        error: 'Amount and date are required'
      });
    }

    // Exactly one of release_id or product_id must be provided
    if (!release_id && !product_id) {
      return res.status(400).json({ error: 'Either release_id or product_id is required' });
    }
    if (release_id && product_id) {
      return res.status(400).json({ error: 'Only one of release_id or product_id can be provided' });
    }

    let targetBrandId: number;
    let recordedByBrandId: number | null = null;
    let earningType = type;

    if (product_id) {
      // Product-based earning
      const product = await Product.findOne({ where: { id: product_id } });
      if (!product) {
        return res.status(404).json({ error: 'Product not found' });
      }

      // Verify product belongs to user's brand or a direct child brand
      if (product.brand_id === req.user.brand_id) {
        recordedByBrandId = null;
      } else {
        const childBrand = await Brand.findOne({
          where: { id: product.brand_id, parent_brand: req.user.brand_id }
        });
        if (!childBrand) {
          return res.status(404).json({ error: 'Product not found' });
        }
        recordedByBrandId = req.user.brand_id;
      }

      targetBrandId = product.brand_id;
      earningType = 'Merch'; // Auto-set type for product earnings
      // Carry the product's release link onto the earning so all financial queries can use release_id
      if (product.release_id) release_id = product.release_id;
    } else {
      // Release-based earning (original flow)
      const release = await Release.findOne({ where: { id: release_id } });
      if (!release) {
        return res.status(404).json({ error: 'Release not found' });
      }

      if (release.brand_id === req.user.brand_id) {
        recordedByBrandId = null;
      } else {
        const childBrand = await Brand.findOne({
          where: { id: release.brand_id, parent_brand: req.user.brand_id }
        });
        if (!childBrand) {
          return res.status(404).json({ error: 'Release not found' });
        }
        recordedByBrandId = req.user.brand_id;
      }

      targetBrandId = release.brand_id;
    }

    // Song-level earning: the song must be a track on the release. Merch has no song splits.
    if (song_id) {
      if (product_id || earningType === 'Merch') {
        return res.status(400).json({ error: 'song_id cannot be used with product or merch earnings' });
      }
      const releaseSong = await ReleaseSong.findOne({ where: { release_id, song_id } });
      if (!releaseSong) {
        return res.status(400).json({ error: 'Song is not part of the specified release' });
      }
    }

    // Create earning record with 0 platform fee initially (will be calculated after processing)
    const earning = await Earning.create({
      release_id: release_id || null,
      product_id: product_id || null,
      song_id: song_id || null,
      type: earningType || 'Streaming',
      amount: parseFloat(amount.toFixed(2)),
      description,
      date_recorded: new Date(date_recorded),
      platform_fee: 0,
      recorded_by_brand_id: recordedByBrandId
    });

    // Process recuperable expenses and royalties if requested
    let recuperationInfo = null;
    if (calculate_royalties) {
      // Process both recuperable expenses and royalties
      recuperationInfo = await processEarningRoyalties(earning);
    }

    // Calculate and set the platform fee (regardless of royalty calculation)
    const grossAmount = parseFloat(amount.toFixed(2));
    let netRevenue = grossAmount;

    if (calculate_royalties && recuperationInfo) {
      // If royalties are calculated, use net revenue after recuperable expenses and royalties
      netRevenue = Math.max(0, grossAmount - (recuperationInfo?.recuperatedAmount || 0) - (recuperationInfo?.totalRoyalties || 0));
    }
    // If royalties are not calculated, use the gross amount as net revenue

    const finalPlatformFeeCalc = product_id
      ? await calculatePlatformFeeForMerchEarnings(targetBrandId, grossAmount, netRevenue)
      : await calculatePlatformFeeForMusicEarnings(targetBrandId, grossAmount, netRevenue);

    // Update the earning with the final platform fee
    await earning.update({
      platform_fee: finalPlatformFeeCalc.totalPlatformFee
    });

    // If parent recorded for sublabel, pass the parent brand info for notifications
    const postedByBrand = recordedByBrandId
      ? await Brand.findByPk(req.user.brand_id, { attributes: ['id', 'brand_name'] })
      : null;

    // Pre-compute locked IDs once for this earning's brand
    const earningLockedIds = await getLockedArtistIds(targetBrandId);

    // Send earning notification emails (matching PHP logic)
    await sendEarningNotifications(
      earning,
      targetBrandId,
      recuperationInfo,
      postedByBrand ? { id: postedByBrand.id, brand_name: postedByBrand.brand_name } : null,
      earningLockedIds
    );

    res.status(201).json({
      message: 'Earning added successfully',
      earning
    });
  } catch (error) {
    console.error('Add earning error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const bulkAddEarnings = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const { earnings } = req.body; // Array of earning objects

    if (!Array.isArray(earnings) || earnings.length === 0) {
      return res.status(400).json({ error: 'Earnings array is required' });
    }

    // Respond immediately — processing happens in the background
    res.status(202).json({ message: 'Import started', count: earnings.length });

    setImmediate(() => {
      processBulkEarningsJob(earnings, req.user.brand_id).catch(err => {
        console.error('[BulkEarnings] Unhandled job error:', err);
      });
    });
  } catch (error) {
    console.error('Bulk add earnings error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

async function processBulkEarningsJob(earnings: any[], brandId: number): Promise<void> {
  const createdRows: Array<{ catalog_no: string; release_title: string; type: string; description: string; date: string; amount: number }> = [];
  const failedRows: Array<{ index: number; row: any; error: string }> = [];

  // Cache locked artist IDs per brand for the duration of this bulk request,
  // so we don't repeat the same queries for every row that shares a brand.
  const lockedIdsCache = new Map<number, Set<number>>();
  const getLockedIdsCached = async (bId: number): Promise<Set<number>> => {
    if (!lockedIdsCache.has(bId)) {
      lockedIdsCache.set(bId, await getLockedArtistIds(bId));
    }
    return lockedIdsCache.get(bId)!;
  };

  // Cache the parent brand info (used for sublabel notifications)
  let cachedParentBrand: { id: number; brand_name: string } | null | undefined = undefined;
  const getParentBrand = async () => {
    if (cachedParentBrand === undefined) {
      const b = await Brand.findByPk(brandId, { attributes: ['id', 'brand_name'] });
      cachedParentBrand = b ? { id: b.id, brand_name: b.brand_name } : null;
    }
    return cachedParentBrand;
  };

  for (let i = 0; i < earnings.length; i++) {
    try {
      const earningData = earnings[i];

      let rowRecordedByBrandId: number | null = null;
      let targetBrandId: number;
      let rowLabel = '';
      let rowTitle = '';
      let earningType = earningData.type;

      if (earningData.product_id) {
        // Product-based earning
        const product = await Product.findOne({ where: { id: earningData.product_id } });
        if (!product) {
          failedRows.push({ index: i + 1, row: earningData, error: 'Product not found' });
          continue;
        }

        if (product.brand_id === brandId) {
          rowRecordedByBrandId = null;
        } else {
          const childBrand = await Brand.findOne({
            where: { id: product.brand_id, parent_brand: brandId }
          });
          if (!childBrand) {
            failedRows.push({ index: i + 1, row: earningData, error: 'Product not found' });
            continue;
          }
          rowRecordedByBrandId = brandId;
        }

        targetBrandId = product.brand_id;
        earningType = 'Merch';
        rowLabel = product.sku || '';
        rowTitle = product.name || '';
        // Carry the product's release link onto the earning
        if (product.release_id) earningData.release_id = product.release_id;
      } else {
        // Release-based earning (original flow)
        const release = await Release.findOne({ where: { id: earningData.release_id } });
        if (!release) {
          failedRows.push({ index: i + 1, row: earningData, error: 'Release not found' });
          continue;
        }

        if (release.brand_id === brandId) {
          rowRecordedByBrandId = null;
        } else {
          const childBrand = await Brand.findOne({
            where: { id: release.brand_id, parent_brand: brandId }
          });
          if (!childBrand) {
            failedRows.push({ index: i + 1, row: earningData, error: 'Release not found' });
            continue;
          }
          rowRecordedByBrandId = brandId;
        }

        targetBrandId = release.brand_id;
        rowLabel = (release as any).catalog_no || '';
        rowTitle = (release as any).title || '';
      }

      // Song-level earning: the song must be a track on the release. Merch has no song splits.
      if (earningData.song_id) {
        if (earningData.product_id || earningType === 'Merch') {
          failedRows.push({ index: i + 1, row: earningData, error: 'song_id cannot be used with product or merch earnings' });
          continue;
        }
        const releaseSong = await ReleaseSong.findOne({
          where: { release_id: earningData.release_id, song_id: earningData.song_id }
        });
        if (!releaseSong) {
          failedRows.push({ index: i + 1, row: earningData, error: 'Song is not part of the specified release' });
          continue;
        }
      }

      // Create earning record with 0 platform fee initially (will be calculated after processing)
      const earning = await Earning.create({
        release_id: earningData.release_id || null,
        product_id: earningData.product_id || null,
        song_id: earningData.song_id || null,
        type: earningType || 'Streaming',
        amount: parseFloat(earningData.amount.toFixed(2)),
        description: earningData.description,
        date_recorded: new Date(earningData.date_recorded),
        platform_fee: 0,
        recorded_by_brand_id: rowRecordedByBrandId
      });

      // Process recuperable expenses and royalties if requested
      let recuperationInfo = null;
      if (earningData.calculate_royalties) {
        recuperationInfo = await processEarningRoyalties(earning);
      }

      // Calculate and set the platform fee (regardless of royalty calculation)
      const grossAmount = parseFloat(earningData.amount.toFixed(2));
      let netRevenue = grossAmount;

      if (earningData.calculate_royalties && recuperationInfo) {
        netRevenue = Math.max(0, grossAmount - (recuperationInfo?.recuperatedAmount || 0) - (recuperationInfo?.totalRoyalties || 0));
      }

      const finalPlatformFeeCalc = earningData.product_id
        ? await calculatePlatformFeeForMerchEarnings(targetBrandId, grossAmount, netRevenue)
        : await calculatePlatformFeeForMusicEarnings(targetBrandId, grossAmount, netRevenue);

      await earning.update({ platform_fee: finalPlatformFeeCalc.totalPlatformFee });

      // If parent recorded for sublabel, pass parent brand info for notifications
      const rowPostedByBrand = rowRecordedByBrandId ? await getParentBrand() : null;

      // Send earning notification emails (matching PHP logic)
      const rowLockedIds = await getLockedIdsCached(targetBrandId);
      await sendEarningNotifications(earning, targetBrandId, recuperationInfo, rowPostedByBrand, rowLockedIds);

      createdRows.push({
        catalog_no: rowLabel,
        release_title: rowTitle,
        type: earning.type,
        description: earning.description || '',
        date: earning.date_recorded ? new Date(earning.date_recorded).toISOString().split('T')[0] : '',
        amount: earning.amount
      });
    } catch (error) {
      failedRows.push({ index: i + 1, row: earnings[i], error: (error as any).message || String(error) });
    }
  }

  console.log(`[BulkEarnings] Job complete — created=${createdRows.length} failed=${failedRows.length}`);

  // Notify admins via bell notification
  const notifTitle = `Bulk import complete — ${createdRows.length} earnings added`;
  const notifMessage = failedRows.length > 0
    ? `${createdRows.length} imported, ${failedRows.length} skipped/errored`
    : `${createdRows.length} imported successfully`;
  const adminUserIds = await getBrandAndParentAdminUserIds(brandId);
  await createNotificationsForUsers(adminUserIds, brandId, 'bulk_import_complete', notifTitle, notifMessage, '/labels/reports/music-earnings');

  // Build CSV attachments
  const importedCsvHeader = 'catalog_no,release_title,type,description,date,amount\n';
  const importedCsvRows = createdRows.map(r =>
    [r.catalog_no, r.release_title, r.type, r.description, r.date, r.amount].map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')
  ).join('\n');
  const importedCsvBuffer = Buffer.from(importedCsvHeader + importedCsvRows, 'utf-8');

  const attachments: Array<{ filename: string; content: Buffer; contentType: string }> = [
    { filename: 'imported_earnings.csv', content: importedCsvBuffer, contentType: 'text/csv' }
  ];

  if (failedRows.length > 0) {
    const failedCsvHeader = 'row_number,error,release_id,song_id,type,description,date_recorded,amount\n';
    const failedCsvRows = failedRows.map(r =>
      [r.index, r.error, r.row.release_id, r.row.song_id, r.row.type, r.row.description, r.row.date_recorded, r.row.amount]
        .map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')
    ).join('\n');
    attachments.push({
      filename: 'failed_earnings.csv',
      content: Buffer.from(failedCsvHeader + failedCsvRows, 'utf-8'),
      contentType: 'text/csv'
    });
  }

  // Send summary email to admins
  const now = new Date().toLocaleString();
  const errorRows = failedRows.length > 0
    ? `<tr><td style="padding:6px 12px;border:1px solid #e5e7eb;">Errors</td><td style="padding:6px 12px;border:1px solid #e5e7eb;">${failedRows.length}</td></tr>`
    : '';
  const emailHtml = `
    <div style="font-family:sans-serif;max-width:600px;margin:0 auto;">
      <h2 style="color:#111827;">Bulk Earnings Import Complete</h2>
      <table style="border-collapse:collapse;width:100%;margin-top:16px;">
        <tr style="background:#f9fafb;"><th style="padding:6px 12px;border:1px solid #e5e7eb;text-align:left;">Metric</th><th style="padding:6px 12px;border:1px solid #e5e7eb;text-align:left;">Value</th></tr>
        <tr><td style="padding:6px 12px;border:1px solid #e5e7eb;">Total submitted</td><td style="padding:6px 12px;border:1px solid #e5e7eb;">${earnings.length}</td></tr>
        <tr><td style="padding:6px 12px;border:1px solid #e5e7eb;">Successfully created</td><td style="padding:6px 12px;border:1px solid #e5e7eb;">${createdRows.length}</td></tr>
        ${errorRows}
        <tr><td style="padding:6px 12px;border:1px solid #e5e7eb;">Date/Time</td><td style="padding:6px 12px;border:1px solid #e5e7eb;">${now}</td></tr>
      </table>
      ${failedRows.length > 0 ? '<p style="margin-top:12px;color:#6b7280;font-size:14px;">See attached CSV files for details on imported and failed rows.</p>' : '<p style="margin-top:12px;color:#6b7280;font-size:14px;">See attached CSV for a full list of imported earnings.</p>'}
    </div>
  `;

  const adminEmails = await getBrandAndParentAdministrators(brandId);
  if (adminEmails.length > 0) {
    await sendEmailWithAttachment(adminEmails, 'Bulk Earnings Import Complete', emailHtml, brandId, attachments);
  }
}

interface CsvRow {
  [key: string]: string;
}

interface ProcessedEarningRow {
  original_data: CsvRow;
  catalog_no: string;
  release_title: string;
  song_title?: string;
  isrc?: string;
  earning_amount: number;
  matched_release: {
    id: number;
    catalog_no: string;
    title: string;
  } | null;
  matched_product?: {
    id: number;
    sku: string;
    name: string;
  } | null;
  matched_song?: {
    id: number;
    title: string;
    isrc: string;
  } | null;
  matched_brand?: {
    id: number;
    brand_name: string;
  } | null;
  fuzzy_match_score?: number;
}

// Fuzzy match column headers to expected fields
const fuzzyMatchColumns = (headers: string[]): { [key: string]: string } => {
  const expectedFields = {
    catalog_no: ['catalog', 'catalog_no', 'catalog_number', 'cat_no', 'catno'],
    release_title: ['title', 'release_title', 'release', 'album'],
    earning_amount: ['amount', 'earning_amount', 'earnings', 'revenue', 'total'],
    label_name: ['label', 'label_name', 'brand', 'sublabel', 'label name'],
    song_title: ['song_title', 'song', 'track', 'track_title', 'song_name'],
    isrc: ['isrc', 'isrc_code']
  };

  const findBestHeader = (field: string, excluded: string[] = []): { header: string; score: number } => {
    let best = { header: '', score: 0 };
    headers.filter(header => !excluded.includes(header)).forEach(header => {
      expectedFields[field].forEach((candidate: string) => {
        const score = fuzz.ratio(header.toLowerCase().trim(), candidate.toLowerCase());
        if (score > best.score && score >= 60) { // 60% similarity threshold
          best = { header, score };
        }
      });
    });
    return best;
  };

  const columnMapping: { [key: string]: string } = {};
  const scores: { [key: string]: number } = {};

  Object.keys(expectedFields).forEach(field => {
    const { header, score } = findBestHeader(field);
    if (header) {
      columnMapping[field] = header;
      scores[field] = score;
    }
  });

  // Release and song title headers look alike ("title", "release_title", "song_title"), so one
  // header can match both fields. The closer match keeps it: otherwise a release-level file would
  // have its earnings assigned to a title track. The other field takes its next best free header.
  const { release_title: releaseHeader, song_title: songHeader } = columnMapping;
  if (songHeader && songHeader === releaseHeader) {
    const loser = scores.song_title > scores.release_title ? 'release_title' : 'song_title';
    const { header } = findBestHeader(loser, Object.values(columnMapping));
    if (header) {
      columnMapping[loser] = header;
    } else {
      delete columnMapping[loser];
    }
  }

  // A song title is the only identifier in some files (e.g. singles): match it to the release title
  if (!columnMapping.release_title && !columnMapping.catalog_no && columnMapping.song_title) {
    columnMapping.release_title = columnMapping.song_title;
  }

  return columnMapping;
};

// Find exact matching release for a given catalog number and title
const findMatchingRelease = async (
  releases: Release[], 
  catalogNo: string, 
  releaseTitle: string
): Promise<{ release: Release | null; score: number }> => {
  // Determine which fields are available for matching
  const hasCatalogNo = catalogNo && catalogNo.trim() !== '';
  const hasReleaseTitle = releaseTitle && releaseTitle.trim() !== '';

  // If neither field is provided, no match is possible
  if (!hasCatalogNo && !hasReleaseTitle) {
    return { release: null, score: 0 };
  }

  // Step 1: If catalog number is present, use that for exact matching
  if (hasCatalogNo) {
    const catalogMatches = releases.filter(release => 
      (release.catalog_no || '').toLowerCase().trim() === catalogNo.toLowerCase().trim()
    );
    
    if (catalogMatches.length === 1) {
      return { release: catalogMatches[0], score: 100 };
    } else if (catalogMatches.length > 1) {
      // Multiple catalog matches - this shouldn't happen but if it does, take the first one
      return { release: catalogMatches[0], score: 100 };
    }
    // If no catalog match found, don't fall back to title matching
    return { release: null, score: 0 };
  }

  // Step 2: If no catalog number provided, use release title for exact matching
  if (hasReleaseTitle) {
    const titleMatches = releases.filter(release => 
      (release.title || '').toLowerCase().trim() === releaseTitle.toLowerCase().trim()
    );
    
    if (titleMatches.length === 1) {
      return { release: titleMatches[0], score: 100 };
    } else if (titleMatches.length > 1) {
      // Multiple title matches - consider unmatched as requested
      console.log(`MULTIPLE TITLE MATCHES for "${releaseTitle}": Found ${titleMatches.length} releases with same title`);
      return { release: null, score: 0 };
    } else {
      console.log(`NO TITLE MATCH for "${releaseTitle}": No exact match found in ${releases.length} releases`);
    }
  }

  return { release: null, score: 0 };
};

// Load the tracks of a release for CSV song matching
const loadReleaseSongs = async (releaseId: number): Promise<any[]> => {
  const releaseSongs = await ReleaseSong.findAll({
    where: { release_id: releaseId },
    include: [{ model: Song, as: 'song', attributes: ['id', 'title', 'isrc'] }]
  });
  return releaseSongs.map((rs: any) => rs.song).filter(Boolean);
};

// Find matching song among a release's tracks by ISRC or title
const findMatchingSong = (
  songs: any[],
  songTitle: string,
  isrc: string
): { id: number; title: string; isrc: string } | null => {
  // Try ISRC match first (most reliable)
  if (isrc && isrc.trim() !== '') {
    const match = songs.find((s: any) =>
      s.isrc && s.isrc.toLowerCase().trim() === isrc.toLowerCase().trim()
    );
    if (match) {
      return { id: match.id, title: match.title || '', isrc: match.isrc || '' };
    }
  }

  // Fall back to exact title match (case-insensitive)
  if (songTitle && songTitle.trim() !== '') {
    const titleMatches = songs.filter((s: any) =>
      s.title && s.title.toLowerCase().trim() === songTitle.toLowerCase().trim()
    );
    // Only match if exactly one song matches to avoid ambiguity
    if (titleMatches.length === 1) {
      const match = titleMatches[0];
      return { id: match.id, title: match.title || '', isrc: match.isrc || '' };
    }
  }

  return null;
};

export const previewCsvForEarnings = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    if (!req.file) {
      return res.status(400).json({ error: 'CSV file is required' });
    }

    // Get all releases for the brand and all child brands
    const [ownReleases, childBrands, ownLockedIds] = await Promise.all([
      Release.findAll({ where: { brand_id: req.user.brand_id } }),
      Brand.findAll({ where: { parent_brand: req.user.brand_id } }),
      getLockedArtistIds(req.user.brand_id),
    ]);

    // Build a map from brand id to brand info for child brand releases
    const childBrandById: Map<number, any> = new Map();
    const childBrandReleaseMap: Map<string, { brand: any; releases: any[] }> = new Map();
    const childLockedIdsByBrand: Map<number, Set<number>> = new Map();

    const allChildReleases: any[] = [];
    for (const cb of childBrands) {
      const cbId = (cb as any).id;
      const [cbReleases, cbLockedIds] = await Promise.all([
        Release.findAll({ where: { brand_id: cbId } }),
        getLockedArtistIds(cbId),
      ]);
      childBrandById.set(cbId, cb);
      childBrandReleaseMap.set(
        ((cb as any).brand_name || '').toLowerCase().trim(),
        { brand: cb, releases: cbReleases }
      );
      childLockedIdsByBrand.set(cbId, cbLockedIds);
      allChildReleases.push(...cbReleases);
    }

    // Combined pool: own releases first, then child brand releases
    const allReleases = [...ownReleases, ...allChildReleases];

    // Filter out releases where all associated artists are locked.
    // Fetch ReleaseArtist associations for the full pool in one query.
    const allReleaseIds = allReleases.map((r: any) => r.id);
    const releaseArtistRows: any[] = allReleaseIds.length > 0
      ? await ReleaseArtist.findAll({
          where: { release_id: { [Op.in]: allReleaseIds } },
          attributes: ['release_id', 'artist_id'],
          raw: true,
        })
      : [];

    const artistIdsByRelease: Map<number, number[]> = new Map();
    for (const row of releaseArtistRows) {
      if (!artistIdsByRelease.has(row.release_id)) artistIdsByRelease.set(row.release_id, []);
      artistIdsByRelease.get(row.release_id)!.push(row.artist_id);
    }

    const releases = allReleases.filter((release: any) => {
      const artistIds = artistIdsByRelease.get(release.id) || [];
      if (artistIds.length === 0) return true; // no artists → keep (not a locked-artist release)
      const lockedIds = childBrandById.has(release.brand_id)
        ? (childLockedIdsByBrand.get(release.brand_id) ?? new Set())
        : ownLockedIds;
      return artistIds.some((id) => !lockedIds.has(id));
    });

    const csvData: CsvRow[] = [];
    const processedRows: ProcessedEarningRow[] = [];

    // Parse CSV file
    const csvContent = req.file.buffer.toString();
    const stream = Readable.from(csvContent);

    return new Promise((resolve, reject) => {
      stream
        .pipe(csv())
        .on('data', (data: CsvRow) => {
          csvData.push(data);
        })
        .on('end', async () => {
          try {
            if (csvData.length === 0) {
              return res.status(400).json({ error: 'CSV file is empty' });
            }

            // Get headers and perform fuzzy matching
            const headers = Object.keys(csvData[0]);
            const columnMapping = fuzzyMatchColumns(headers);

            if (!columnMapping.earning_amount) {
              return res.status(400).json({
                error: 'Could not identify earning amount column. Expected columns like: amount, earning_amount, earnings, revenue, total'
              });
            }

            let totalMatchedAmount = 0;
            let unmatchedCount = 0;
            const songsByRelease = new Map<number, any[]>();

            // Process each row
            for (const row of csvData) {
              const catalogNo = columnMapping.catalog_no ? (row[columnMapping.catalog_no] || '').trim() : '';
              const releaseTitle = columnMapping.release_title ? (row[columnMapping.release_title] || '').trim() : '';
              const labelName = columnMapping.label_name ? (row[columnMapping.label_name] || '').trim() : '';
              const songTitle = columnMapping.song_title ? (row[columnMapping.song_title] || '').trim() : '';
              const isrc = columnMapping.isrc ? (row[columnMapping.isrc] || '').trim() : '';
              const earningAmountStr = row[columnMapping.earning_amount] || '0';

              // Parse earning amount
              const earningAmount = parseFloat(earningAmountStr.replace(/[^\d.-]/g, ''));

              if (isNaN(earningAmount)) {
                continue; // Skip rows with invalid amounts
              }

              // When a label_name column exists and matches a child brand, restrict matching to that brand's releases
              let releasesForRow = releases;
              let hintedBrand: { id: number; brand_name: string } | null = null;

              if (labelName && childBrandReleaseMap.size > 0) {
                const entry = childBrandReleaseMap.get(labelName.toLowerCase());
                if (entry) {
                  releasesForRow = entry.releases;
                  hintedBrand = { id: (entry.brand as any).id, brand_name: (entry.brand as any).brand_name };
                }
              }

              const processedRow: ProcessedEarningRow = {
                original_data: row,
                catalog_no: catalogNo,
                release_title: releaseTitle,
                song_title: songTitle,
                isrc: isrc,
                earning_amount: earningAmount,
                matched_release: null,
                matched_song: null,
                matched_brand: hintedBrand
              };

              // Try to find matching release
              if (catalogNo || releaseTitle) {
                const { release, score } = await findMatchingRelease(releasesForRow, catalogNo, releaseTitle);
                if (release) {
                  processedRow.matched_release = {
                    id: release.id,
                    catalog_no: release.catalog_no || '',
                    title: release.title || ''
                  };
                  processedRow.fuzzy_match_score = score;
                  // If matched release belongs to a child brand, set matched_brand from the release's brand_id
                  if (!processedRow.matched_brand && childBrandById.has(release.brand_id)) {
                    const cb = childBrandById.get(release.brand_id);
                    processedRow.matched_brand = { id: (cb as any).id, brand_name: (cb as any).brand_name };
                  }
                  // Only add to total if there's a match
                  totalMatchedAmount += earningAmount;

                  // Try to match a song within the release
                  if (songTitle || isrc) {
                    if (!songsByRelease.has(release.id)) {
                      songsByRelease.set(release.id, await loadReleaseSongs(release.id));
                    }
                    processedRow.matched_song = findMatchingSong(songsByRelease.get(release.id)!, songTitle, isrc);
                  }
                } else {
                  unmatchedCount++;
                  // Log unmatched entries for debugging
                  console.log('UNMATCHED ROW:', {
                    catalog_no: catalogNo || '(not provided)',
                    release_title: releaseTitle || '(not provided)',
                    earning_amount: earningAmount,
                    reason: catalogNo ? 'No exact catalog match found' :
                            releaseTitle ? 'No unique title match found' : 'No identifiers provided'
                  });
                }
              } else {
                unmatchedCount++;
                console.log('UNMATCHED ROW: No catalog number or release title provided');
              }

              processedRows.push(processedRow);
            }

            const summary = {
              total_rows: processedRows.length,
              total_unmatched: unmatchedCount,
              total_earning_amount: parseFloat(totalMatchedAmount.toFixed(2)),
              column_mapping: columnMapping
            };

            res.json({
              message: 'CSV processed successfully',
              data: processedRows,
              summary
            });

          } catch (error) {
            console.error('CSV processing error:', error);
            res.status(500).json({ error: 'Error processing CSV file' });
          }
        })
        .on('error', (error) => {
          console.error('CSV parsing error:', error);
          res.status(500).json({ error: 'Error parsing CSV file' });
        });
    });

  } catch (error) {
    console.error('Preview CSV for earnings error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};


// Shared helper: load all releases (own + child brands) for the admin's brand, filtered by locked artists
const loadReleasesForAdmin = async (brandId: number) => {
  const [ownReleases, childBrands, ownLockedIds, brandProducts] = await Promise.all([
    Release.findAll({ where: { brand_id: brandId } }),
    Brand.findAll({ where: { parent_brand: brandId } }),
    getLockedArtistIds(brandId),
    Product.findAll({ where: { brand_id: brandId }, attributes: ['id', 'name', 'sku', 'status'] }),
  ]);

  const childBrandById: Map<number, any> = new Map();
  const childLockedIdsByBrand: Map<number, Set<number>> = new Map();
  const allChildReleases: any[] = [];

  for (const cb of childBrands) {
    const cbId = (cb as any).id;
    const [cbReleases, cbLockedIds] = await Promise.all([
      Release.findAll({ where: { brand_id: cbId } }),
      getLockedArtistIds(cbId),
    ]);
    childBrandById.set(cbId, cb);
    childLockedIdsByBrand.set(cbId, cbLockedIds);
    allChildReleases.push(...cbReleases);
  }

  const allReleases = [...ownReleases, ...allChildReleases];
  const allReleaseIds = allReleases.map((r: any) => r.id);
  const releaseArtistRows: any[] = allReleaseIds.length > 0
    ? await ReleaseArtist.findAll({
        where: { release_id: { [Op.in]: allReleaseIds } },
        attributes: ['release_id', 'artist_id'],
        raw: true,
      })
    : [];

  const artistIdsByRelease: Map<number, number[]> = new Map();
  for (const row of releaseArtistRows) {
    if (!artistIdsByRelease.has(row.release_id)) artistIdsByRelease.set(row.release_id, []);
    artistIdsByRelease.get(row.release_id)!.push(row.artist_id);
  }

  const releases = allReleases.filter((release: any) => {
    const artistIds = artistIdsByRelease.get(release.id) || [];
    if (artistIds.length === 0) return true;
    const lockedIds = childBrandById.has(release.brand_id)
      ? (childLockedIdsByBrand.get(release.brand_id) ?? new Set())
      : ownLockedIds;
    return artistIds.some((id) => !lockedIds.has(id));
  });

  return { releases, childBrandById, products: brandProducts as any[] };
};

// Normalize for BM25 indexing/querying:
// - flatten bracket/paren variants: [Vinyl] and (Vinyl) both become "vinyl"
// - collapse dashes (handles "Artist - Title" pattern)
// - lowercase, strip punctuation
const normalizeForBM25 = (s: string): string =>
  s.replace(/[\[({][^\]})]*[\]})]/g, m => ' ' + m.slice(1, -1) + ' ')
   .replace(/[-–—]/g, ' ')
   .toLowerCase()
   .replace(/[^a-z0-9 ]/g, ' ')
   .replace(/\s+/g, ' ')
   .trim();

const bm25PrepTasks = [normalizeForBM25, (s: string) => s.split(' ')];

interface ReleaseIndex {
  // Maps normalized title → original release objects (for exact-match fast path)
  byNormTitle: Map<string, any[]>;
  // BM25 engine (null if corpus too small — exact match covers this edge case)
  bm25Engine: any | null;
  // Parallel array: bm25 doc index → release object
  indexedReleases: any[];
}

// Build once per request from all releases.
const buildReleaseIndex = (releases: any[]): ReleaseIndex => {
  const byNormTitle = new Map<string, any[]>();
  const indexedReleases: any[] = [];

  for (const release of releases) {
    const norm = normalizeForBM25(release.title || '');
    if (!byNormTitle.has(norm)) byNormTitle.set(norm, []);
    byNormTitle.get(norm)!.push(release);
  }

  // wink-bm25-text-search requires ≥3 docs; with <3 releases the exact-match
  // path above is sufficient — a catalog that small won't have ambiguous titles.
  let bm25Engine: any = null;
  if (releases.length >= 3) {
    const engine = winkBM25();
    engine.defineConfig({ fldWeights: { title: 1 } });
    engine.definePrepTasks(bm25PrepTasks);
    for (const release of releases) {
      engine.addDoc({ title: release.title || '' }, indexedReleases.length);
      indexedReleases.push(release);
    }
    engine.consolidate();
    bm25Engine = engine;
  } else {
    indexedReleases.push(...releases);
  }

  return { byNormTitle, bm25Engine, indexedReleases };
};

// Find the best release match for a product name.
// Uses BM25 which handles token reordering and naturally prefers more-specific
// titles (e.g. "Title (Vinyl)" over "Title") via IDF weighting.
// A ≥50% token overlap check prevents low-overlap spurious matches.
const findMatchingReleaseForProduct = (
  index: ReleaseIndex,
  productName: string
): { release: any | null; score: number } => {
  const normQuery = normalizeForBM25(productName);

  // Fast path: exact normalized title match — O(1)
  const exactCandidates = index.byNormTitle.get(normQuery);
  if (exactCandidates?.length) return { release: exactCandidates[0], score: 100 };

  const queryTokens = new Set(normQuery.split(' ').filter((t: string) => t.length > 1));

  // BM25 path: token-aware ranked search
  if (index.bm25Engine) {
    const results: [string, number][] = index.bm25Engine.search(normQuery);
    if (results.length > 0) {
      const [docIndexStr, bm25Score] = results[0];
      const release = index.indexedReleases[parseInt(docIndexStr, 10)];
      // Require ≥50% token overlap to prevent spurious single-token matches
      const titleTokens = new Set(normalizeForBM25(release.title || '').split(' ').filter((t: string) => t.length > 1));
      const shared = [...queryTokens].filter(t => titleTokens.has(t)).length;
      // Require that ≥75% of the release title's tokens appear in the product name.
      // Using titleTokens.size as denominator (not min) prevents short titles from
      // matching on a single incidental word (e.g. "Kid" in "Kid Cloud" vs "Cosmic Kid - Long Sleeve").
      const titleCoverage = titleTokens.size > 0 ? shared / titleTokens.size : 0;
      if (titleCoverage >= 0.75) return { release, score: bm25Score };
    }
  }

  return { release: null, score: 0 };
};

interface ProductIndex {
  bySku: Map<string, any>;
  byNormName: Map<string, any>;
  bm25Engine: any | null;
  indexedProducts: any[];
}

const buildProductIndex = (products: any[]): ProductIndex => {
  const bySku = new Map<string, any>();
  const byNormName = new Map<string, any>();
  const indexedProducts: any[] = [];

  // A deleted (archived) product may share its SKU or name with a live one — live products win.
  products = [...products].sort((a, b) => Number(a.status === 'archived') - Number(b.status === 'archived'));

  for (const product of products) {
    const sku = product.sku?.toLowerCase().trim();
    if (sku && !bySku.has(sku)) bySku.set(sku, product);
    const norm = normalizeForBM25(product.name || '');
    if (!byNormName.has(norm)) byNormName.set(norm, product);
  }

  let bm25Engine: any = null;
  if (products.length >= 3) {
    const engine = winkBM25();
    engine.defineConfig({ fldWeights: { name: 1 } });
    engine.definePrepTasks(bm25PrepTasks);
    for (const product of products) {
      engine.addDoc({ name: product.name || '' }, indexedProducts.length);
      indexedProducts.push(product);
    }
    engine.consolidate();
    bm25Engine = engine;
  } else {
    indexedProducts.push(...products);
  }

  return { bySku, byNormName, bm25Engine, indexedProducts };
};

const findMatchingProductForName = (
  index: ProductIndex,
  name: string
): { product: any | null; score: number } => {
  const lower = name.toLowerCase().trim();

  // Exact SKU match
  if (index.bySku.has(lower)) return { product: index.bySku.get(lower), score: 100 };

  const normQuery = normalizeForBM25(name);

  // Exact normalized name match
  const exactProduct = index.byNormName.get(normQuery);
  if (exactProduct) return { product: exactProduct, score: 100 };

  const queryTokens = new Set(normQuery.split(' ').filter((t: string) => t.length > 1));

  // BM25 fuzzy match
  if (index.bm25Engine) {
    const results: [string, number][] = index.bm25Engine.search(normQuery);
    if (results.length > 0) {
      const [docIndexStr, bm25Score] = results[0];
      const product = index.indexedProducts[parseInt(docIndexStr, 10)];
      const nameTokens = new Set(normalizeForBM25(product.name || '').split(' ').filter((t: string) => t.length > 1));
      const shared = [...queryTokens].filter(t => nameTokens.has(t)).length;
      const nameCoverage = nameTokens.size > 0 ? shared / nameTokens.size : 0;
      if (nameCoverage >= 0.75) return { product, score: bm25Score };
    }
  }

  return { product: null, score: 0 };
};

// Shared helper: build CsvProcessingResult from a list of { name, amount, date } rows
const buildPreviewResult = async (
  rows: { name: string; amount: number; date: string }[],
  releases: any[],
  childBrandById: Map<number, any>,
  products: any[] = []
) => {
  const releaseIndex = buildReleaseIndex(releases);
  const productIndex = buildProductIndex(products);
  const processedRows: ProcessedEarningRow[] = [];
  let totalMatchedAmount = 0;
  let unmatchedCount = 0;

  for (const row of rows) {
    const processedRow: ProcessedEarningRow = {
      original_data: { name: row.name, amount: String(row.amount), date: row.date },
      catalog_no: '',
      release_title: row.name,
      earning_amount: row.amount,
      matched_release: null,
      matched_product: null,
      matched_brand: null,
    };

    // Try product match first (SKU exact → name exact → name fuzzy)
    const { product, score: productScore } = findMatchingProductForName(productIndex, row.name);
    if (product) {
      processedRow.matched_product = {
        id: (product as any).id,
        sku: (product as any).sku || '',
        name: (product as any).name || '',
      };
      processedRow.fuzzy_match_score = productScore;
      totalMatchedAmount += row.amount;
      processedRows.push(processedRow);
      continue;
    }

    // Fall back to release match
    const { release, score: releaseScore } = findMatchingReleaseForProduct(releaseIndex, row.name);
    if (release) {
      processedRow.matched_release = {
        id: release.id,
        catalog_no: release.catalog_no || '',
        title: release.title || '',
      };
      processedRow.fuzzy_match_score = releaseScore;
      if (childBrandById.has(release.brand_id)) {
        const cb = childBrandById.get(release.brand_id);
        processedRow.matched_brand = { id: (cb as any).id, brand_name: (cb as any).brand_name };
      }
      totalMatchedAmount += row.amount;
    } else {
      unmatchedCount++;
    }
    processedRows.push(processedRow);
  }

  return {
    message: 'Data processed successfully',
    data: processedRows,
    summary: {
      total_rows: processedRows.length,
      total_unmatched: unmatchedCount,
      total_earning_amount: parseFloat(totalMatchedAmount.toFixed(2)),
      column_mapping: { release_title: 'name', earning_amount: 'amount' },
    },
  };
};

export const previewLoyverseEarnings = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const brand = await Brand.findByPk(req.user.brand_id);
    if (!brand || !(brand as any).loyverse_enabled || !(brand as any).loyverse_api_key) {
      return res.status(400).json({ error: 'Loyverse integration is not enabled for this brand' });
    }

    const { start_date, end_date, consolidate = true } = req.body;
    if (!start_date || !end_date) {
      return res.status(400).json({ error: 'start_date and end_date are required' });
    }

    const apiKey = (brand as any).loyverse_api_key as string;
    const startIso = new Date(start_date).toISOString();
    const endIso = new Date(end_date).toISOString();

    // Fetch receipts from Loyverse (paginated)
    const lineItems: { name: string; amount: number; date: string }[] = [];
    let cursor: string | null = null;
    let hasMore = true;

    while (hasMore) {
      let url = `https://api.loyverse.com/v1.0/receipts?created_at_min=${encodeURIComponent(startIso)}&created_at_max=${encodeURIComponent(endIso)}&limit=250`;
      if (cursor) url += `&cursor=${encodeURIComponent(cursor)}`;

      const response = await fetch(url, {
        headers: { 'Authorization': `Bearer ${apiKey}` }
      });

      if (!response.ok) {
        const errText = await response.text();
        return res.status(502).json({ error: `Loyverse API error: ${response.status} ${errText}` });
      }

      const data: any = await response.json();
      const receipts: any[] = data.receipts || [];

      for (const receipt of receipts) {
        // Skip refunded and canceled receipts
        if (receipt.receipt_type !== 'SALE' || receipt.cancelled_at) continue;
        for (const item of (receipt.line_items || [])) {
          lineItems.push({
            name: item.item_name || '',
            amount: parseFloat(item.total_money) || 0,
            date: receipt.created_at ? receipt.created_at.split('T')[0] : start_date,
          });
        }
      }

      cursor = data.cursor || null;
      hasMore = !!cursor && receipts.length > 0;
    }

    // Consolidate if requested
    let rows = lineItems;
    if (consolidate) {
      const map = new Map<string, number>();
      for (const item of lineItems) {
        map.set(item.name, (map.get(item.name) || 0) + item.amount);
      }
      rows = Array.from(map.entries()).map(([name, amount]) => ({ name, amount, date: end_date }));
    }

    const { releases, childBrandById, products } = await loadReleasesForAdmin(req.user.brand_id);
    const result = await buildPreviewResult(rows, releases, childBrandById, products);
    return res.json(result);

  } catch (error) {
    console.error('Preview Loyverse earnings error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

export const previewWoocommerceEarnings = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const brand = await Brand.findByPk(req.user.brand_id);
    if (!brand || !(brand as any).woocommerce_enabled || !(brand as any).woocommerce_url || !(brand as any).woocommerce_consumer_key || !(brand as any).woocommerce_consumer_secret) {
      return res.status(400).json({ error: 'WooCommerce integration is not enabled for this brand' });
    }

    const { start_date, end_date, consolidate = true } = req.body;
    if (!start_date || !end_date) {
      return res.status(400).json({ error: 'start_date and end_date are required' });
    }

    const wcUrl = ((brand as any).woocommerce_url as string).replace(/\/$/, '');
    const consumerKey = (brand as any).woocommerce_consumer_key as string;
    const consumerSecret = (brand as any).woocommerce_consumer_secret as string;
    const startIso = new Date(start_date).toISOString();
    const endIso = new Date(end_date).toISOString();
    const authHeader = 'Basic ' + Buffer.from(`${consumerKey}:${consumerSecret}`).toString('base64');

    // Fetch completed orders from WooCommerce (paginated)
    const lineItems: { name: string; amount: number; date: string }[] = [];
    let page = 1;
    let hasMore = true;

    while (hasMore) {
      const url = `${wcUrl}/wp-json/wc/v3/orders?after=${encodeURIComponent(startIso)}&before=${encodeURIComponent(endIso)}&status=completed&per_page=100&page=${page}`;
      const response = await fetch(url, {
        headers: { 'Authorization': authHeader }
      });

      if (!response.ok) {
        const errText = await response.text();
        return res.status(502).json({ error: `WooCommerce API error: ${response.status} ${errText}` });
      }

      const orders = await response.json() as any[];
      if (!Array.isArray(orders) || orders.length === 0) {
        hasMore = false;
        break;
      }

      for (const order of orders) {
        const orderDate = order.date_completed ? order.date_completed.split('T')[0] : start_date;
        for (const item of (order.line_items || [])) {
          lineItems.push({
            name: item.name || '',
            amount: parseFloat(item.total) || 0,
            date: orderDate,
          });
        }
      }

      hasMore = orders.length === 100;
      page++;
    }

    // Consolidate if requested
    let rows = lineItems;
    if (consolidate) {
      const map = new Map<string, number>();
      for (const item of lineItems) {
        map.set(item.name, (map.get(item.name) || 0) + item.amount);
      }
      rows = Array.from(map.entries()).map(([name, amount]) => ({ name, amount, date: end_date }));
    }

    const { releases, childBrandById, products } = await loadReleasesForAdmin(req.user.brand_id);
    const result = await buildPreviewResult(rows, releases, childBrandById, products);
    return res.json(result);

  } catch (error) {
    console.error('Preview WooCommerce earnings error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

// Helper: resolve artist splits for an earning (product, song or release)
async function resolveArtistSplits(earning: any): Promise<Array<{ artist_id: number; percentage: number; type: string }>> {
  if (earning.product_id) {
    // Product-based earning: check ProductArtist first
    const productArtists = await ProductArtist.findAll({
      where: { product_id: earning.product_id },
      include: [{ model: Artist, as: 'artist' }],
    });

    if (productArtists.length > 0) {
      return productArtists.map(pa => ({
        artist_id: pa.artist_id,
        percentage: parseFloat(String(pa.merch_royalty_percentage)),
        type: pa.merch_royalty_type,
      }));
    }

    // Fallback: if product is linked to a release, use ReleaseArtist merch splits
    const product = await Product.findByPk(earning.product_id);
    if (product?.release_id) {
      const releaseArtists = await ReleaseArtist.findAll({
        where: { release_id: product.release_id },
        include: [{ model: Artist, as: 'artist' }],
      });
      return releaseArtists.map(ra => ({
        artist_id: ra.artist_id,
        percentage: parseFloat(String(ra.merch_royalty_percentage)),
        type: ra.merch_royalty_type,
      }));
    }

    return [];
  }

  // Song-level earning: use the song's own splits. A song without collaborators falls back to
  // the release's splits below, the same way a product without splits does.
  if (earning.song_id) {
    const collaborators = await SongCollaborator.findAll({ where: { song_id: earning.song_id } });
    if (collaborators.length > 0) {
      return collaborators.map(c => ({ artist_id: c.artist_id, ...splitForEarningType(c, earning.type) }));
    }
  }

  // Release-based earning: use ReleaseArtist splits by type
  if (earning.release_id) {
    const releaseArtists = await ReleaseArtist.findAll({ where: { release_id: earning.release_id } });
    return releaseArtists.map(ra => ({ artist_id: ra.artist_id, ...splitForEarningType(ra, earning.type) }));
  }

  return [];
}

// Pick the royalty percentage and type that apply to an earning type from a ReleaseArtist or SongCollaborator row
function splitForEarningType(row: any, earningType: string): { percentage: number; type: string } {
  const prefixes: { [key: string]: string } = {
    Streaming: 'streaming',
    Sync: 'sync',
    Downloads: 'download',
    Physical: 'physical',
    Merch: 'merch',
  };
  const prefix = prefixes[earningType];
  return {
    percentage: prefix ? parseFloat(String(row[`${prefix}_royalty_percentage`] ?? 0)) : 0,
    type: (prefix && row[`${prefix}_royalty_type`]) || 'Revenue',
  };
}

// Helper function to process earning royalties with recuperable expense handling
async function processEarningRoyalties(earning: any) {
  // Determine the brand_id from the earning's target (release or product)
  let brandId: number;
  if (earning.product_id) {
    const product = await Product.findByPk(earning.product_id);
    if (!product) throw new Error('Product not found');
    brandId = product.brand_id;
  } else {
    const release = await Release.findByPk(earning.release_id);
    if (!release) throw new Error('Release not found');
    brandId = release.brand_id;
  }

  // Calculate current recuperable expense balance using the release pool when available.
  // Falls back to product-scoped pool if the earning has no release_id.
  if (!earning.release_id && !earning.product_id) {
    return { recuperatedAmount: 0, remainingRecuperableBalance: 0, totalRoyalties: 0 };
  }

  const expenseWhere: any = { brand_id: brandId };
  if (earning.release_id) {
    expenseWhere.release_id = earning.release_id;
  } else {
    expenseWhere.product_id = earning.product_id;
  }

  const recuperableExpenses = await RecuperableExpense.findAll({ where: expenseWhere });

  const recuperableBalance = recuperableExpenses.reduce(
    (sum, expense) => sum + parseFloat((expense.expense_amount || 0).toString()),
    0
  );

  let remainingEarningAmount = earning.amount;
  let recuperatedAmount = 0;

  if (earning.amount < 0) {
    // Negative earning: add back to recuperable expenses
    await RecuperableExpense.create({
      release_id: earning.release_id || null,
      product_id: earning.product_id || null,
      brand_id: brandId,
      expense_description: `${earning.type} reversal`,
      expense_amount: -earning.amount,
      date_recorded: earning.date_recorded
    });
    return {
      recuperatedAmount: 0,
      remainingRecuperableBalance: recuperableBalance + (-earning.amount),
      totalRoyalties: 0
    };
  }

  // If there are recuperable expenses remaining, deduct from them first
  if (recuperableBalance > 0) {
    if (earning.amount >= recuperableBalance) {
      recuperatedAmount = recuperableBalance;
      remainingEarningAmount = earning.amount - recuperableBalance;
    } else {
      recuperatedAmount = earning.amount;
      remainingEarningAmount = 0;
    }

    if (recuperatedAmount > 0) {
      await RecuperableExpense.create({
        release_id: earning.release_id || null,
        product_id: earning.product_id || null,
        brand_id: brandId,
        expense_description: `Recuperated from ${earning.type}`,
        expense_amount: -recuperatedAmount,
        date_recorded: earning.date_recorded
      });
    }
  }

  // Only calculate royalties on the remaining amount after recuperable expense deduction
  let totalRoyalties = 0;

  if (remainingEarningAmount > 0) {
    const splits = await resolveArtistSplits(earning);

    for (const split of splits) {
      if (split.percentage > 0) {
        const royaltyAmount = parseFloat((remainingEarningAmount * split.percentage).toFixed(2));

        await Royalty.create({
          artist_id: split.artist_id,
          earning_id: earning.id,
          release_id: earning.release_id || null,
          product_id: earning.product_id || null,
          song_id: earning.song_id || null,
          percentage_of_earning: split.percentage,
          amount: royaltyAmount,
          description: `${earning.type} royalty from ${earning.description || 'earning'} (after recuperable expense deduction)`,
          date_recorded: earning.date_recorded
        });

        totalRoyalties += royaltyAmount;
      }
    }
  }

  return {
    recuperatedAmount,
    remainingRecuperableBalance: Math.max(0, recuperableBalance - recuperatedAmount),
    totalRoyalties: parseFloat(totalRoyalties.toFixed(2))
  };
}

// ROYALTY MANAGEMENT
export const addRoyalty = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const {
      artist_id,
      earning_id,
      release_id,
      amount,
      description,
      date_recorded
    } = req.body;

    if (!artist_id || !amount || !date_recorded) {
      return res.status(400).json({ 
        error: 'Artist ID, amount, and date are required' 
      });
    }

    // Verify artist belongs to user's brand
    const artist = await Artist.findOne({
      where: { 
        id: artist_id,
        brand_id: req.user.brand_id 
      }
    });

    if (!artist) {
      return res.status(404).json({ error: 'Artist not found' });
    }

    if (await isArtistLocked(artist, artist.brand_id)) {
      return res.status(403).json({ error: 'This artist is locked due to plan limits and cannot receive royalties' });
    }

    const royalty = await Royalty.create({
      artist_id,
      earning_id,
      release_id,
      amount,
      description,
      date_recorded: new Date(date_recorded)
    });

    res.status(201).json({
      message: 'Royalty added successfully',
      royalty
    });
  } catch (error) {
    console.error('Add royalty error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const getRoyalties = async (req: AuthRequest, res: Response) => {
  try {
    const { artist_id, release_id, page = '1', limit = '20', sortBy, sortDirection, start_date, end_date, ...filters } = req.query;
    const artistIdNum = artist_id ? parseInt(artist_id as string, 10) : undefined;
    const releaseIdNum = release_id ? parseInt(release_id as string, 10) : undefined;

    const where: any = {};
    
    // Build release where clause for title filtering
    const releaseWhere: any = {};
    
    if (filters.release_title && filters.release_title !== '') {
      releaseWhere.title = { [require('sequelize').Op.like]: `%${filters.release_title}%` };
    }
    if (filters.catalog_no && filters.catalog_no !== '') {
      releaseWhere.catalog_no = { [require('sequelize').Op.like]: `%${filters.catalog_no}%` };
    }

    const childBrandsForRoyalties = req.user.is_admin
      ? await Brand.findAll({ where: { parent_brand: req.user.brand_id }, attributes: ['id'] })
      : [];
    const allowedBrandIdsForRoyalties = [req.user.brand_id, ...childBrandsForRoyalties.map((b: any) => b.id)];

    const includeConditions: any[] = [
      { model: Artist, as: 'artist', where: { brand_id: { [Op.in]: allowedBrandIdsForRoyalties } } },
      { model: Release, as: 'release', where: releaseWhere, required: Object.keys(releaseWhere).length > 0 }, // required only when filtering by release title/catalog_no
      { model: Product, as: 'product', required: false },
      { model: Song, as: 'song', required: false, attributes: ['id', 'title', 'isrc'] },
    ];

    if (artist_id) {
      where.artist_id = artistIdNum;
    }

    // Non-admins only see royalties of the artists they manage
    if (!req.user.is_admin) {
      if (artist_id) {
        if (!(await canAccessArtist(req.user, artistIdNum))) {
          return res.status(403).json({ error: 'Access denied to this artist' });
        }
      } else {
        where.artist_id = { [Op.in]: await getAccessibleArtistIds(req.user) };
      }
    }

    if (release_id) {
      where.release_id = releaseIdNum;
    }

    // Add date range filtering
    if (start_date && end_date) {
      where.date_recorded = {
        [require('sequelize').Op.between]: [start_date, end_date]
      };
    } else if (filters.date_recorded && filters.date_recorded !== '') {
      // Fallback for single date search (exact match for the day)
      const searchDate = new Date(filters.date_recorded as string);
      const nextDay = new Date(searchDate);
      nextDay.setDate(nextDay.getDate() + 1);
      
      where.date_recorded = {
        [require('sequelize').Op.gte]: searchDate,
        [require('sequelize').Op.lt]: nextDay
      };
    }

    // Add search filters
    if (filters.description && filters.description !== '') {
      where.description = { [require('sequelize').Op.like]: `%${filters.description}%` };
    }
    
    if (filters.amount && filters.amount !== '') {
      where.amount = parseFloat(filters.amount as string);
    }

    // Build order clause
    let orderClause: any[] = [['date_recorded', 'DESC']]; // Default order
    
    if (sortBy && sortDirection) {
      const validSortColumns = ['date_recorded', 'description', 'amount'];
      const validDirections = ['asc', 'desc'];
      
      if (validSortColumns.includes(sortBy as string) && validDirections.includes((sortDirection as string).toLowerCase())) {
        orderClause = [[sortBy as string, (sortDirection as string).toUpperCase()]];
      }
    }

    const pageNum = parseInt(page as string);
    const pageSize = parseInt(limit as string);
    const offset = (pageNum - 1) * pageSize;

    const { count, rows: royalties } = await Royalty.findAndCountAll({
      where,
      include: includeConditions,
      order: orderClause,
      limit: pageSize,
      offset: offset,
      subQuery: false,
      distinct: true,
    });

    const totalPages = Math.ceil(count / pageSize);

    res.json({ 
      royalties,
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
    console.error('Get royalties error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Get all earnings
export const getEarnings = async (req: AuthRequest, res: Response) => {
  try {
    const { release_id, song_id, type, page = '1', limit = '20' } = req.query;
    const releaseIdNum = release_id ? parseInt(release_id as string, 10) : undefined;

    const where: any = {};
    if (release_id) {
      where.release_id = releaseIdNum;
    }
    if (song_id) {
      where.song_id = parseInt(song_id as string, 10);
    }
    if (type) {
      where.type = type;
    }

    const pageNum = parseInt(page as string);
    const pageSize = parseInt(limit as string);
    const offset = (pageNum - 1) * pageSize;

    // Brand scope: admin-only endpoint, scope to brand's releases and products
    const brandId = req.user.brand_id;
    const [brandReleaseIds, brandProductIds] = await Promise.all([
      Release.findAll({ where: { brand_id: brandId }, attributes: ['id'], raw: true }).then((rows: any[]) => rows.map((r: any) => r.id)),
      Product.findAll({ where: { brand_id: brandId }, attributes: ['id'], raw: true }).then((rows: any[]) => rows.map((p: any) => p.id)),
    ]);

    const brandScope: any[] = [];
    if (brandReleaseIds.length > 0) brandScope.push({ release_id: { [Op.in]: brandReleaseIds } });
    if (brandProductIds.length > 0) brandScope.push({ product_id: { [Op.in]: brandProductIds } });

    if (brandScope.length === 0) {
      return res.json({ earnings: [], pagination: { current_page: 1, total_pages: 0, total_count: 0, per_page: pageSize, has_next: false, has_prev: false } });
    }

    where[Op.and] = [{ [Op.or]: brandScope }];

    const { count, rows: earnings } = await Earning.findAndCountAll({
      where,
      include: [
        { model: Release, as: 'release', required: false },
        { model: Product, as: 'product', required: false },
        { model: Song, as: 'song', required: false, attributes: ['id', 'title', 'isrc'] },
      ],
      order: [['date_recorded', 'DESC']],
      limit: pageSize,
      offset: offset
    });

    const totalPages = Math.ceil(count / pageSize);

    res.json({ 
      earnings,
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
    console.error('Get earnings error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Get earning by ID
export const getEarningById = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;

    const earning = await Earning.findOne({
      where: { id: parseInt(id as string, 10) },
      include: [
        { model: Release, as: 'release', required: false },
        { model: Product, as: 'product', required: false },
        { model: Song, as: 'song', required: false, attributes: ['id', 'title', 'isrc'] },
      ]
    });

    if (!earning) {
      return res.status(404).json({ error: 'Earning not found' });
    }

    // Verify brand scope
    const brandId = req.user.brand_id;
    const belongsToBrand = (earning.release_id && earning.release?.brand_id === brandId)
      || (earning.product_id && earning.product?.brand_id === brandId);
    if (!belongsToBrand) {
      // Check if belongs to child brand
      if (earning.release_id && earning.release) {
        const childBrand = await Brand.findOne({ where: { id: earning.release.brand_id, parent_brand: brandId } });
        if (!childBrand) return res.status(404).json({ error: 'Earning not found' });
      } else if (earning.product_id && earning.product) {
        const childBrand = await Brand.findOne({ where: { id: earning.product.brand_id, parent_brand: brandId } });
        if (!childBrand) return res.status(404).json({ error: 'Earning not found' });
      } else {
        return res.status(404).json({ error: 'Earning not found' });
      }
    }

    res.json({ earning });
  } catch (error) {
    console.error('Get earning by ID error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Get earnings by artist ID
export const getEarningsByArtist = async (req: AuthRequest, res: Response) => {
  try {
    const { artist_id } = req.params;
    let artistIdNum = parseInt(artist_id as string, 10);
    
    if (isNaN(artistIdNum)) {
      return res.status(400).json({ error: 'Invalid artist ID' });
    }

    const { type, page = '1', limit = '20', sortBy, sortDirection, start_date, end_date, ...filters } = req.query;
    
    // Verify artist belongs to user's brand (or a child brand for admins)
    const childBrandsForEarnings = req.user.is_admin
      ? await Brand.findAll({ where: { parent_brand: req.user.brand_id }, attributes: ['id'] })
      : [];
    const allowedBrandIdsForEarnings = [req.user.brand_id, ...childBrandsForEarnings.map((b: any) => b.id)];

    const artist = await Artist.findOne({
      where: {
        id: artistIdNum,
        brand_id: { [Op.in]: allowedBrandIdsForEarnings }
      }
    });

    if (!artist) {
      return res.status(404).json({ error: 'Artist not found' });
    }

    if (!(await canAccessArtist(req.user, artistIdNum))) {
      return res.status(403).json({ error: 'Access denied to this artist' });
    }

    // Build where clause for earnings
    const earningsWhere: any = {};
    if (type) {
      earningsWhere.type = type;
    }

    // Add date range filtering
    if (start_date && end_date) {
      earningsWhere.date_recorded = {
        [require('sequelize').Op.between]: [start_date, end_date]
      };
    } else if (filters.date_recorded && filters.date_recorded !== '') {
      // Fallback for single date search (exact match for the day)
      const searchDate = new Date(filters.date_recorded as string);
      const nextDay = new Date(searchDate);
      nextDay.setDate(nextDay.getDate() + 1);
      
      earningsWhere.date_recorded = {
        [require('sequelize').Op.gte]: searchDate,
        [require('sequelize').Op.lt]: nextDay
      };
    }

    // Add search filters
    if (filters.description && filters.description !== '') {
      earningsWhere.description = { [require('sequelize').Op.like]: `%${filters.description}%` };
    }
    
    if (filters.amount && filters.amount !== '') {
      earningsWhere.amount = parseFloat(filters.amount as string);
    }

    // Build order clause
    let orderClause: any[] = [['date_recorded', 'DESC']]; // Default order
    
    if (sortBy && sortDirection) {
      const validSortColumns = ['date_recorded', 'description', 'amount', 'type'];
      const validDirections = ['asc', 'desc'];
      
      if (validSortColumns.includes(sortBy as string) && validDirections.includes((sortDirection as string).toLowerCase())) {
        orderClause = [[sortBy as string, (sortDirection as string).toUpperCase()]];
      }
    }

    const pageNum = parseInt(page as string);
    const pageSize = parseInt(limit as string);
    const offset = (pageNum - 1) * pageSize;

    // Find release IDs associated with this artist within allowed brands
    const artistReleaseIds = (await ReleaseArtist.findAll({
      where: { artist_id: artistIdNum },
      attributes: ['release_id'],
      include: [{ model: Release, as: 'release', where: { brand_id: { [Op.in]: allowedBrandIdsForEarnings } }, attributes: [] }],
      raw: true,
    })).map((ra: any) => ra.release_id);

    // Find product IDs associated with this artist (via ProductArtist) within allowed brands
    const artistProductIds = (await ProductArtist.findAll({
      where: { artist_id: artistIdNum },
      attributes: ['product_id'],
      include: [{ model: Product, as: 'product', where: { brand_id: { [Op.in]: allowedBrandIdsForEarnings } }, attributes: [] }],
      raw: true,
    })).map((pa: any) => pa.product_id);

    // Also include products directly linked to this artist
    const directProductIds = (await Product.findAll({
      where: { artist_id: artistIdNum, brand_id: { [Op.in]: allowedBrandIdsForEarnings } },
      attributes: ['id'],
      raw: true,
    })).map((p: any) => p.id);

    const allProductIds = [...new Set([...artistProductIds, ...directProductIds])];

    // Songs the artist collaborates on, including tracks on other artists' releases
    const artistSongIds = await getSongIdsByArtist(artistIdNum);

    // Build OR condition: earnings linked to artist's releases, products or songs
    const targetScope: any[] = [];
    if (artistReleaseIds.length > 0) targetScope.push({ release_id: { [Op.in]: artistReleaseIds } });
    if (allProductIds.length > 0) targetScope.push({ product_id: { [Op.in]: allProductIds } });
    if (artistSongIds.length > 0) targetScope.push({ song_id: { [Op.in]: artistSongIds } });

    if (targetScope.length === 0) {
      return res.json({ earnings: [], artist: { id: artist.id, name: artist.name }, pagination: { current_page: pageNum, total_pages: 0, total_count: 0, per_page: pageSize, has_next: false, has_prev: false } });
    }

    earningsWhere[Op.or] = targetScope;

    // Apply release title/catalog_no filters if provided
    let releaseWhere: any = undefined;
    if ((filters.release_title && filters.release_title !== '') || (filters.catalog_no && filters.catalog_no !== '')) {
      releaseWhere = {};
      if (filters.release_title && filters.release_title !== '') {
        releaseWhere.title = { [Op.iLike]: `%${filters.release_title}%` };
      }
      if (filters.catalog_no && filters.catalog_no !== '') {
        releaseWhere.catalog_no = { [Op.iLike]: `%${filters.catalog_no}%` };
      }
    }

    const { count, rows: earnings } = await Earning.findAndCountAll({
      where: earningsWhere,
      include: [
        { model: Release, as: 'release', required: !!releaseWhere, where: releaseWhere },
        { model: Product, as: 'product', required: false },
        { model: Song, as: 'song', required: false, attributes: ['id', 'title', 'isrc'] },
      ],
      order: orderClause,
      limit: pageSize,
      offset: offset
    });

    const totalPages = Math.ceil(count / pageSize);

    res.json({ 
      earnings,
      artist: {
        id: artist.id,
        name: artist.name
      },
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
    console.error('Get earnings by artist error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// PAYMENT MANAGEMENT
export const addPayment = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const {
      artist_id,
      amount,
      description,
      date_paid,
      paid_thru_type,
      paid_thru_account_name,
      paid_thru_account_number,
      payment_method_id,
      reference_number,
      payment_processing_fee
    } = req.body;
    
    const artistIdNum = parseInt(artist_id, 10);

    if (!artist_id || amount === undefined || amount === null || amount <= 0 || !date_paid) {
      return res.status(400).json({ 
        error: 'Artist ID, amount (greater than 0), and date are required' 
      });
    }

    // Try to find artist in own brand first
    let artist = await Artist.findOne({
      where: {
        id: artist_id,
        brand_id: req.user.brand_id
      },
      include: [{ model: Brand, as: 'brand' }]
    });

    let isChildBrandPayment = false;

    if (!artist) {
      // Check if artist belongs to a child brand of the user's brand
      const childBrand = await Brand.findOne({
        where: { parent_brand: req.user.brand_id }
      });

      if (childBrand) {
        artist = await Artist.findOne({
          where: { id: artist_id },
          include: [{
            model: Brand,
            as: 'brand',
            where: { parent_brand: req.user.brand_id }
          }]
        });
      }

      if (!artist) {
        return res.status(404).json({ error: 'Artist not found' });
      }

      isChildBrandPayment = true;
    }

    // For cross-brand payments, enforce the parent-payable balance ceiling
    if (isChildBrandPayment) {
      const [royaltyResult]: any[] = await sequelize.query(
        `SELECT COALESCE(SUM(r.amount), 0) AS total
         FROM royalty r
         JOIN earning e ON r.earning_id = e.id
         WHERE r.artist_id = :artistId
           AND e.recorded_by_brand_id = :parentBrandId`,
        { replacements: { artistId: artistIdNum, parentBrandId: req.user.brand_id }, type: 'SELECT' }
      );
      const parentPayableRoyalties = parseFloat(royaltyResult.total || 0);

      const [paymentResult]: any[] = await sequelize.query(
        `SELECT COALESCE(SUM(amount), 0) AS total
         FROM payment
         WHERE artist_id = :artistId
           AND paid_by_brand_id = :parentBrandId
           AND status = 'succeeded'`,
        { replacements: { artistId: artistIdNum, parentBrandId: req.user.brand_id }, type: 'SELECT' }
      );
      const parentPaymentsMade = parseFloat(paymentResult.total || 0);
      const parentPayableBalance = parentPayableRoyalties - parentPaymentsMade;

      if (amount > parentPayableBalance) {
        return res.status(400).json({
          error: `Amount exceeds parent-payable balance. Available: ${parentPayableBalance.toFixed(2)}`
        });
      }
    }

    let finalAmount = amount;
    let finalProcessingFee = payment_processing_fee || 0;
    let finalReferenceNumber = reference_number;
    let finalTransferId: string | undefined = undefined;

    // Handle Paymongo payment processing for non-manual payments
    if (payment_method_id && payment_method_id !== '-1' && req.body.manualPayment !== '1') {
      try {
        const paymentService = new PaymentService();
        const brand = artist.brand;

        if (!brand || !brand.paymongo_wallet_id) {
          return res.status(400).json({ error: 'Brand wallet not configured for payments' });
        }

        // Calculate processing fee
        const processingFee = brand.payment_processing_fee_for_payouts || 0;
        const transferAmount = amount - processingFee;

        // Send money through Paymongo
        const callbackUrl = `${process.env.PAYMONGO_CALLBACK_BASE_URL || process.env.SERVER_URL || `http://localhost:${process.env.PORT || 3000}`}/api/public/webhook/transfer`;
        console.log(`[manual-payment] callbackUrl: ${callbackUrl}`);
        const transferResult = await paymentService.sendMoneyTransfer(
          brand.id,
          payment_method_id,
          transferAmount,
          description,
          false,
          callbackUrl
        );

        if (!transferResult) {
          return res.status(400).json({ error: 'Payment processing failed' });
        }

        finalProcessingFee = processingFee;
        finalReferenceNumber = transferResult.referenceNumber;
        finalTransferId = transferResult.transferId;
      } catch (error) {
        console.error('Paymongo payment error:', error);
        return res.status(500).json({ error: 'Payment processing failed' });
      }
    }

    // Create payment object - prioritize payment_method_id over legacy paid_thru_* fields
    const paymentData: any = {
      artist_id: artistIdNum,
      amount: finalAmount,
      description,
      date_paid: new Date(date_paid),
      reference_number: finalReferenceNumber,
      payment_processing_fee: finalProcessingFee,
      status: finalTransferId ? 'pending' : 'succeeded',
      paymongo_transfer_id: finalTransferId,
      paid_by_brand_id: req.user.brand_id
    };

    // Set payment_method_id if provided, otherwise fall back to legacy fields
    if (payment_method_id && payment_method_id !== '-1') {
      paymentData.payment_method_id = payment_method_id;
      // Do not set paid_thru_* fields for new payments with payment_method_id
    } else {
      // Only set legacy fields if no payment_method_id is provided (for backward compatibility)
      paymentData.paid_thru_type = paid_thru_type;
      paymentData.paid_thru_account_name = paid_thru_account_name;
      paymentData.paid_thru_account_number = paid_thru_account_number;
    }

    const payment = await Payment.create(paymentData);

    // Send email notification for manual payments (Paymongo webhooks handle non-manual ones)
    if (!finalTransferId) {
      try {
        const reloadedPayment = await Payment.findByPk(payment.id, {
          include: [
            { model: Artist, as: 'artist', include: [{ model: Brand, as: 'brand' }] },
            { model: PaymentMethod, as: 'paymentMethod', required: false }
          ]
        });
        if (reloadedPayment) {
          const paymentService = new PaymentService();
          await paymentService.notifyArtistPaymentStatus(reloadedPayment, 'succeeded');
        }
      } catch (notifyError) {
        console.error('Failed to send manual payment notification:', notifyError);
      }
    }

    // Create in-app notifications for artist team members
    try {
      const notifyUserIds = await getArtistTeamUserIds(artistIdNum);
      await createNotificationsForUsers(
        notifyUserIds,
        req.user.brand_id,
        'payment_made',
        `Payment made to ${artist.name}`,
        `Amount: ${finalAmount}`,
        '/financial/payments'
      );
    } catch (notifyError) {
      console.error('Failed to create payment notification:', notifyError);
    }

    res.status(201).json({
      message: 'Payment added successfully',
      payment
    });
  } catch (error) {
    console.error('Add payment error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const getPayments = async (req: AuthRequest, res: Response) => {
  try {
    const { artist_id } = req.query;
    const artistIdNum = artist_id ? parseInt(artist_id as string, 10) : undefined;

    const { Op } = require('sequelize');

    const where: any = {};
    if (artist_id) {
      where.artist_id = artistIdNum;
    }

    // Non-admins only see payments of the artists they manage
    if (!req.user.is_admin) {
      if (artist_id) {
        if (!(await canAccessArtist(req.user, artistIdNum))) {
          return res.status(403).json({ error: 'Access denied to this artist' });
        }
      } else {
        where.artist_id = { [Op.in]: await getAccessibleArtistIds(req.user) };
      }
    }

    // Include payments to own artists OR payments made by this brand to child-brand artists
    const payments = await Payment.findAll({
      where: {
        ...where,
        [Op.or]: [
          { '$artist.brand_id$': req.user.brand_id },
          { paid_by_brand_id: req.user.brand_id }
        ]
      },
      include: [
        {
          model: Artist,
          as: 'artist'
        }
      ],
      order: [['date_paid', 'DESC']]
    });

    res.json({ payments });
  } catch (error) {
    console.error('Get payments error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Update payment status (admin only)
export const updatePaymentStatus = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const { id } = req.params;
    const { status, sendNotification } = req.body;

    const validStatuses = ['succeeded', 'failed'];
    if (!status || !validStatuses.includes(status as string)) {
      return res.status(400).json({ error: 'Status must be succeeded or failed' });
    }

    const payment = await Payment.findOne({
      where: { id },
      include: [{ model: Artist, as: 'artist', where: { brand_id: req.user.brand_id } }]
    });

    if (!payment) {
      return res.status(404).json({ error: 'Payment not found' });
    }

    await payment.update({ status });

    if (status === 'succeeded' && sendNotification) {
      try {
        const reloadedPayment = await Payment.findByPk(payment.id, {
          include: [
            { model: Artist, as: 'artist', include: [{ model: Brand, as: 'brand' }] },
            { model: PaymentMethod, as: 'paymentMethod', required: false }
          ]
        });
        if (reloadedPayment) {
          const paymentService = new PaymentService();
          await paymentService.notifyArtistPaymentStatus(reloadedPayment, 'succeeded');
        }
      } catch (notifyError) {
        console.error('Failed to send payment notification:', notifyError);
      }
    }

    res.json({ payment });
  } catch (error) {
    console.error('Update payment status error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Get payment by ID
export const getPaymentById = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;

    const payment = await Payment.findOne({
      where: { id },
      include: [
        { 
          model: Artist, 
          as: 'artist',
          where: { brand_id: req.user.brand_id }
        }
      ]
    });

    if (!payment) {
      return res.status(404).json({ error: 'Payment not found' });
    }

    if (!(await canAccessArtist(req.user, payment.artist_id))) {
      return res.status(403).json({ error: 'Access denied to this artist' });
    }

    res.json({ payment });
  } catch (error) {
    console.error('Get payment by ID error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Get payments by artist ID  
export const getPaymentsByArtist = async (req: AuthRequest, res: Response) => {
  try {
    const { artist_id } = req.params;
    const { page = '1', limit = '10', sortBy, sortDirection, ...filters } = req.query;

    // Verify artist belongs to user's brand (or to a child brand of the user's brand)
    let artist = await Artist.findOne({
      where: {
        id: artist_id,
        brand_id: req.user.brand_id
      }
    });

    if (!artist) {
      artist = await Artist.findOne({
        where: { id: artist_id },
        include: [{ model: Brand, as: 'brand', where: { parent_brand: req.user.brand_id }, required: true }]
      });
    }

    if (!artist) {
      return res.status(404).json({ error: 'Artist not found' });
    }

    if (!(await canAccessArtist(req.user, artist.id))) {
      return res.status(403).json({ error: 'Access denied to this artist' });
    }

    const pageNum = parseInt(page as string);
    const pageSize = parseInt(limit as string);
    const offset = (pageNum - 1) * pageSize;

    // Build where conditions based on filters
    const where: any = { artist_id: artist_id };
    
    // Add search filters
    if (filters.description && filters.description !== '') {
      where.description = { [require('sequelize').Op.like]: `%${filters.description}%` };
    }
    
    if (filters.paid_thru_type && filters.paid_thru_type !== '') {
      where.paid_thru_type = { [require('sequelize').Op.like]: `%${filters.paid_thru_type}%` };
    }
    
    if (filters.amount && filters.amount !== '') {
      where.amount = parseFloat(filters.amount as string);
    }
    
    if (filters.payment_processing_fee && filters.payment_processing_fee !== '') {
      where.payment_processing_fee = parseFloat(filters.payment_processing_fee as string);
    }
    
    if (filters.date_paid && filters.date_paid !== '') {
      // Search by date (exact match for the day)
      const searchDate = new Date(filters.date_paid as string);
      const nextDay = new Date(searchDate);
      nextDay.setDate(nextDay.getDate() + 1);

      where.date_paid = {
        [require('sequelize').Op.gte]: searchDate,
        [require('sequelize').Op.lt]: nextDay
      };
    }

    const validStatuses = ['pending', 'succeeded', 'failed'];
    if (filters.status && filters.status !== '' && validStatuses.includes(filters.status as string)) {
      where.status = filters.status;
    }

    // Build order clause
    let orderClause: any[] = [['date_paid', 'DESC']]; // Default order
    
    if (sortBy && sortDirection) {
      const validSortColumns = ['date_paid', 'description', 'paid_thru_type', 'amount', 'payment_processing_fee', 'status'];
      const validDirections = ['asc', 'desc'];
      
      if (validSortColumns.includes(sortBy as string) && validDirections.includes((sortDirection as string).toLowerCase())) {
        orderClause = [[sortBy as string, (sortDirection as string).toUpperCase()]];
      }
    }

    // Get payments for this artist with pagination and filters
    const { count, rows: payments } = await Payment.findAndCountAll({
      where,
      include: [
        {
          model: Artist,
          as: 'artist'
        },
        {
          model: PaymentMethod,
          as: 'paymentMethod',
          required: false // Left join - include payments without payment methods
        }
      ],
      order: orderClause,
      limit: pageSize,
      offset: offset
    });

    const totalPages = Math.ceil(count / pageSize);

    res.json({ 
      payments,
      pagination: {
        current_page: pageNum,
        total_pages: totalPages,
        total_count: count,
        per_page: pageSize,
        has_next: pageNum < totalPages,
        has_prev: pageNum > 1
      },
      artist: {
        id: artist.id,
        name: artist.name
      }
    });
  } catch (error) {
    console.error('Get payments by artist error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Note: Payment methods management moved to artistController.ts

// EXPENSES MANAGEMENT - moved to release information section

export const getFinancialSummary = async (req: AuthRequest, res: Response) => {
  try {
    const { artist_id } = req.query;
    const artistIdNum = artist_id ? parseInt(artist_id as string, 10) : undefined;

    let summary: any = {};

    if (artist_id) {
      // Artist-specific summary
      const childBrandsForSummary = req.user.is_admin
        ? await Brand.findAll({ where: { parent_brand: req.user.brand_id }, attributes: ['id'] })
        : [];
      const allowedBrandIdsForSummary = [req.user.brand_id, ...childBrandsForSummary.map((b: any) => b.id)];

      const artist = await Artist.findOne({
        where: {
          id: artistIdNum,
          brand_id: { [Op.in]: allowedBrandIdsForSummary }
        }
      });

      if (!artist) {
        return res.status(404).json({ error: 'Artist not found' });
      }

      if (!(await canAccessArtist(req.user, artistIdNum))) {
        return res.status(403).json({ error: 'Access denied to this artist' });
      }

      // Fetch totals and release/product IDs in parallel
      const [totalRoyalties, totalPayments, artistReleases, artistProducts, songIds] = await Promise.all([
        Royalty.sum('amount', { where: { artist_id: artistIdNum } }).then(v => v || 0),
        Payment.sum('amount', { where: { artist_id: artistIdNum, status: 'succeeded' } }).then(v => v || 0),
        ReleaseArtist.findAll({ where: { artist_id: artistIdNum }, attributes: ['release_id'] }),
        ProductArtist.findAll({ where: { artist_id: artistIdNum }, attributes: ['product_id'] }),
        getSongIdsByArtist(artistIdNum),
      ]);

      // Calculate total earnings from all releases + products + songs the artist is on
      const releaseIds = artistReleases.map(ra => ra.release_id);
      const productIds = artistProducts.map(pa => pa.product_id);

      const earningOrConditions: any[] = [];
      if (releaseIds.length > 0) earningOrConditions.push({ release_id: { [Op.in]: releaseIds } });
      if (productIds.length > 0) earningOrConditions.push({ product_id: { [Op.in]: productIds } });
      if (songIds.length > 0) earningOrConditions.push({ song_id: { [Op.in]: songIds } });

      const totalEarnings = earningOrConditions.length > 0 ? await Earning.sum('amount', {
        where: { [Op.or]: earningOrConditions }
      }) || 0 : 0;

      summary = {
        artist_id,
        artist_name: artist.name,
        total_earnings: totalEarnings,
        total_royalties: totalRoyalties,
        total_payments: totalPayments,
        current_balance: totalRoyalties - totalPayments,
        payout_point: artist.payout_point
      };

      // For admins: add breakdown of own-label vs other-label figures.
      // "own" = current admin's brand contribution; "parent" = the other label's contribution.
      // isViewingSubLabelArtist: true when the admin is viewing an artist from a child brand.
      if (req.user.is_admin) {
        const isViewingSubLabelArtist = artist.brand_id !== req.user.brand_id;

        // Royalties split: always query the sub-label's unbranded royalties (same definition in both
        // views), then derive the parent's portion as total - sublabel_unbranded. This keeps the two
        // perspectives symmetric: the sublabel sees its own unbranded royalties as "own", and the
        // parent sees those same unbranded royalties as the "other" label's portion.
        const unbrandedRoyaltyQuery = `SELECT COALESCE(SUM(r.amount), 0) AS total
          FROM royalty r
          LEFT JOIN earning e ON r.earning_id = e.id
          WHERE r.artist_id = :artistId
            AND (r.earning_id IS NULL OR e.recorded_by_brand_id IS NULL)`;

        // Build earning query params based on perspective
        let ownEarningQuery: string | null = null;
        let ownEarningReplacements: any = null;
        if (earningOrConditions.length > 0) {
          // Always query unbranded earnings (sub-label's own) and derive parent's as total - unbranded
          const clauses: string[] = [];
          const replacements: any = {};
          if (releaseIds.length > 0) {
            clauses.push('release_id IN (:releaseIds)');
            replacements.releaseIds = releaseIds;
          }
          if (productIds.length > 0) {
            clauses.push('product_id IN (:productIds)');
            replacements.productIds = productIds;
          }
          if (songIds.length > 0) {
            clauses.push('song_id IN (:songIds)');
            replacements.songIds = songIds;
          }
          ownEarningQuery = `SELECT COALESCE(SUM(amount), 0) AS total FROM earning
            WHERE (${clauses.join(' OR ')}) AND (recorded_by_brand_id IS NULL)`;
          ownEarningReplacements = replacements;
        }

        // Build brand name lookup promise
        const otherLabelNamePromise: Promise<string | undefined> = isViewingSubLabelArtist
          ? Brand.findByPk(artist.brand_id, { attributes: ['brand_name'] }).then(b => b?.brand_name)
          : Brand.findByPk(req.user.brand_id, { attributes: ['parent_brand'] }).then(async adminBrand => {
              if (adminBrand?.parent_brand) {
                const parentBrand = await Brand.findByPk(adminBrand.parent_brand, { attributes: ['brand_name'] });
                return parentBrand?.brand_name;
              }
              return undefined;
            });

        // Run unbranded royalties, own payments, own earnings, and brand name lookup in parallel
        const [unbrandedRoyaltyRow, ownPaymentsRaw, ownEarningRow, otherLabelName]: any[] = await Promise.all([
          sequelize.query(unbrandedRoyaltyQuery, { replacements: { artistId: artistIdNum }, type: 'SELECT' })
            .then(rows => rows[0]),
          Payment.sum('amount', {
            where: { artist_id: artistIdNum, paid_by_brand_id: req.user.brand_id, status: 'succeeded' }
          }),
          ownEarningQuery
            ? sequelize.query(ownEarningQuery, { replacements: ownEarningReplacements, type: 'SELECT' })
                .then(rows => rows[0])
            : Promise.resolve(null),
          otherLabelNamePromise,
        ]);

        // Unbranded royalties = sub-label's portion. Derive each perspective's "own" from this.
        const sublabelRoyalties = parseFloat(parseFloat(unbrandedRoyaltyRow.total || 0).toFixed(2));
        const ownRoyalties = isViewingSubLabelArtist
          ? parseFloat((totalRoyalties - sublabelRoyalties).toFixed(2)) // parent's own = total - sublabel
          : sublabelRoyalties;                                           // sublabel's own = unbranded
        const parentRoyalties = isViewingSubLabelArtist
          ? sublabelRoyalties                                            // parent view: "other" = sublabel's unbranded
          : parseFloat((totalRoyalties - sublabelRoyalties).toFixed(2)); // sublabel view: "other" = parent's branded

        const ownPayments = parseFloat((ownPaymentsRaw || 0).toFixed(2));
        const parentPayments = parseFloat((totalPayments - ownPayments).toFixed(2));

        const sublabelEarnings = ownEarningRow ? parseFloat(parseFloat(ownEarningRow.total || 0).toFixed(2)) : 0;
        const ownEarnings = isViewingSubLabelArtist
          ? parseFloat((totalEarnings - sublabelEarnings).toFixed(2))
          : sublabelEarnings;
        const parentEarnings = isViewingSubLabelArtist
          ? sublabelEarnings
          : parseFloat((totalEarnings - sublabelEarnings).toFixed(2));

        summary.breakdown = {
          own_royalties: ownRoyalties,
          parent_royalties: parentRoyalties,
          own_payments: ownPayments,
          parent_payments: parentPayments,
          own_earnings: ownEarnings,
          parent_earnings: parentEarnings,
          sublabel_balance: parseFloat((ownRoyalties - ownPayments).toFixed(2)),
          other_label_name: otherLabelName,
          is_parent_view: isViewingSubLabelArtist,
        };
      }
    } else {
      if (!req.user.is_admin) {
        return res.status(403).json({ error: 'Admin access required' });
      }

      // Brand-wide summary — run all three aggregate queries in parallel
      // Use raw SQL to include both release-based and product-based earnings
      const brandId = req.user.brand_id;
      const [earningsResult, royaltiesResult, paymentsResult] = await Promise.all([
        sequelize.query(
          `SELECT COALESCE(SUM(e.amount), 0) AS total FROM earning e
           LEFT JOIN release r ON e.release_id = r.id
           LEFT JOIN product p ON e.product_id = p.id AND e.release_id IS NULL
           WHERE (r.brand_id = :brandId OR p.brand_id = :brandId)`,
          { replacements: { brandId }, type: 'SELECT' }
        ).then(rows => rows),
        Royalty.findAll({
          include: [{ model: Artist, as: 'artist', where: { brand_id: req.user.brand_id } }],
          attributes: [[require('sequelize').fn('sum', require('sequelize').col('amount')), 'total']],
          raw: true
        }),
        Payment.findAll({
          where: { status: 'succeeded' },
          include: [{ model: Artist, as: 'artist', where: { brand_id: req.user.brand_id } }],
          attributes: [[require('sequelize').fn('sum', require('sequelize').col('amount')), 'total']],
          raw: true
        }),
      ]);

      const totalEarnings = (earningsResult[0] as any)?.total || 0;
      const totalRoyalties = (royaltiesResult[0] as any)?.total || 0;
      const totalPayments = (paymentsResult[0] as any)?.total || 0;

      summary = {
        brand_id: req.user.brand_id,
        total_earnings: totalEarnings,
        total_royalties: totalRoyalties,
        total_payments: totalPayments,
        label_profit: totalEarnings - totalRoyalties
      };
    }

    res.json({ summary });
  } catch (error) {
    console.error('Get financial summary error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// WALLET BALANCE
export const getWalletBalance = async (req: AuthRequest, res: Response) => {
  try {
    // Get brand information
    const brand = await Brand.findOne({
      where: { id: req.user.brand_id }
    });

    if (!brand || !brand.paymongo_wallet_id) {
      return res.status(400).json({ error: 'Brand wallet not configured' });
    }

    const paymentService = new PaymentService();
    const balance = await paymentService.getWalletBalance(brand.paymongo_wallet_id);

    if (balance === -1) {
      return res.status(500).json({ error: 'Failed to fetch wallet balance' });
    }

    res.json({ balance });
  } catch (error) {
    console.error('Get wallet balance error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Note: Payout settings management moved to artistController.ts

// Note: Release information management moved to artistController.ts

// ADMIN SUMMARY ENDPOINTS (based on PHP admin-summary-view.php)
export const getAdminEarningsSummary = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const { start_date, end_date } = req.query;
    
    if (!start_date || !end_date) {
      return res.status(400).json({ error: 'start_date and end_date are required' });
    }

    // Get all releases and products for the brand
    const releases = await Release.findAll({ where: { brand_id: req.user.brand_id }, attributes: ['id'] });
    const products = await Product.findAll({ where: { brand_id: req.user.brand_id }, attributes: ['id', 'release_id'] });

    const releaseIds = releases.map(r => r.id);
    const productIds = products.map((p: any) => p.id);
    // Map productId -> whether it has a linked release
    const productHasRelease = new Map<number, boolean>(
      products.map((p: any) => [p.id as number, p.release_id != null])
    );

    const brandScope: any[] = [];
    if (releaseIds.length > 0) brandScope.push({ release_id: { [Op.in]: releaseIds } });
    if (productIds.length > 0) brandScope.push({ product_id: { [Op.in]: productIds } });

    if (brandScope.length === 0) {
      return res.json({
        physical_earnings: 0,
        download_earnings: 0,
        streaming_earnings: 0,
        sync_earnings: 0,
        merch_earnings: 0,
        merch_release_earnings: 0,
        merch_non_release_earnings: 0,
      });
    }

    // Get earnings by type for the date range
    const earningsByType = await Earning.findAll({
      where: {
        [Op.or]: brandScope,
        date_recorded: {
          [require('sequelize').Op.between]: [start_date, end_date]
        }
      },
      attributes: [
        'type',
        [require('sequelize').fn('sum', require('sequelize').col('amount')), 'total']
      ],
      group: ['type'],
      raw: true
    });

    // Initialize summary with zeros
    const summary: any = {
      physical_earnings: 0,
      download_earnings: 0,
      streaming_earnings: 0,
      sync_earnings: 0,
      merch_earnings: 0,
      merch_release_earnings: 0,
      merch_non_release_earnings: 0,
    };

    // Populate summary with actual earnings
    earningsByType.forEach((earning: any) => {
      const total = parseFloat(earning.total) || 0;
      switch (earning.type) {
        case 'Physical':
          summary.physical_earnings = total;
          break;
        case 'Downloads':
          summary.download_earnings = total;
          break;
        case 'Streaming':
          summary.streaming_earnings = total;
          break;
        case 'Sync':
          summary.sync_earnings = total;
          break;
        case 'Merch':
          summary.merch_earnings = total;
          break;
      }
    });

    // Calculate merch breakdown using the same brandScope so the totals always reconcile.
    // Fetch individual merch earnings (not aggregated) and split in JS using the product map.
    if (summary.merch_earnings > 0) {
      const merchEarnings = await Earning.findAll({
        where: {
          [Op.or]: brandScope,
          type: 'Merch',
          date_recorded: { [require('sequelize').Op.between]: [start_date, end_date] },
        },
        attributes: ['amount', 'product_id', 'release_id'],
        raw: true,
      });

      for (const e of merchEarnings as any[]) {
        const amount = parseFloat(e.amount || 0);
        if (e.product_id != null) {
          // Earning linked to a product — split by whether that product has a release
          if (productHasRelease.get(e.product_id)) {
            summary.merch_release_earnings += amount;
          } else {
            summary.merch_non_release_earnings += amount;
          }
        } else {
          // Earning linked directly to a release (no product) — treat as release merch
          summary.merch_release_earnings += amount;
        }
      }
    }

    res.json(summary);
  } catch (error) {
    console.error('Get admin earnings summary error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const getAdminPaymentsRoyaltiesSummary = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const { start_date, end_date } = req.query;
    
    if (!start_date || !end_date) {
      return res.status(400).json({ error: 'start_date and end_date are required' });
    }

    // Get all artists for the brand
    const artists = await Artist.findAll({
      where: { brand_id: req.user.brand_id }
    });

    const artistSummaries = [];
    let overallTotalPayments = 0;
    let overallTotalRoyalties = 0;

    for (const artist of artists) {
      // Get total payments for this artist in the date range
      const totalPayments = await Payment.sum('amount', {
        where: {
          artist_id: artist.id,
          status: 'succeeded',
          date_paid: {
            [require('sequelize').Op.between]: [start_date, end_date]
          }
        }
      }) || 0;

      // Get total royalties for this artist in the date range
      const totalRoyalties = await Royalty.sum('amount', {
        where: {
          artist_id: artist.id,
          date_recorded: {
            [require('sequelize').Op.between]: [start_date, end_date]
          }
        }
      }) || 0;

      // Only include artists with payments or royalties
      if (totalPayments > 0 || totalRoyalties > 0) {
        artistSummaries.push({
          artist_id: artist.id,
          artist_name: artist.name,
          total_payments: totalPayments,
          total_royalties: totalRoyalties
        });

        overallTotalPayments += totalPayments;
        overallTotalRoyalties += totalRoyalties;
      }
    }

    // Get recuperable expenses
    const totalNewRecuperableExpense = await RecuperableExpense.sum('expense_amount', {
      where: {
        brand_id: req.user.brand_id,
        expense_amount: {
          [require('sequelize').Op.gt]: 0
        },
        date_recorded: {
          [require('sequelize').Op.between]: [start_date, end_date]
        }
      }
    }) || 0;

    const totalRecuperatedExpense = await RecuperableExpense.sum('expense_amount', {
      where: {
        brand_id: req.user.brand_id,
        expense_amount: {
          [require('sequelize').Op.lt]: 0  
        },
        date_recorded: {
          [require('sequelize').Op.between]: [start_date, end_date]
        }
      }
    }) || 0;

    res.json({
      artist_summaries: artistSummaries,
      overall_total_payments: overallTotalPayments,
      overall_total_royalties: overallTotalRoyalties,
      total_new_recuperable_expense: totalNewRecuperableExpense,
      total_recuperated_expense: Math.abs(totalRecuperatedExpense)
    });
  } catch (error) {
    console.error('Get admin payments royalties summary error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const getAdminEarningsList = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const { start_date, end_date, page = '1', limit = '10', sortBy, sortDirection, release_title, description, type } = req.query;

    if (!start_date || !end_date) {
      return res.status(400).json({ error: 'start_date and end_date are required' });
    }

    const pageNum = parseInt(page as string);
    const pageSize = parseInt(limit as string);
    const offset = (pageNum - 1) * pageSize;

    // Get releases and products for the brand, filtered by name/title if provided
    const releaseWhere: any = { brand_id: req.user.brand_id };
    const productWhere: any = { brand_id: req.user.brand_id };
    if (release_title && release_title !== '') {
      releaseWhere.title = { [require('sequelize').Op.iLike]: `%${release_title}%` };
      productWhere.name = { [require('sequelize').Op.iLike]: `%${release_title}%` };
    }
    const [releases, products] = await Promise.all([
      Release.findAll({ where: releaseWhere, attributes: ['id'] }),
      Product.findAll({ where: productWhere, attributes: ['id'] }),
    ]);
    const releaseIds = releases.map((r: any) => r.id);
    const productIds = products.map((p: any) => p.id);

    // Build brand scope: earnings linked to brand's matching releases OR products
    const brandScope: any[] = [];
    if (releaseIds.length > 0) brandScope.push({ release_id: { [Op.in]: releaseIds } });
    if (productIds.length > 0) brandScope.push({ product_id: { [Op.in]: productIds } });

    if (brandScope.length === 0) {
      return res.json({ earnings: [], pagination: { current_page: 1, total_pages: 0, total_count: 0, per_page: pageSize, has_next: false, has_prev: false } });
    }

    // Build earnings where clause
    const earningsWhere: any = {
      [Op.or]: brandScope,
      date_recorded: { [require('sequelize').Op.between]: [start_date, end_date] }
    };
    if (description && description !== '') {
      earningsWhere.description = { [require('sequelize').Op.like]: `%${description}%` };
    }
    if (type && type !== '') {
      earningsWhere.type = type;
    }

    // Build order clause
    const validSortColumns: { [key: string]: string } = { date_recorded: 'date_recorded', amount: 'amount', type: 'type', description: 'description' };
    const orderColumn = sortBy && validSortColumns[sortBy as string] ? validSortColumns[sortBy as string] : 'date_recorded';
    const orderDir = sortDirection === 'asc' ? 'ASC' : 'DESC';

    const { count, rows } = await (Earning as any).findAndCountAll({
      where: earningsWhere,
      include: [
        { model: Release, as: 'release', attributes: ['title', 'catalog_no', 'cover_art'], required: false },
        { model: Product, as: 'product', attributes: ['id', 'name', 'sku'], required: false },
      ],
      order: [[orderColumn, orderDir]],
      limit: pageSize,
      offset
    });

    const totalPages = Math.ceil(count / pageSize);
    res.json({
      earnings: rows.map((e: any) => ({
        id: e.id,
        date_recorded: e.date_recorded,
        release_title: e.release?.title || e.product?.name || '',
        catalog_no: e.release?.catalog_no || e.product?.sku || '',
        cover_art: e.release?.cover_art || null,
        description: e.description,
        type: e.type,
        amount: parseFloat(e.amount || 0),
        product_id: e.product_id,
        product_name: e.product_id ? (e.product?.name || null) : null,
        product_sku: e.product_id ? (e.product?.sku || null) : null,
      })),
      pagination: { current_page: pageNum, total_pages: totalPages, total_count: count, per_page: pageSize, has_next: pageNum < totalPages, has_prev: pageNum > 1 }
    });
  } catch (error) {
    console.error('Get admin earnings list error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const getAdminRecuperableExpenseSummary = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const { start_date, end_date } = req.query;
    if (!start_date || !end_date) {
      return res.status(400).json({ error: 'start_date and end_date are required' });
    }

    const totalNewRecuperableExpense = await RecuperableExpense.sum('expense_amount', {
      where: {
        brand_id: req.user.brand_id,
        expense_amount: { [require('sequelize').Op.gt]: 0 },
        date_recorded: { [require('sequelize').Op.between]: [start_date, end_date] }
      }
    }) || 0;

    const totalRecuperatedExpense = await RecuperableExpense.sum('expense_amount', {
      where: {
        brand_id: req.user.brand_id,
        expense_amount: { [require('sequelize').Op.lt]: 0 },
        date_recorded: { [require('sequelize').Op.between]: [start_date, end_date] }
      }
    }) || 0;

    res.json({
      total_new_recuperable_expense: totalNewRecuperableExpense,
      total_recuperated_expense: Math.abs(totalRecuperatedExpense)
    });
  } catch (error) {
    console.error('Get admin recuperable expense summary error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const getAdminPaymentsRoyaltiesArtists = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const { start_date, end_date, page = '1', limit = '10', sortBy, sortDirection, artist_name } = req.query;
    if (!start_date || !end_date) {
      return res.status(400).json({ error: 'start_date and end_date are required' });
    }

    const pageNum = parseInt(page as string);
    const pageSize = parseInt(limit as string);

    const artistWhere: any = { brand_id: req.user.brand_id };
    if (artist_name && artist_name !== '') {
      artistWhere.name = { [require('sequelize').Op.like]: `%${artist_name}%` };
    }

    const artists = await Artist.findAll({ where: artistWhere });

    const artistIds = artists.map((a: any) => a.id);

    // Fetch all payment and royalty totals in two batch queries instead of N*2 queries
    const [paymentRows, royaltyRows] = await Promise.all([
      Payment.findAll({
        attributes: ['artist_id', [fn('SUM', col('amount')), 'total']],
        where: {
          artist_id: { [Op.in]: artistIds },
          status: 'succeeded',
          date_paid: { [Op.between]: [start_date, end_date] }
        } as any,
        group: ['artist_id'],
        raw: true
      }),
      Royalty.findAll({
        attributes: ['artist_id', [fn('SUM', col('amount')), 'total']],
        where: {
          artist_id: { [Op.in]: artistIds },
          date_recorded: { [Op.between]: [start_date, end_date] }
        } as any,
        group: ['artist_id'],
        raw: true
      })
    ]);

    const paymentMap = new Map<number, number>();
    for (const row of paymentRows as any[]) {
      paymentMap.set(row.artist_id, parseFloat(row.total) || 0);
    }
    const royaltyMap = new Map<number, number>();
    for (const row of royaltyRows as any[]) {
      royaltyMap.set(row.artist_id, parseFloat(row.total) || 0);
    }

    const artistSummaries: any[] = [];
    let overallTotalPayments = 0;
    let overallTotalRoyalties = 0;

    for (const artist of artists) {
      const totalPayments = paymentMap.get((artist as any).id) || 0;
      const totalRoyalties = royaltyMap.get((artist as any).id) || 0;

      if (totalPayments !== 0 || totalRoyalties !== 0) {
        artistSummaries.push({ artist_id: (artist as any).id, artist_name: (artist as any).name, total_payments: totalPayments, total_royalties: totalRoyalties });
        overallTotalPayments += totalPayments;
        overallTotalRoyalties += totalRoyalties;
      }
    }

    // Apply sorting
    const validSortCols = ['artist_name', 'total_payments', 'total_royalties'];
    if (sortBy && validSortCols.includes(sortBy as string)) {
      const dir = sortDirection === 'asc' ? 1 : -1;
      artistSummaries.sort((a, b) => {
        const aVal = a[sortBy as string];
        const bVal = b[sortBy as string];
        if (typeof aVal === 'string') return dir * aVal.localeCompare(bVal);
        return dir * (aVal - bVal);
      });
    }

    const totalCount = artistSummaries.length;
    const totalPages = Math.ceil(totalCount / pageSize);
    const offset = (pageNum - 1) * pageSize;
    const paginatedArtists = artistSummaries.slice(offset, offset + pageSize);

    res.json({
      artists: paginatedArtists,
      pagination: { current_page: pageNum, total_pages: totalPages, total_count: totalCount, per_page: pageSize, has_next: pageNum < totalPages, has_prev: pageNum > 1 },
      overall_total_payments: overallTotalPayments,
      overall_total_royalties: overallTotalRoyalties
    });
  } catch (error) {
    console.error('Get admin payments royalties artists error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Helper function to send earning notifications (matching PHP logic)
async function sendEarningNotifications(
  earning: any,
  brandId: number,
  recuperationInfo: any = null,
  postedByBrand: { id: number; brand_name: string } | null = null,
  lockedArtistIds?: Set<number>
) {
  try {
    // Resolve artists and brand info from either release or product
    let artistSplits: Array<{ artist: any }> = [];
    let brand: any = null;
    let targetName: string = 'Unknown';
    let targetBrandId: number = brandId;

    if (earning.product_id) {
      const product = await Product.findByPk(earning.product_id, {
        include: [
          { model: ProductArtist, as: 'productArtists', include: [{ model: Artist, as: 'artist' }] },
          { model: Brand, as: 'brand' },
          { model: Artist, as: 'artist' },
          { model: Release, as: 'release', attributes: ['title'] },
        ]
      });

      if (!product) return;

      if (product.productArtists && product.productArtists.length > 0) {
        artistSplits = product.productArtists.map((pa: any) => ({ artist: pa.artist }));
      } else if (product.artist) {
        artistSplits = [{ artist: product.artist }];
      } else {
        return;
      }

      brand = product.brand;
      const productName = product.name || 'Unknown Product';
      targetName = product.release?.title ? `${productName} (${product.release.title})` : productName;
      targetBrandId = product.brand_id;
    } else if (earning.release_id) {
      const song = earning.song_id
        ? await Song.findByPk(earning.song_id, {
            include: [{ model: SongCollaborator, as: 'collaborators', include: [{ model: Artist, as: 'artist' }] }]
          })
        : null;

      const release = await Release.findByPk(earning.release_id, {
        include: [
          { model: ReleaseArtist, as: 'releaseArtists', include: [{ model: Artist, as: 'artist' }] },
          { model: Brand, as: 'brand' },
        ]
      });

      if (!release) return;

      // Notify whoever resolveArtistSplits pays: the song's collaborators, else the release's artists
      const collaborators: any[] = (song as any)?.collaborators || [];
      const recipients: any[] = collaborators.length > 0 ? collaborators : (release.releaseArtists || []);
      if (recipients.length === 0) return;

      artistSplits = recipients.map((r: any) => ({ artist: r.artist }));
      brand = release.brand;
      const releaseTitle = release.title || 'Unknown Release';
      targetName = song ? `${song.title} (${releaseTitle})` : releaseTitle;
      targetBrandId = release.brand_id;
    } else {
      return;
    }

    const lockedIds = lockedArtistIds ?? await getLockedArtistIds(targetBrandId);

    for (const { artist } of artistSplits) {
      if (!artist) continue;
      if (lockedIds.has(artist.id)) continue;

      const artistAccess = await ArtistAccess.findAll({
        where: { artist_id: artist.id, status: 'Accepted' },
        include: [{ model: User, as: 'user', attributes: ['email_address', 'first_name', 'last_name'] }]
      });

      if (!artistAccess || artistAccess.length === 0) continue;

      const emailAddresses = artistAccess
        .map((access: any) => access.user?.email_address)
        .filter((email: string) => email);

      if (emailAddresses.length === 0) continue;

      const recuperatedAmount = recuperationInfo?.recuperatedAmount || 0;
      const recuperableBalance = recuperationInfo?.remainingRecuperableBalance || 0;

      const royalty = await Royalty.findOne({
        where: { earning_id: earning.id, artist_id: artist.id }
      });
      const royaltyAmount = royalty ? royalty.amount : null;

      const hasPaymentMethod = await PaymentMethod.findOne({
        where: { artist_id: artist.id }
      });

      const brandName = brand?.brand_name || 'Label Dashboard';
      const brandColor = brand?.brand_color || '#667eea';
      const brandLogo = brand?.logo_url || '';

      const dashboardUrl = `${await getBrandFrontendUrl(targetBrandId)}/financial/earnings`;
      const paymentScreenUrl = `${await getBrandFrontendUrl(targetBrandId)}/financial/payments`;

      const earningDescription = postedByBrand
        ? `${earning.description || `${earning.type} earnings`} [Posted by ${postedByBrand.brand_name}]`
        : (earning.description || `${earning.type} earnings`);

      await sendEarningsNotification(
        emailAddresses,
        artist.name,
        targetName,
        earningDescription,
        earning.amount.toString(),
        recuperatedAmount.toString(),
        recuperableBalance.toString(),
        royaltyAmount ? royaltyAmount.toString() : null,
        brandName,
        brandColor,
        brandLogo,
        dashboardUrl,
        targetBrandId,
        !hasPaymentMethod,
        paymentScreenUrl
      );

      if (postedByBrand) {
        const adminUsers = await User.findAll({
          where: { brand_id: targetBrandId, is_admin: true },
          attributes: ['email_address']
        });
        const adminEmails = adminUsers
          .map((u: any) => u.email_address)
          .filter((email: string) => Boolean(email));

        if (adminEmails.length > 0) {
          await sendEarningAdminNotification(
            adminEmails,
            targetName,
            earning.type,
            earning.amount,
            postedByBrand.brand_name,
            brandName,
            brandColor,
            dashboardUrl,
            targetBrandId
          );
        }
      }

      const notificationMessage = postedByBrand
        ? `${earning.type} earnings of ${earning.amount} (posted by ${postedByBrand.brand_name})`
        : `${earning.type} earnings of ${earning.amount}`;

      const notifyUserIds = await getArtistTeamAndAdminUserIds(artist.id, targetBrandId);
      await createNotificationsForUsers(
        notifyUserIds,
        targetBrandId,
        'earnings_posted',
        `New earnings posted for ${targetName}`,
        notificationMessage,
        '/financial/earnings'
      );
    }

  } catch (error) {
    console.error('Error sending earning notifications:', error);
  }
}

// ADMIN BALANCE SUMMARY - with pagination, search, and sorting
export const getAdminBalanceSummary = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const { page = '1', limit = '10', sortBy, sortDirection, child_brand_id, ...filters } = req.query;

    const pageNum = parseInt(page as string);
    const pageSize = parseInt(limit as string);
    const offset = (pageNum - 1) * pageSize;

    const isParentView = !!child_brand_id;
    const targetBrandId = isParentView ? parseInt(child_brand_id as string) : req.user.brand_id;

    // When viewing a child brand, verify the parent-child relationship
    if (isParentView) {
      const childBrand = await Brand.findOne({
        where: { id: targetBrandId, parent_brand: req.user.brand_id }
      });
      if (!childBrand) {
        return res.status(403).json({ error: 'Access denied to this brand' });
      }
    }

    // Build where clause for artist filtering
    const artistWhere: any = { brand_id: targetBrandId };

    // Add column-specific filters
    if (filters.name && filters.name !== '') {
      artistWhere.name = { [require('sequelize').Op.like]: `%${filters.name}%` };
    }

    if (filters.payout_point && filters.payout_point !== '') {
      artistWhere.payout_point = parseFloat(filters.payout_point as string);
    }

    // Get ALL artists for the brand with filters (no pagination yet)
    const artists = await Artist.findAll({
      where: artistWhere
    });

    const artistIds = artists.map(a => a.id);

    // Initialize lookup maps
    const royaltiesByArtist: Record<number, number> = {};
    const parentRoyaltiesByArtist: Record<number, number> = {};
    const paymentsByArtist: Record<number, number> = {};
    const parentPaymentsByArtist: Record<number, number> = {};
    const hasPaymentMethodByArtist: Record<number, boolean> = {};

    if (artistIds.length > 0) {
      if (isParentView) {
        // Parent view: royalties only from parent-recorded earnings
        const royaltyRows: any[] = await sequelize.query(
          `SELECT r.artist_id, COALESCE(SUM(r.amount), 0) AS total
           FROM royalty r
           JOIN earning e ON r.earning_id = e.id
           WHERE r.artist_id IN (:artistIds)
             AND e.recorded_by_brand_id = :parentBrandId
           GROUP BY r.artist_id`,
          { replacements: { artistIds, parentBrandId: req.user.brand_id }, type: 'SELECT' }
        );
        royaltyRows.forEach(row => {
          royaltiesByArtist[row.artist_id] = parseFloat(parseFloat(row.total).toFixed(2));
        });

        // Parent view: only payments made by this parent brand
        const paymentRows: any[] = await sequelize.query(
          `SELECT artist_id, COALESCE(SUM(amount), 0) AS total
           FROM payment
           WHERE artist_id IN (:artistIds)
             AND paid_by_brand_id = :parentBrandId
             AND status = 'succeeded'
           GROUP BY artist_id`,
          { replacements: { artistIds, parentBrandId: req.user.brand_id }, type: 'SELECT' }
        );
        paymentRows.forEach(row => {
          paymentsByArtist[row.artist_id] = parseFloat(parseFloat(row.total).toFixed(2));
        });
      } else {
        // Own-brand view: royalties recorded by this brand (recorded_by_brand_id IS NULL),
        // plus orphaned royalties with no linked earning (treated as own-brand).
        // Uses LEFT JOIN so royalties without a matching earning are not silently dropped.
        const royaltyRows: any[] = await sequelize.query(
          `SELECT r.artist_id, COALESCE(SUM(r.amount), 0) AS total
           FROM royalty r
           LEFT JOIN earning e ON r.earning_id = e.id
           WHERE r.artist_id IN (:artistIds)
             AND (r.earning_id IS NULL OR e.recorded_by_brand_id IS NULL)
           GROUP BY r.artist_id`,
          { replacements: { artistIds }, type: 'SELECT' }
        );
        royaltyRows.forEach(row => {
          royaltiesByArtist[row.artist_id] = parseFloat(parseFloat(row.total).toFixed(2));
        });

        // Parent-recorded royalties as informational breakdown (shown as "handled by parent label")
        const parentRoyaltyRows: any[] = await sequelize.query(
          `SELECT r.artist_id, COALESCE(SUM(r.amount), 0) AS total
           FROM royalty r
           JOIN earning e ON r.earning_id = e.id
           WHERE r.artist_id IN (:artistIds)
             AND e.recorded_by_brand_id = :parentBrandId
           GROUP BY r.artist_id`,
          { replacements: { artistIds, parentBrandId: req.user.brand_id }, type: 'SELECT' }
        );
        parentRoyaltyRows.forEach(row => {
          parentRoyaltiesByArtist[row.artist_id] = parseFloat(parseFloat(row.total).toFixed(2));
        });

        // Payments made by this brand only
        const paymentRows: any[] = await sequelize.query(
          `SELECT artist_id, COALESCE(SUM(amount), 0) AS total
           FROM payment
           WHERE artist_id IN (:artistIds)
             AND paid_by_brand_id = :sublabelBrandId
             AND status = 'succeeded'
           GROUP BY artist_id`,
          { replacements: { artistIds, sublabelBrandId: req.user.brand_id }, type: 'SELECT' }
        );
        paymentRows.forEach(row => {
          paymentsByArtist[row.artist_id] = parseFloat(parseFloat(row.total).toFixed(2));
        });

        // Parent-made payments for informational parent balance
        const parentPaymentRows: any[] = await sequelize.query(
          `SELECT p.artist_id, COALESCE(SUM(p.amount), 0) AS total
           FROM payment p
           JOIN brand b ON b.id = :sublabelBrandId
           WHERE p.artist_id IN (:artistIds)
             AND p.paid_by_brand_id = b.parent_brand
             AND p.status = 'succeeded'
           GROUP BY p.artist_id`,
          { replacements: { artistIds, sublabelBrandId: req.user.brand_id }, type: 'SELECT' }
        );
        parentPaymentRows.forEach(row => {
          parentPaymentsByArtist[row.artist_id] = parseFloat(parseFloat(row.total).toFixed(2));
        });
      }

      // Batch payment method lookup
      const pmRows: any[] = await sequelize.query(
        `SELECT DISTINCT artist_id FROM payment_method WHERE artist_id IN (:artistIds)`,
        { replacements: { artistIds }, type: 'SELECT' }
      );
      pmRows.forEach(row => {
        hasPaymentMethodByArtist[row.artist_id] = true;
      });
    }

    // Build results in memory
    const artistBalances = artists.map(artist => {
      const totalRoyalties = royaltiesByArtist[artist.id] ?? 0;
      const totalPayments = paymentsByArtist[artist.id] ?? 0;
      const totalBalance = parseFloat((totalRoyalties - totalPayments).toFixed(2));
      const dueForPayment = totalBalance > artist.payout_point;
      const hasPaymentMethod = hasPaymentMethodByArtist[artist.id] ?? false;

      const result: any = {
        id: artist.id,
        name: artist.name,
        profile_photo: artist.profile_photo || null,
        total_royalties: totalRoyalties,
        total_payments: totalPayments,
        total_balance: totalBalance,
        payout_point: parseFloat((artist.payout_point || 0).toString()),
        due_for_payment: dueForPayment,
        hold_payouts: artist.hold_payouts || false,
        has_payment_method: hasPaymentMethod,
        ready_for_payment: dueForPayment && hasPaymentMethod && !artist.hold_payouts
      };

      if (!isParentView) {
        const parentRoyalties = parentRoyaltiesByArtist[artist.id] ?? 0;
        const parentPayments = parentPaymentsByArtist[artist.id] ?? 0;
        result.parent_royalties = parentRoyalties;
        result.parent_balance = parseFloat((parentRoyalties - parentPayments).toFixed(2));
      }

      return result;
    });

    // Apply post-calculation filters on computed values
    let filteredBalances = artistBalances.filter(artist => {
      // Filter by total_royalties
      if (filters.total_royalties && filters.total_royalties !== '') {
        const filterValue = parseFloat(filters.total_royalties as string);
        if (isNaN(filterValue) || artist.total_royalties !== filterValue) {
          return false;
        }
      }
      
      // Filter by total_payments
      if (filters.total_payments && filters.total_payments !== '') {
        const filterValue = parseFloat(filters.total_payments as string);
        if (isNaN(filterValue) || artist.total_payments !== filterValue) {
          return false;
        }
      }
      
      // Filter by total_balance
      if (filters.total_balance && filters.total_balance !== '') {
        const filterValue = parseFloat(filters.total_balance as string);
        if (isNaN(filterValue) || artist.total_balance !== filterValue) {
          return false;
        }
      }
      
      // Filter by due_for_payment
      if (filters.due_for_payment && filters.due_for_payment !== '') {
        const filterValue = filters.due_for_payment === 'true';
        if (artist.due_for_payment !== filterValue) {
          return false;
        }
      }
      
      // Filter by hold_payouts
      if (filters.hold_payouts && filters.hold_payouts !== '') {
        const filterValue = filters.hold_payouts === 'true';
        if (artist.hold_payouts !== filterValue) {
          return false;
        }
      }
      
      return true;
    });

    // Apply sorting to the results
    if (sortBy && sortDirection) {
      const validSortColumns = ['name', 'total_royalties', 'total_payments', 'total_balance', 'payout_point'];
      const validDirections = ['asc', 'desc'];
      
      if (validSortColumns.includes(sortBy as string) && validDirections.includes((sortDirection as string).toLowerCase())) {
        filteredBalances.sort((a, b) => {
          let aValue = a[sortBy as keyof typeof a];
          let bValue = b[sortBy as keyof typeof b];
          
          // Handle string vs number comparison
          if (typeof aValue === 'string') {
            aValue = aValue.toLowerCase();
            bValue = (bValue as string).toLowerCase();
          }
          
          if (sortDirection === 'desc') {
            return aValue < bValue ? 1 : aValue > bValue ? -1 : 0;
          } else {
            return aValue > bValue ? 1 : aValue < bValue ? -1 : 0;
          }
        });
      }
    }

    // Calculate summary statistics from filtered results
    const totalBalance = parseFloat(filteredBalances.reduce((sum, artist) => sum + artist.total_balance, 0).toFixed(2));
    const totalDueForPayment = parseFloat(filteredBalances
      .filter(artist => artist.due_for_payment)
      .reduce((sum, artist) => sum + artist.total_balance, 0).toFixed(2));
    const readyForPayment = parseFloat(filteredBalances
      .filter(artist => artist.ready_for_payment)
      .reduce((sum, artist) => sum + artist.total_balance, 0).toFixed(2));
    const pausedPayouts = parseFloat(filteredBalances
      .filter(artist => artist.due_for_payment && artist.hold_payouts)
      .reduce((sum, artist) => sum + artist.total_balance, 0).toFixed(2));

    // Apply pagination to filtered results
    const totalFilteredCount = filteredBalances.length;
    const paginatedBalances = filteredBalances.slice(offset, offset + pageSize);
    const totalPages = Math.ceil(totalFilteredCount / pageSize);

    let parentBrandName: string | undefined;
    if (!isParentView) {
      const currentBrand = await Brand.findByPk(req.user.brand_id, { attributes: ['parent_brand'] });
      if (currentBrand?.parent_brand) {
        const parentBrand = await Brand.findByPk(currentBrand.parent_brand, { attributes: ['brand_name'] });
        parentBrandName = parentBrand?.brand_name;
      }
    }

    res.json({
      data: paginatedBalances,
      pagination: {
        current_page: pageNum,
        total_pages: totalPages,
        total_count: totalFilteredCount,
        per_page: pageSize,
        has_next: pageNum < totalPages,
        has_prev: pageNum > 1
      },
      summary: {
        total_balance: totalBalance,
        total_due_for_payment: totalDueForPayment,
        ready_for_payment: readyForPayment,
        paused_payouts: pausedPayouts,
        parent_brand_name: parentBrandName,
      }
    });
  } catch (error) {
    console.error('Get admin balance summary error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// ADMIN RECUPERABLE EXPENSES SUMMARY
export const getAdminRecuperableExpenses = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const { page = '1', limit = '10', sortBy, sortDirection, ...filters } = req.query;

    const pageNum = parseInt(page as string);
    const pageSize = parseInt(limit as string);
    const offset = (pageNum - 1) * pageSize;

    const artistNameFilter = filters.artist_name && filters.artist_name !== '' ? (filters.artist_name as string).toLowerCase() : null;

    // Build dynamic WHERE conditions for the SQL query
    const childBrandsForExpenses = await Brand.findAll({ where: { parent_brand: req.user.brand_id }, attributes: ['id'] });
    const allowedBrandIdsForExpenses = [req.user.brand_id, ...childBrandsForExpenses.map((b: any) => b.id)];
    const releaseConditions: string[] = ['r.brand_id IN (:brandIds)'];
    const productConditions: string[] = ['p.brand_id IN (:brandIds)'];
    const replacements: any = { brandIds: allowedBrandIdsForExpenses };

    if (filters.catalog_no && filters.catalog_no !== '') {
      releaseConditions.push(`r.catalog_no ILIKE :catalogNo`);
      productConditions.push(`p.sku ILIKE :catalogNo`);
      replacements.catalogNo = `%${filters.catalog_no}%`;
    }
    if (filters.title && filters.title !== '') {
      releaseConditions.push(`r.title ILIKE :title`);
      productConditions.push(`p.name ILIKE :title`);
      replacements.title = `%${filters.title}%`;
    }

    // UNION: release-based + product-based expenses (pre-aggregated to avoid artist join multiplication)
    const rawRows: any[] = await sequelize.query(
      `SELECT release_id, NULL::integer AS product_id, catalog_no, title, artist_name, remaining_expense, 'release' AS item_type
       FROM (
         SELECT
           r.id AS release_id,
           r.catalog_no,
           r.title,
           COALESCE(STRING_AGG(DISTINCT a.name, ', '), '') AS artist_name,
           COALESCE(re_agg.expense_sum, 0) AS remaining_expense
         FROM release r
         LEFT JOIN (
           SELECT release_id, SUM(expense_amount) AS expense_sum
           FROM recuperable_expense
           WHERE release_id IS NOT NULL
           GROUP BY release_id
         ) re_agg ON re_agg.release_id = r.id
         LEFT JOIN release_artist ra ON ra.release_id = r.id
         LEFT JOIN artist a ON a.id = ra.artist_id
         WHERE ${releaseConditions.join(' AND ')}
         GROUP BY r.id, r.catalog_no, r.title, re_agg.expense_sum
         HAVING COALESCE(re_agg.expense_sum, 0) > 0
       ) release_data
       UNION ALL
       SELECT NULL::integer AS release_id, product_id, catalog_no, title, artist_name, remaining_expense, 'product' AS item_type
       FROM (
         SELECT
           p.id AS product_id,
           p.sku AS catalog_no,
           p.name AS title,
           COALESCE(STRING_AGG(DISTINCT a.name, ', '), '') AS artist_name,
           COALESCE(re_agg.expense_sum, 0) AS remaining_expense
         FROM product p
         LEFT JOIN (
           SELECT product_id, SUM(expense_amount) AS expense_sum
           FROM recuperable_expense
           WHERE product_id IS NOT NULL
           GROUP BY product_id
         ) re_agg ON re_agg.product_id = p.id
         LEFT JOIN product_artist pa ON pa.product_id = p.id
         LEFT JOIN artist a ON a.id = pa.artist_id
         WHERE ${productConditions.join(' AND ')}
         GROUP BY p.id, p.sku, p.name, re_agg.expense_sum
         HAVING COALESCE(re_agg.expense_sum, 0) > 0
       ) product_data`,
      { replacements, type: 'SELECT' }
    );

    let releaseExpenses: any[] = rawRows.map(row => ({
      release_id: row.release_id ?? null,
      product_id: row.product_id ?? null,
      item_type: row.item_type,
      catalog_no: row.catalog_no,
      title: row.title,
      artist_name: row.artist_name,
      remaining_expense: parseFloat(parseFloat(row.remaining_expense).toFixed(2))
    }));

    // Apply post-query filters
    if (artistNameFilter) {
      releaseExpenses = releaseExpenses.filter(item => item.artist_name.toLowerCase().includes(artistNameFilter));
    }
    if (filters.remaining_expense && filters.remaining_expense !== '') {
      const filterValue = parseFloat(filters.remaining_expense as string);
      if (!isNaN(filterValue)) {
        releaseExpenses = releaseExpenses.filter(item => item.remaining_expense === filterValue);
      }
    }

    const totalRecuperableExpense = parseFloat(releaseExpenses.reduce((sum, item) => sum + item.remaining_expense, 0).toFixed(2));

    // Apply sorting
    if (sortBy && sortDirection) {
      const validSortColumns = ['catalog_no', 'title', 'artist_name', 'remaining_expense'];
      const validDirections = ['asc', 'desc'];
      
      if (validSortColumns.includes(sortBy as string) && validDirections.includes((sortDirection as string).toLowerCase())) {
        releaseExpenses.sort((a, b) => {
          let aValue = a[sortBy as keyof typeof a];
          let bValue = b[sortBy as keyof typeof b];
          
          if (typeof aValue === 'string') {
            aValue = aValue.toLowerCase();
            bValue = (bValue as string).toLowerCase();
          }
          
          if (sortDirection === 'desc') {
            return aValue < bValue ? 1 : aValue > bValue ? -1 : 0;
          } else {
            return aValue > bValue ? 1 : aValue < bValue ? -1 : 0;
          }
        });
      }
    }

    // Apply pagination
    const totalRecords = releaseExpenses.length;
    const paginatedExpenses = releaseExpenses.slice(offset, offset + pageSize);
    const totalPages = Math.ceil(totalRecords / pageSize);

    res.json({
      data: paginatedExpenses,
      pagination: {
        current_page: pageNum,
        total_pages: totalPages,
        total_count: totalRecords,
        per_page: pageSize,
        has_next: pageNum < totalPages,
        has_prev: pageNum > 1
      },
      summary: {
        total_recuperable_expense: parseFloat(totalRecuperableExpense.toFixed(2))
      }
    });
  } catch (error) {
    console.error('Get admin recuperable expenses error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// ADMIN RECUPERABLE EXPENSE FLOW (date-filtered, by release)
export const getAdminRecuperableExpenseFlow = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const { start_date, end_date, page = '1', limit = '10', sortBy, sortDirection, ...filters } = req.query;

    if (!start_date || !end_date) {
      return res.status(400).json({ error: 'start_date and end_date are required' });
    }

    const pageNum = parseInt(page as string);
    const pageSize = parseInt(limit as string);
    const offset = (pageNum - 1) * pageSize;

    const artistNameFilter = filters.artist_name && filters.artist_name !== '' ? (filters.artist_name as string).toLowerCase() : null;

    // Build dynamic WHERE conditions
    const releaseConditions: string[] = ['r.brand_id = :brandId'];
    const productConditions: string[] = ['p.brand_id = :brandId'];
    const replacements: any = { brandId: req.user.brand_id, startDate: start_date, endDate: end_date };

    if (filters.catalog_no && filters.catalog_no !== '') {
      releaseConditions.push(`r.catalog_no ILIKE :catalogNo`);
      productConditions.push(`p.sku ILIKE :catalogNo`);
      replacements.catalogNo = `%${filters.catalog_no}%`;
    }
    if (filters.title && filters.title !== '') {
      releaseConditions.push(`r.title ILIKE :title`);
      productConditions.push(`p.name ILIKE :title`);
      replacements.title = `%${filters.title}%`;
    }

    // UNION: release-based + product-based expenses (pre-aggregated to avoid artist join multiplication)
    const rawRows: any[] = await sequelize.query(
      `SELECT release_id, NULL::integer AS product_id, catalog_no, title, artist_name, new_expense, recuperated_expense, 'release' AS item_type
       FROM (
         SELECT
           r.id AS release_id,
           r.catalog_no,
           r.title,
           COALESCE(STRING_AGG(DISTINCT a.name, ', '), '') AS artist_name,
           COALESCE(re_agg.new_expense, 0) AS new_expense,
           COALESCE(re_agg.recuperated_expense, 0) AS recuperated_expense
         FROM release r
         LEFT JOIN (
           SELECT
             release_id,
             SUM(CASE WHEN expense_amount > 0 THEN expense_amount ELSE 0 END) AS new_expense,
             ABS(SUM(CASE WHEN expense_amount < 0 THEN expense_amount ELSE 0 END)) AS recuperated_expense
           FROM recuperable_expense
           WHERE date_recorded BETWEEN :startDate AND :endDate
             AND release_id IS NOT NULL
           GROUP BY release_id
         ) re_agg ON re_agg.release_id = r.id
         LEFT JOIN release_artist ra ON ra.release_id = r.id
         LEFT JOIN artist a ON a.id = ra.artist_id
         WHERE ${releaseConditions.join(' AND ')}
         GROUP BY r.id, r.catalog_no, r.title, re_agg.new_expense, re_agg.recuperated_expense
         HAVING COALESCE(re_agg.new_expense, 0) > 0
             OR COALESCE(re_agg.recuperated_expense, 0) > 0
       ) release_data
       UNION ALL
       SELECT NULL::integer AS release_id, product_id, catalog_no, title, artist_name, new_expense, recuperated_expense, 'product' AS item_type
       FROM (
         SELECT
           p.id AS product_id,
           p.sku AS catalog_no,
           p.name AS title,
           COALESCE(STRING_AGG(DISTINCT a.name, ', '), '') AS artist_name,
           COALESCE(re_agg.new_expense, 0) AS new_expense,
           COALESCE(re_agg.recuperated_expense, 0) AS recuperated_expense
         FROM product p
         LEFT JOIN (
           SELECT
             product_id,
             SUM(CASE WHEN expense_amount > 0 THEN expense_amount ELSE 0 END) AS new_expense,
             ABS(SUM(CASE WHEN expense_amount < 0 THEN expense_amount ELSE 0 END)) AS recuperated_expense
           FROM recuperable_expense
           WHERE date_recorded BETWEEN :startDate AND :endDate
             AND product_id IS NOT NULL
           GROUP BY product_id
         ) re_agg ON re_agg.product_id = p.id
         LEFT JOIN product_artist pa ON pa.product_id = p.id
         LEFT JOIN artist a ON a.id = pa.artist_id
         WHERE ${productConditions.join(' AND ')}
         GROUP BY p.id, p.sku, p.name, re_agg.new_expense, re_agg.recuperated_expense
         HAVING COALESCE(re_agg.new_expense, 0) > 0
             OR COALESCE(re_agg.recuperated_expense, 0) > 0
       ) product_data`,
      { replacements, type: 'SELECT' }
    );

    let flowItems: any[] = rawRows.map(row => {
      const newExpense = parseFloat(parseFloat(row.new_expense).toFixed(2));
      const recuperatedExpense = parseFloat(parseFloat(row.recuperated_expense).toFixed(2));
      return {
        release_id: row.release_id ?? null,
        product_id: row.product_id ?? null,
        item_type: row.item_type,
        catalog_no: row.catalog_no,
        title: row.title,
        artist_name: row.artist_name,
        new_expense: newExpense,
        recuperated_expense: recuperatedExpense,
        net_change: parseFloat((newExpense - recuperatedExpense).toFixed(2))
      };
    });

    if (artistNameFilter) {
      flowItems = flowItems.filter(item => item.artist_name.toLowerCase().includes(artistNameFilter));
    }

    const totalNewExpense = parseFloat(flowItems.reduce((sum, item) => sum + item.new_expense, 0).toFixed(2));
    const totalRecuperatedExpense = parseFloat(flowItems.reduce((sum, item) => sum + item.recuperated_expense, 0).toFixed(2));

    // Apply sorting
    if (sortBy && sortDirection) {
      const validSortColumns = ['catalog_no', 'title', 'artist_name', 'new_expense', 'recuperated_expense', 'net_change'];
      const validDirections = ['asc', 'desc'];
      if (validSortColumns.includes(sortBy as string) && validDirections.includes((sortDirection as string).toLowerCase())) {
        flowItems.sort((a, b) => {
          let aValue: any = a[sortBy as keyof typeof a];
          let bValue: any = b[sortBy as keyof typeof b];
          if (typeof aValue === 'string') {
            aValue = aValue.toLowerCase();
            bValue = (bValue as string).toLowerCase();
          }
          return sortDirection === 'desc'
            ? (aValue < bValue ? 1 : aValue > bValue ? -1 : 0)
            : (aValue > bValue ? 1 : aValue < bValue ? -1 : 0);
        });
      }
    }

    // Apply pagination
    const totalRecords = flowItems.length;
    const paginatedItems = flowItems.slice(offset, offset + pageSize);
    const totalPages = Math.ceil(totalRecords / pageSize);

    res.json({
      data: paginatedItems,
      pagination: {
        current_page: pageNum,
        total_pages: totalPages,
        total_count: totalRecords,
        per_page: pageSize,
        has_next: pageNum < totalPages,
        has_prev: pageNum > 1
      },
      total_new_expense: parseFloat(totalNewExpense.toFixed(2)),
      total_recuperated_expense: parseFloat(totalRecuperatedExpense.toFixed(2))
    });
  } catch (error) {
    console.error('Get admin recuperable expense flow error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const getAdminRecuperableExpenseFlowDetails = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const { releaseId } = req.params;
    const { start_date, end_date, page = '1', limit = '10' } = req.query;

    if (!start_date || !end_date) {
      return res.status(400).json({ error: 'start_date and end_date are required' });
    }

    if (!releaseId) {
      return res.status(400).json({ error: 'releaseId is required' });
    }

    // Verify release belongs to brand or a child brand
    const childBrandsForExpenseDetails = await Brand.findAll({ where: { parent_brand: req.user.brand_id }, attributes: ['id'] });
    const allowedBrandIdsForExpenseDetails = [req.user.brand_id, ...childBrandsForExpenseDetails.map((b: any) => b.id)];
    const release = await Release.findOne({
      where: { id: releaseId, brand_id: { [Op.in]: allowedBrandIdsForExpenseDetails } }
    });
    if (!release) {
      return res.status(404).json({ error: 'Release not found' });
    }

    const pageNum = parseInt(page as string);
    const pageSize = parseInt(limit as string);
    const offset = (pageNum - 1) * pageSize;

    const { count, rows } = await RecuperableExpense.findAndCountAll({
      where: {
        release_id: releaseId,
        brand_id: { [Op.in]: allowedBrandIdsForExpenseDetails },
        date_recorded: { [Op.between]: [new Date(start_date as string), new Date(end_date as string)] }
      },
      order: [['date_recorded', 'DESC'], ['id', 'DESC']],
      offset,
      limit: pageSize
    });

    const totalPages = Math.ceil(count / pageSize);

    res.json({
      data: rows.map(e => ({
        id: e.id,
        expense_description: e.expense_description,
        expense_amount: parseFloat((e.expense_amount || 0).toString()),
        date_recorded: e.date_recorded
      })),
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
    console.error('Get admin recuperable expense flow details error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// ADMIN RECUPERABLE EXPENSE FLOW DETAILS (by product)
export const getAdminRecuperableExpenseFlowDetailsProduct = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const productId = parseInt(req.params.productId as string, 10);
    const { start_date, end_date, page = '1', limit = '10' } = req.query;

    if (!start_date || !end_date) {
      return res.status(400).json({ error: 'start_date and end_date are required' });
    }

    // Verify product belongs to brand or a child brand
    const childBrandsForProdDetails = await Brand.findAll({ where: { parent_brand: req.user.brand_id }, attributes: ['id'] });
    const allowedBrandIdsForProdDetails = [req.user.brand_id, ...childBrandsForProdDetails.map((b: any) => b.id)];
    const product = await Product.findOne({
      where: { id: productId, brand_id: { [Op.in]: allowedBrandIdsForProdDetails } }
    });
    if (!product) {
      return res.status(404).json({ error: 'Product not found' });
    }

    const pageNum = parseInt(page as string);
    const pageSize = parseInt(limit as string);
    const offset = (pageNum - 1) * pageSize;

    const { count, rows } = await RecuperableExpense.findAndCountAll({
      where: {
        product_id: productId,
        brand_id: { [Op.in]: allowedBrandIdsForProdDetails },
        date_recorded: { [Op.between]: [new Date(start_date as string), new Date(end_date as string)] }
      },
      order: [['date_recorded', 'DESC'], ['id', 'DESC']],
      offset,
      limit: pageSize
    });

    const totalPages = Math.ceil(count / pageSize);

    res.json({
      data: rows.map(e => ({
        id: e.id,
        expense_description: e.expense_description,
        expense_amount: parseFloat((e.expense_amount || 0).toString()),
        date_recorded: e.date_recorded
      })),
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
    console.error('Get admin recuperable expense flow details (product) error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// HELPER: Check if artist is ready for payment and return payment details
interface ArtistPaymentDetails {
  artist: any;
  balance: number;
  isReadyForPayment: boolean;
}

const getArtistPaymentDetails = async (artist: any): Promise<ArtistPaymentDetails> => {
  // Calculate balance
  const totalRoyalties = parseFloat((await Royalty.sum('amount', {
    where: { artist_id: artist.id }
  }) || 0).toFixed(2));

  const totalPayments = parseFloat((await Payment.sum('amount', {
    where: { artist_id: artist.id, status: 'succeeded' }
  }) || 0).toFixed(2));

  const balance = parseFloat((totalRoyalties - totalPayments).toFixed(2));

  // Check if ready for payment
  let isReadyForPayment = false;
  if (balance > artist.payout_point) {
    // Check if has payment methods
    const paymentMethods = await PaymentMethod.findAll({
      where: { artist_id: artist.id }
    });
    isReadyForPayment = paymentMethods.length > 0;
  }

  return {
    artist,
    balance,
    isReadyForPayment
  };
};

// HELPER: Calculate parent-payable balance for a sublabel artist
const getParentPayableBalance = async (artistId: number, parentBrandId: number): Promise<number> => {
  const [royaltyRows]: any = await sequelize.query(`
    SELECT COALESCE(SUM(r.amount), 0) AS parent_royalties
    FROM royalty r
    JOIN earning e ON r.earning_id = e.id
    WHERE r.artist_id = :artistId AND e.recorded_by_brand_id = :parentBrandId
  `, { replacements: { artistId, parentBrandId }, type: 'SELECT' });

  const [paymentRows]: any = await sequelize.query(`
    SELECT COALESCE(SUM(amount), 0) AS parent_payments
    FROM payment
    WHERE artist_id = :artistId AND paid_by_brand_id = :parentBrandId AND status = 'succeeded'
  `, { replacements: { artistId, parentBrandId }, type: 'SELECT' });

  const parentRoyalties = parseFloat((royaltyRows?.parent_royalties || 0).toString());
  const parentPayments = parseFloat((paymentRows?.parent_payments || 0).toString());
  return parseFloat((parentRoyalties - parentPayments).toFixed(2));
};

// GET ARTISTS READY FOR PAYMENT WITH DETAILS
export const getArtistsReadyForPayment = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const childBrandId = req.query.child_brand_id ? parseInt(req.query.child_brand_id as string, 10) : null;

    if (childBrandId) {
      // Validate parent-child relationship
      const childBrand = await Brand.findOne({ where: { id: childBrandId, parent_brand: req.user.brand_id } });
      if (!childBrand) {
        return res.status(404).json({ error: 'Sublabel not found' });
      }

      const artists = await Artist.findAll({ where: { brand_id: childBrandId, hold_payouts: false } });
      const artistIds = artists.map(a => a.id);

      if (artistIds.length === 0) {
        return res.json({ artists: [], total_amount: 0 });
      }

      const royaltyRows: any[] = await sequelize.query(
        `SELECT r.artist_id, COALESCE(SUM(r.amount), 0) AS total
         FROM royalty r
         JOIN earning e ON r.earning_id = e.id
         WHERE r.artist_id IN (:artistIds) AND e.recorded_by_brand_id = :parentBrandId
         GROUP BY r.artist_id`,
        { replacements: { artistIds, parentBrandId: req.user.brand_id }, type: 'SELECT' }
      );
      const royaltiesByArtist: Record<number, number> = {};
      royaltyRows.forEach(row => { royaltiesByArtist[row.artist_id] = parseFloat(row.total); });

      const paymentRows: any[] = await sequelize.query(
        `SELECT artist_id, COALESCE(SUM(amount), 0) AS total
         FROM payment
         WHERE artist_id IN (:artistIds) AND paid_by_brand_id = :parentBrandId AND status = 'succeeded'
         GROUP BY artist_id`,
        { replacements: { artistIds, parentBrandId: req.user.brand_id }, type: 'SELECT' }
      );
      const paymentsByArtist: Record<number, number> = {};
      paymentRows.forEach(row => { paymentsByArtist[row.artist_id] = parseFloat(row.total); });

      const pmRows: any[] = await sequelize.query(
        `SELECT DISTINCT artist_id FROM payment_method WHERE artist_id IN (:artistIds)`,
        { replacements: { artistIds }, type: 'SELECT' }
      );
      const hasPaymentMethod = new Set(pmRows.map(r => r.artist_id));

      const readyForPayment: any[] = [];
      let totalAmount = 0;
      for (const artist of artists) {
        const balance = parseFloat(((royaltiesByArtist[artist.id] ?? 0) - (paymentsByArtist[artist.id] ?? 0)).toFixed(2));
        if (balance > artist.payout_point && hasPaymentMethod.has(artist.id)) {
          readyForPayment.push({ id: artist.id, name: artist.name, total_balance: balance });
          totalAmount += balance;
        }
      }

      return res.json({ artists: readyForPayment, total_amount: parseFloat(totalAmount.toFixed(2)) });
    }

    // Own-brand view
    const artists = await Artist.findAll({ where: { brand_id: req.user.brand_id, hold_payouts: false } });
    const artistIds = artists.map(a => a.id);

    if (artistIds.length === 0) {
      return res.json({ artists: [], total_amount: 0 });
    }

    const royaltyRows: any[] = await sequelize.query(
      `SELECT artist_id, COALESCE(SUM(amount), 0) AS total FROM royalty WHERE artist_id IN (:artistIds) GROUP BY artist_id`,
      { replacements: { artistIds }, type: 'SELECT' }
    );
    const royaltiesByArtist: Record<number, number> = {};
    royaltyRows.forEach(row => { royaltiesByArtist[row.artist_id] = parseFloat(row.total); });

    const paymentRows: any[] = await sequelize.query(
      `SELECT artist_id, COALESCE(SUM(amount), 0) AS total FROM payment WHERE artist_id IN (:artistIds) AND status = 'succeeded' GROUP BY artist_id`,
      { replacements: { artistIds }, type: 'SELECT' }
    );
    const paymentsByArtist: Record<number, number> = {};
    paymentRows.forEach(row => { paymentsByArtist[row.artist_id] = parseFloat(row.total); });

    const pmRows: any[] = await sequelize.query(
      `SELECT DISTINCT artist_id FROM payment_method WHERE artist_id IN (:artistIds)`,
      { replacements: { artistIds }, type: 'SELECT' }
    );
    const hasPaymentMethod = new Set(pmRows.map(r => r.artist_id));

    const readyForPayment: any[] = [];
    let totalAmount = 0;
    for (const artist of artists) {
      const balance = parseFloat(((royaltiesByArtist[artist.id] ?? 0) - (paymentsByArtist[artist.id] ?? 0)).toFixed(2));
      if (balance > artist.payout_point && hasPaymentMethod.has(artist.id)) {
        readyForPayment.push({ id: artist.id, name: artist.name, total_balance: balance });
        totalAmount += balance;
      }
    }

    res.json({ artists: readyForPayment, total_amount: parseFloat(totalAmount.toFixed(2)) });
  } catch (error) {
    console.error('Get artists ready for payment error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// HELPER: Process individual payment with Paymongo
const processArtistPayment = async (artist: any, balance: number, brandId: number, callbackUrl?: string) => {
  // Get payment methods for the artist
  const paymentMethods = await PaymentMethod.findAll({
    where: { artist_id: artist.id }
  });

  if (paymentMethods.length === 0) {
    throw new Error(`No payment methods found for artist ${artist.name}`);
  }

  // Use the first available payment method
  const paymentMethod = paymentMethods[0];

  let finalAmount = balance;
  let finalProcessingFee = 0;
  let finalReferenceNumber = null;
  let finalTransferId: string | undefined = undefined;

  // Handle Paymongo payment processing
  try {
    const paymentService = new PaymentService();

    // Get brand info for wallet configuration
    const brand = await Brand.findByPk(brandId);
    if (!brand || !brand.paymongo_wallet_id) {
      throw new Error('Brand wallet not configured for payments');
    }

    // Calculate processing fee
    const processingFee = brand.payment_processing_fee_for_payouts || 0;
    const transferAmount = balance - processingFee;

    // Send money through Paymongo
    const transferResult = await paymentService.sendMoneyTransfer(
      brand.id,
      paymentMethod.id,
      transferAmount,
      'Batch payment - All balances',
      false,
      callbackUrl
    );

    if (!transferResult) {
      throw new Error('Payment processing failed');
    }

    finalProcessingFee = processingFee;
    finalReferenceNumber = transferResult.referenceNumber;
    finalTransferId = transferResult.transferId;
  } catch (error) {
    console.error('Paymongo payment error for artist', artist.name, ':', error);
    throw error;
  }

  // Create payment record
  const payment = await Payment.create({
    artist_id: artist.id,
    amount: finalAmount,
    description: 'Batch payment - All balances',
    date_paid: new Date(),
    payment_method_id: paymentMethod.id,
    reference_number: finalReferenceNumber,
    payment_processing_fee: finalProcessingFee,
    status: finalTransferId ? 'pending' : 'succeeded',
    paymongo_transfer_id: finalTransferId,
    paid_by_brand_id: brandId
  });

  return {
    artist_id: artist.id,
    artist_name: artist.name,
    amount: balance,
    payment_id: payment.id,
    reference_number: finalReferenceNumber
  };
};

// PAY ALL BALANCES
export const payAllBalances = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const childBrandId = req.body.child_brand_id ? parseInt(req.body.child_brand_id, 10) : null;
    const callbackUrl = `${process.env.PAYMONGO_CALLBACK_BASE_URL || process.env.SERVER_URL || `http://localhost:${process.env.PORT || 3000}`}/api/public/webhook/transfer`;
    console.log(`[payAllBalances] callbackUrl: ${callbackUrl}`);

    const payments = [];
    const failedPayments = [];
    let totalPaid = 0;

    if (childBrandId) {
      // Validate parent-child relationship
      const childBrand = await Brand.findOne({ where: { id: childBrandId, parent_brand: req.user.brand_id } });
      if (!childBrand) {
        return res.status(404).json({ error: 'Sublabel not found' });
      }

      const artists = await Artist.findAll({ where: { brand_id: childBrandId, hold_payouts: false } });

      for (const artist of artists) {
        const balance = await getParentPayableBalance(artist.id, req.user.brand_id);
        if (balance > artist.payout_point) {
          const paymentMethods = await PaymentMethod.findAll({ where: { artist_id: artist.id } });
          if (paymentMethods.length > 0) {
            try {
              const paymentResult = await processArtistPayment(artist, balance, req.user.brand_id, callbackUrl);
              payments.push(paymentResult);
              totalPaid += balance;
            } catch (error) {
              console.error(`Failed to process payment for sublabel artist ${artist.name}:`, error);
              failedPayments.push({ artist_id: artist.id, artist_name: artist.name, amount: balance, error: error.message });
            }
          }
        }
      }
    } else {
    // Get all artists for this brand that don't have payouts on hold
    const artists = await Artist.findAll({
      where: {
        brand_id: req.user.brand_id,
        hold_payouts: false
      }
    });

    for (const artist of artists) {
      const paymentDetails = await getArtistPaymentDetails(artist);

      if (paymentDetails.isReadyForPayment) {
        try {
          const paymentResult = await processArtistPayment(
            artist,
            paymentDetails.balance,
            req.user.brand_id,
            callbackUrl
          );

          payments.push(paymentResult);
          totalPaid += paymentDetails.balance;
        } catch (error) {
          console.error(`Failed to process payment for artist ${artist.name}:`, error);
          failedPayments.push({
            artist_id: artist.id,
            artist_name: artist.name,
            amount: paymentDetails.balance,
            error: error.message
          });
        }
      }
    }
    }

    const response: any = {
      message: `Successfully paid ${payments.length} artists`,
      total_amount: parseFloat(totalPaid.toFixed(2)),
      payments: payments
    };

    if (failedPayments.length > 0) {
      response.failed_payments = failedPayments;
      response.message += `, ${failedPayments.length} payments failed`;
    }

    res.json(response);
  } catch (error) {
    console.error('Pay all balances error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// CSV EXPORT FUNCTIONS
export const downloadEarningsCSV = async (req: AuthRequest, res: Response) => {
  try {
    const { artist_id } = req.query;
    let artistIdNum = artist_id ? parseInt(artist_id as string, 10) : undefined;
    
    if (!artistIdNum || isNaN(artistIdNum)) {
      return res.status(400).json({ error: 'Valid artist ID is required' });
    }

    // Verify artist access
    if (!(await canAccessArtist(req.user, artistIdNum))) {
      return res.status(403).json({ error: 'Access denied to this artist' });
    }

    const { sortBy, sortDirection, start_date, end_date, ...filters } = req.query;

    // Build where conditions
    const where: any = {};
    const releaseWhere: any = {};
    
    // Add date range filter
    if (start_date && end_date) {
      where.date_recorded = {
        [require('sequelize').Op.between]: [start_date, end_date]
      };
    }

    // Add text filters - separate filters for earnings table vs release table
    Object.keys(filters).forEach(key => {
      if (filters[key] && typeof filters[key] === 'string' && filters[key].trim() !== '') {
        if (key === 'release_title') {
          // This filter belongs to the release table
          releaseWhere.title = {
            [require('sequelize').Op.like]: `%${filters[key]}%`
          };
        } else if (key === 'artist_id') {
          // artist_id is already handled by the ReleaseArtist join condition
          // Don't add to where clause as earning table doesn't have artist_id column
        } else {
          // These filters belong to the earnings table
          where[key] = {
            [require('sequelize').Op.like]: `%${filters[key]}%`
          };
        }
      }
    });

    // Build order array for sorting
    let order: any[] = [['date_recorded', 'DESC']];
    if (sortBy && sortDirection) {
      order = [[sortBy as string, sortDirection === 'desc' ? 'DESC' : 'ASC']];
    }

    // Find earning IDs linked to this artist via ReleaseArtist, ProductArtist or SongCollaborator
    const artistReleaseIds = (await ReleaseArtist.findAll({
      where: { artist_id: artistIdNum },
      attributes: ['release_id'],
      raw: true,
    })).map((ra: any) => ra.release_id);

    const artistProductIds = (await ProductArtist.findAll({
      where: { artist_id: artistIdNum },
      attributes: ['product_id'],
      raw: true,
    })).map((pa: any) => pa.product_id);

    const artistSongIds = await getSongIdsByArtist(artistIdNum);

    // Build OR scope for artist's earnings
    const targetScope: any[] = [];
    if (artistReleaseIds.length > 0) targetScope.push({ release_id: { [Op.in]: artistReleaseIds } });
    if (artistProductIds.length > 0) targetScope.push({ product_id: { [Op.in]: artistProductIds } });
    if (artistSongIds.length > 0) targetScope.push({ song_id: { [Op.in]: artistSongIds } });

    if (targetScope.length > 0) {
      where[Op.or] = targetScope;
    } else {
      // Artist has no releases, products or songs — return empty CSV
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', 'attachment; filename="earnings.csv"');
      return res.send('Date,Release/Product,Song,Description,Amount\n');
    }

    // Get earnings data
    const earnings = await Earning.findAll({
      include: [
        {
          model: Release,
          as: 'release',
          required: !!Object.keys(releaseWhere).length,
          where: Object.keys(releaseWhere).length > 0 ? releaseWhere : undefined,
          attributes: ['title']
        },
        {
          model: Product,
          as: 'product',
          required: false,
          attributes: ['name']
        },
        {
          model: Song,
          as: 'song',
          required: false,
          attributes: ['title']
        },
      ],
      where,
      order,
      raw: false
    });

    // Convert to CSV format
    const csvHeaders = ['Date', 'Release/Product', 'Song', 'Description', 'Amount'];
    const csvRows = earnings.map(earning => [
      new Date(earning.date_recorded).toLocaleDateString(),
      earning.release?.title || earning.product?.name || '',
      earning.song?.title || '',
      earning.description || '',
      `${parseFloat(earning.amount.toString()).toFixed(2)}`
    ]);

    // Create CSV content
    const csvContent = [
      csvHeaders.join(','),
      ...csvRows.map(row => row.map(field => `"${field}"`).join(','))
    ].join('\n');

    // Set headers for CSV download
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="earnings.csv"');
    
    res.send(csvContent);
  } catch (error) {
    console.error('Download earnings CSV error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const downloadRoyaltiesCSV = async (req: AuthRequest, res: Response) => {
  try {
    const { artist_id } = req.query;
    let artistIdNum = artist_id ? parseInt(artist_id as string, 10) : undefined;
    
    if (!artistIdNum || isNaN(artistIdNum)) {
      return res.status(400).json({ error: 'Valid artist ID is required' });
    }

    // Verify artist access
    if (!(await canAccessArtist(req.user, artistIdNum))) {
      return res.status(403).json({ error: 'Access denied to this artist' });
    }

    const { sortBy, sortDirection, start_date, end_date, ...filters } = req.query;

    // Build where conditions - separate filters for royalty table vs release table
    const where: any = {};
    const releaseWhere: any = {};
    
    // Add date range filter
    if (start_date && end_date) {
      where.date_recorded = {
        [require('sequelize').Op.between]: [start_date, end_date]
      };
    }

    // Add text filters - separate filters for royalty table vs release table
    Object.keys(filters).forEach(key => {
      if (filters[key] && typeof filters[key] === 'string' && filters[key].trim() !== '') {
        if (key === 'release_title') {
          // This filter belongs to the release table
          releaseWhere.title = {
            [require('sequelize').Op.like]: `%${filters[key]}%`
          };
        } else if (key === 'artist_id') {
          // artist_id is already handled by the ReleaseArtist join condition
          // Don't add to where clause as royalty table doesn't have artist_id column
        } else {
          // These filters belong to the royalty table
          where[key] = {
            [require('sequelize').Op.like]: `%${filters[key]}%`
          };
        }
      }
    });

    // Build order array for sorting
    let order: any[] = [['date_recorded', 'DESC']];
    if (sortBy && sortDirection) {
      order = [[sortBy as string, sortDirection === 'desc' ? 'DESC' : 'ASC']];
    }

    // Royalties already have artist_id — query directly
    where.artist_id = artistIdNum;

    // Get royalties data
    const royalties = await Royalty.findAll({
      include: [
        {
          model: Release,
          as: 'release',
          required: !!Object.keys(releaseWhere).length,
          where: Object.keys(releaseWhere).length > 0 ? releaseWhere : undefined,
          attributes: ['title']
        },
        {
          model: Product,
          as: 'product',
          required: false,
          attributes: ['name']
        },
        {
          model: Song,
          as: 'song',
          required: false,
          attributes: ['title']
        },
      ],
      where,
      order,
      raw: false
    });

    // Convert to CSV format
    const csvHeaders = ['Date', 'Release/Product', 'Song', 'Description', 'Amount'];
    const csvRows = royalties.map(royalty => [
      new Date(royalty.date_recorded).toLocaleDateString(),
      royalty.release?.title || royalty.product?.name || '',
      royalty.song?.title || '',
      royalty.description || '',
      `${parseFloat(royalty.amount.toString()).toFixed(2)}`
    ]);

    // Create CSV content
    const csvContent = [
      csvHeaders.join(','),
      ...csvRows.map(row => row.map(field => `"${field}"`).join(','))
    ].join('\n');

    // Set headers for CSV download
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="royalties.csv"');
    
    res.send(csvContent);
  } catch (error) {
    console.error('Download royalties CSV error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// SONG-LEVEL EARNINGS AND SPLITS

// Find a release the user may view: their own brand's, or a child brand's for admins
const findViewableRelease = async (user: any, releaseId: number): Promise<Release | null> => {
  if (isNaN(releaseId)) return null;
  const childBrands = user.is_admin
    ? await Brand.findAll({ where: { parent_brand: user.brand_id }, attributes: ['id'] })
    : [];
  return Release.findOne({
    where: { id: releaseId, brand_id: { [Op.in]: [user.brand_id, ...childBrands.map((b: any) => b.id)] } }
  });
};

// GET /financial/releases/:release_id/song-earnings — earnings per song, plus a release-level bucket (song_id null)
export const getSongEarningsBreakdown = async (req: AuthRequest, res: Response) => {
  try {
    const releaseId = parseInt(req.params.release_id as string, 10);
    const release = await findViewableRelease(req.user, releaseId);
    if (!release) {
      return res.status(404).json({ error: 'Release not found' });
    }

    const where: any = { release_id: releaseId };
    const { songIds, fullAccess } = await getReleaseSongAccess(req.user, releaseId);
    if (!fullAccess) {
      if (songIds.length === 0) {
        return res.status(403).json({ error: 'Access denied' });
      }
      where.song_id = { [Op.in]: songIds };
    }

    const earnings = await Earning.findAll({
      where,
      attributes: ['song_id', [fn('SUM', col('Earning.amount')), 'total_earnings']],
      include: [{ model: Song, as: 'song', required: false, attributes: ['id', 'title', 'isrc'] }],
      group: ['Earning.song_id', 'song.id', 'song.title', 'song.isrc'],
    });

    res.json({
      release_id: releaseId,
      release_title: release.title,
      breakdown: earnings.map((e: any) => ({
        song_id: e.song_id,
        song_title: e.song?.title || null,
        song_isrc: e.song?.isrc || null,
        total_earnings: parseFloat(e.getDataValue('total_earnings') || '0')
      }))
    });
  } catch (error) {
    console.error('Get song earnings breakdown error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Build the song splits response for a release, limited to the given songs
const buildSongSplitsResponse = async (user: any, release: Release, songIds: number[]) => {
  const releaseSongs = await ReleaseSong.findAll({
    where: { release_id: release.id, song_id: { [Op.in]: songIds } },
    include: [{
      model: Song,
      as: 'song',
      attributes: ['id', 'title'],
      include: [{
        model: SongCollaborator,
        as: 'collaborators',
        include: [{ model: Artist, as: 'artist', attributes: ['id', 'name'] }]
      }]
    }],
    order: [['track_number', 'ASC']]
  });

  const songs = await hideRestrictedSplits(user, releaseSongs.map((rs: any) => rs.toJSON().song).filter(Boolean));
  const trackNumbers = new Map(releaseSongs.map((rs: any) => [rs.song_id, rs.track_number]));

  return {
    release_id: release.id,
    release_title: release.title,
    // Sub-label releases are read-only for the parent label, like release splits
    can_edit: !!user.is_admin && release.brand_id === user.brand_id,
    songs: songs
      // Leave out songs whose splits this user may not see
      .filter((song: any) => (song.collaborators || []).every((c: any) => c.streaming_royalty_type !== undefined))
      .map((song: any) => ({
      song_id: song.id,
      title: song.title,
      track_number: trackNumbers.get(song.id),
      collaborators: (song.collaborators || [])
        .map((c: any) => ({
          artist_id: c.artist_id,
          artist_name: c.artist?.name || '',
          ...pickSplitFields(c)
        }))
        .sort((a: any, b: any) => a.artist_name.localeCompare(b.artist_name))
    }))
  };
};

// GET /financial/releases/:release_id/song-collaborator-royalties
export const getSongCollaboratorRoyalties = async (req: AuthRequest, res: Response) => {
  try {
    const releaseId = parseInt(req.params.release_id as string, 10);
    const release = await findViewableRelease(req.user, releaseId);
    if (!release) {
      return res.status(404).json({ error: 'Release not found' });
    }

    const { songIds, fullAccess } = await getReleaseSongAccess(req.user, releaseId);
    if (!fullAccess && songIds.length === 0) {
      return res.status(403).json({ error: 'Access denied' });
    }

    res.json(await buildSongSplitsResponse(req.user, release, songIds));
  } catch (error) {
    console.error('Get song collaborator royalties error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// PUT /financial/releases/:release_id/song-collaborator-royalties
// Body: { updates: [{ song_id, artist_id, <type>_royalty_percentage (0 to 1), <type>_royalty_type }] }
// All updates are validated first and then saved together, so a bad row changes nothing.
export const updateSongCollaboratorRoyalties = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const releaseId = parseInt(req.params.release_id as string, 10);
    const { updates } = req.body;
    if (!Array.isArray(updates) || updates.length === 0) {
      return res.status(400).json({ error: 'Updates array is required' });
    }

    const release = isNaN(releaseId)
      ? null
      : await Release.findOne({ where: { id: releaseId, brand_id: req.user.brand_id } });
    if (!release) {
      return res.status(404).json({ error: 'Release not found' });
    }

    const { songIds } = await getReleaseSongAccess(req.user, releaseId);
    const collaborators = await SongCollaborator.findAll({ where: { song_id: { [Op.in]: songIds } } });
    const rowByKey = new Map(collaborators.map(c => [`${c.song_id}:${c.artist_id}`, c]));
    const splitsByRow = new Map<SongCollaborator, any>(collaborators.map(c => [c, pickSplitFields(c)]));

    for (const update of updates) {
      const row = rowByKey.get(`${update?.song_id}:${update?.artist_id}`);
      if (!row) {
        return res.status(400).json({ error: 'One or more collaborators are not on a song in this release' });
      }
      const invalid = validateSongSplits([update]);
      if (invalid) {
        return res.status(400).json({ error: invalid });
      }
      splitsByRow.set(row, pickSplitFields(update, row));
    }

    for (const songId of new Set<number>(updates.map((u: any) => Number(u.song_id)))) {
      const songSplits = collaborators.filter(c => c.song_id === songId).map(c => splitsByRow.get(c));
      const invalid = validateSongSplits(songSplits);
      if (invalid) {
        return res.status(400).json({ error: invalid, song_id: songId });
      }
    }

    await sequelize.transaction(async (transaction) => {
      for (const update of updates) {
        const row = rowByKey.get(`${update.song_id}:${update.artist_id}`)!;
        await row.update(splitsByRow.get(row), { transaction });
      }
    });

    res.json(await buildSongSplitsResponse(req.user, release, songIds));
  } catch (error) {
    console.error('Update song collaborator royalties error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// POST /financial/releases/:release_id/song-collaborator-royalties/inherit
// Reset song splits to the release's splits. Body: { song_id } for one song; omit for every song.
export const inheritSongCollaboratorRoyalties = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const releaseId = parseInt(req.params.release_id as string, 10);
    const release = isNaN(releaseId)
      ? null
      : await Release.findOne({ where: { id: releaseId, brand_id: req.user.brand_id } });
    if (!release) {
      return res.status(404).json({ error: 'Release not found' });
    }

    const { songIds } = await getReleaseSongAccess(req.user, releaseId);
    const songId = req.body?.song_id;
    if (songId !== undefined && !songIds.includes(Number(songId))) {
      return res.status(400).json({ error: 'Song is not part of the specified release' });
    }

    const invalid = await inheritSongSplitsFromRelease(releaseId, songId !== undefined ? [Number(songId)] : songIds);
    if (invalid) {
      return res.status(400).json({ error: `Fix the release's splits first. ${invalid}` });
    }
    res.json(await buildSongSplitsResponse(req.user, release, songIds));
  } catch (error) {
    console.error('Inherit song splits error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};
