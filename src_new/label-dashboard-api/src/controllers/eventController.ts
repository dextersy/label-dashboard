import crypto from 'crypto';
import { Request, Response } from 'express';
import { Op, fn, col, literal } from 'sequelize';
import { Event, Ticket, EventReferrer, Brand, Domain, TicketType, WalkInType, WalkInTransactionItem, EventTag, EventAccess, EventBrandCollaboration, EventDay, TicketTypeDay, TicketScanLog } from '../models';
import { resolveEventRole as resolveEventRoleUtil, findEventForUser as findEventForUserUtil } from '../utils/eventAccess';
import { scheduleEventClosePayout, cancelEventClosePayout } from '../schedules/eventClosePayouts';
import { PaymentService } from '../utils/paymentService';
import { sendTicketEmail, sendTicketCancellationEmail, sendPaymentLinkEmail, sendPaymentConfirmationEmail, generateUniqueTicketCode, deleteTicketQRCode, sendTicketRefundEmail } from '../utils/ticketEmailService';
import { getBrandFrontendUrl } from '../utils/brandUtils';
import { calculatePlatformFeeForEventTickets } from '../utils/platformFeeCalculator';
import { getEventDisplayPriceSync } from '../utils/eventPriceUtils';
import { resolveEventCloseTime } from '../utils/eventCloseTime';
import { sendEmail, sendEmailWithInlineImages, loadEmailTemplate, processTemplate } from '../utils/emailService';

// Helper function to add responsive image styling to content
const addResponsiveImageStyling = (content: string): string => {
  // Add responsive styling to images
  return content.replace(
    /<img([^>]*)>/gi, 
    '<img$1 style="max-width: 100%; height: auto; display: block;">'
  );
};
import multer from 'multer';
import path from 'path';
import { uploadToS3, deleteFromS3 } from '../utils/s3Service';

interface AuthRequest extends Request {
  user?: any;
}

const paymentService = new PaymentService();

// ─── Shared helpers ──────────────────────────────────────────────────────────

/** Parse a numeric ID string/number. Returns NaN if invalid. */
const parseId = (value: any): number => parseInt(value as string, 10);

// Extract city from a Google Places address string.
// Addresses are comma-separated; city is the second-to-last component (before country).
// Strip leading zip codes (e.g. "1300 Metro Manila" → "Metro Manila").
const parseCityFromAddress = (address: string | null | undefined): string | null => {
  if (!address || !address.trim()) return null;
  const parts = address.split(',').map(p => p.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  const raw = parts[parts.length - 2];
  return raw.replace(/^\d+\s+/, '').trim() || null;
};

/**
 * Look up an event by ID scoped to the user's brand.
 * Returns the event or null. Pass `include` for eager loads.
 */
const findEventForBrand = async (eventId: number, brandId: number, include?: any[]): Promise<any | null> => {
  return Event.findOne({ where: { id: eventId, brand_id: brandId }, ...(include ? { include } : {}) });
};

const resolveEventRole = resolveEventRoleUtil;
const findEventForUser = findEventForUserUtil;

// Alias used in payout scheduling — days must be eager-loaded on the event
const resolvePayoutCloseTime = resolveEventCloseTime;

/**
 * Verify the user has at least viewer-level access to the event.
 * Returns true if allowed, false and sends 403 if denied.
 */
const requireEventViewAccess = async (req: AuthRequest, res: Response, eventId: number): Promise<boolean> => {
  const role = await resolveEventRole(req, eventId);
  if (role) return true;
  res.status(403).json({ error: 'Access denied for this event' });
  return false;
};

/**
 * Verify the user has manager-level (or owner) access to the event.
 * Returns true if allowed, false and sends 403 if denied.
 */
const requireManagerAccess = async (req: AuthRequest, res: Response, eventId: number): Promise<boolean> => {
  const role = await resolveEventRole(req, eventId);
  if (role === 'owner' || role === 'manager') return true;
  res.status(403).json({ error: 'Manager access required for this operation' });
  return false;
};

/**
 * Parse a field that may arrive as a JSON string (FormData) or already be parsed.
 * Returns the parsed value, or calls res.status(400) and returns null on failure.
 */
const parseJsonField = (value: any, fieldName: string, res: Response): any | null => {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    res.status(400).json({ error: `Invalid ${fieldName} format` });
    return null;
  }
};

/**
 * Normalise the ticket_id / ticket_ids body fields into a number[].
 * Returns the array, or calls res.status(400) and returns null on validation failure.
 */
const parseTicketIds = (body: any, res: Response): number[] | null => {
  const { ticket_id, ticket_ids } = body;
  if (ticket_ids) {
    if (!Array.isArray(ticket_ids) || ticket_ids.length === 0) {
      res.status(400).json({ error: 'Ticket IDs must be a non-empty array' });
      return null;
    }
    const ids = ticket_ids.filter((id: any) => Number.isInteger(id) && id > 0);
    if (ids.length !== ticket_ids.length) {
      res.status(400).json({ error: 'All ticket IDs must be valid positive integers' });
      return null;
    }
    return ids;
  }
  if (ticket_id) {
    if (!Number.isInteger(ticket_id) || ticket_id <= 0) {
      res.status(400).json({ error: 'Ticket ID must be a valid positive integer' });
      return null;
    }
    return [ticket_id];
  }
  res.status(400).json({ error: 'Either ticket_id or ticket_ids is required' });
  return null;
};

// ─────────────────────────────────────────────────────────────────────────────

// Parse boolean from JSON body (boolean) or FormData body ('0'/'1'/'true'/'false')
const parseBool = (val: any, defaultVal: boolean): boolean => {
  if (val === undefined || val === null) return defaultVal;
  if (val === false || val === 'false' || val === '0') return false;
  if (val === true || val === 'true' || val === '1') return true;
  return !!val;
};

// Helper function to generate verification PIN
const generateVerificationPIN = (): string => {
  return crypto.randomInt(100000, 1000000).toString();
};

// Helper function to generate event slug (matches PHP logic)
const generateEventSlug = (title: string): string => {
  return title.replace(/[^A-Z0-9]/gi, '');
};

// Check if a URL slug is already in use within the brand (DB-level check, no Short.io call).
// Matches against stored url_slug values and existing buy_shortlink URLs.
const isSlugInUseInDb = async (slug: string, brandId: number, excludeEventId?: number): Promise<boolean> => {
  const conditions: any = {
    brand_id: brandId,
    [Op.or]: [
      { url_slug: slug },
      { buy_shortlink: { [Op.like]: `%/${slug}` } },
    ],
  };
  if (excludeEventId !== undefined) {
    conditions.id = { [Op.ne]: excludeEventId };
  }
  const existing = await Event.findOne({ where: conditions });
  return !!existing;
};

// Helper function to create Short.io link.
// When strict=true, a 409 conflict throws an error instead of auto-appending numbers.
const createShortLink = async (originalUrl: string, path: string, strict = false): Promise<string> => {
  console.log('createShortLink called with:', { originalUrl, path, strict });
  
  const shortIoDomain = process.env.SHORT_IO_DOMAIN;
  const shortIoKey = process.env.SHORT_IO_KEY;
  
  console.log('Environment variables:', { 
    shortIoDomain: shortIoDomain ? 'configured' : 'missing',
    shortIoKey: shortIoKey ? 'configured' : 'missing'
  });
  
  // If Short.io is not configured, create a fallback short link
  if (!shortIoDomain || !shortIoKey) {
    console.log('Short.io not configured, using fallback URL');
    return originalUrl;
  }

  const maxAttempts = strict ? 1 : 10; // In strict mode, only try once
  let finalPath = path;
  let counter = 1;

  // Try to create the shortlink, handling 409 conflicts by appending numbers (unless strict)
  while (counter <= maxAttempts) {
    try {
      console.log(`Attempting to create shortlink with path: "${finalPath}"`);

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 5000);

      const response = await fetch('https://api.short.io/links', {
        method: 'POST',
        headers: {
          'Authorization': shortIoKey,
          'accept': 'application/json',
          'content-type': 'application/json'
        },
        body: JSON.stringify({
          domain: shortIoDomain,
          originalURL: originalUrl,
          path: finalPath
        }),
        signal: controller.signal
      });

      clearTimeout(timeoutId);

      if (response.ok) {
        const data = await response.json() as { secureShortURL: string };
        console.log('Short.io success:', data.secureShortURL);
        return data.secureShortURL;
      }

      // Check if it's a 409 conflict error (path already exists)
      if (response.status === 409) {
        if (strict) {
          throw new Error('SLUG_IN_USE');
        }
        console.log(`Path "${finalPath}" already exists (409 conflict), trying with number suffix`);
        finalPath = `${path}${counter}`;
        counter++;
        continue;
      }

      // For other errors, throw to fall back to original URL
      const errorText = await response.text();
      console.error('Short.io API error:', response.status, errorText);
      throw new Error(`Short.io API error: ${response.status} - ${errorText}`);

    } catch (error: any) {
      // Re-throw slug-in-use errors — they must propagate to the caller
      if (error.message === 'SLUG_IN_USE') throw error;

      // If it's not a 409 conflict or we've reached max attempts, give up
      if (counter >= maxAttempts || !error.message?.includes('409')) {
        console.error('Failed to create short link, using fallback:', error);
        return originalUrl;
      }

      // For 409 conflicts in catch block, try the next iteration
      console.log(`Conflict detected, trying with number suffix`);
      finalPath = `${path}${counter}`;
      counter++;
    }
  }

  console.warn(`Could not create shortlink after ${maxAttempts} attempts, using fallback URL`);
  return originalUrl;
};


// Helper function to generate verification link
const generateVerificationLink = async (eventId: number, slug: string, brandId: number, strict = false): Promise<string> => {
  const frontendUrl = await getBrandFrontendUrl(brandId);
  const originalUrl = `${frontendUrl}/public/tickets/verify/${eventId}`;
  const path = `Verify${slug}`;
  return await createShortLink(originalUrl, path, strict);
};

// Helper function to generate buy link
const generateBuyLink = async (eventId: number, slug: string, brandId: number, strict = false): Promise<string> => {
  const frontendUrl = await getBrandFrontendUrl(brandId);
  const originalUrl = `${frontendUrl}/public/tickets/buy/${eventId}`;
  const path = slug;
  return await createShortLink(originalUrl, path, strict);
};

// Helper function to process base64 images in HTML and upload to S3
const processImagesInHtml = async (htmlContent: string, eventId: number): Promise<{html: string, stats: {processed: number, skipped: number, reasons: string[]}}> => {
  // Regular expression to find base64 images in HTML
  const base64ImageRegex = /<img[^>]+src="data:image\/([^;]+);base64,([^"]+)"[^>]*>/gi;
  let processedHtml = htmlContent;
  let match;
  
  // Image size limits
  const MAX_IMAGE_SIZE = 5 * 1024 * 1024; // 5MB per image
  const MAX_TOTAL_IMAGES = 10; // Maximum 10 images per email
  let imageCount = 0;
  let processedCount = 0;
  let skippedCount = 0;
  const skipReasons: string[] = [];
  
  while ((match = base64ImageRegex.exec(htmlContent)) !== null) {
    try {
      const [fullMatch, imageType, base64Data] = match;
      
      // Check image count limit
      imageCount++;
      if (imageCount > MAX_TOTAL_IMAGES) {
        skippedCount++;
        skipReasons.push(`Image limit exceeded (max: ${MAX_TOTAL_IMAGES} images)`);
        console.warn(`Email image limit exceeded: skipping image ${imageCount} (max: ${MAX_TOTAL_IMAGES})`);
        continue;
      }
      
      // Validate image type
      const allowedTypes = ['jpeg', 'jpg', 'png', 'gif', 'webp'];
      if (!allowedTypes.includes(imageType.toLowerCase())) {
        skippedCount++;
        skipReasons.push(`Unsupported image type: ${imageType}`);
        console.warn(`Unsupported image type: ${imageType}, skipping image`);
        continue;
      }
      
      // Convert base64 to buffer
      const imageBuffer = Buffer.from(base64Data, 'base64');
      
      // Check image size limit
      if (imageBuffer.length > MAX_IMAGE_SIZE) {
        skippedCount++;
        skipReasons.push(`Image too large: ${(imageBuffer.length / 1024 / 1024).toFixed(2)}MB (max: ${MAX_IMAGE_SIZE / 1024 / 1024}MB)`);
        console.warn(`Image too large: ${(imageBuffer.length / 1024 / 1024).toFixed(2)}MB (max: ${MAX_IMAGE_SIZE / 1024 / 1024}MB), skipping image`);
        continue;
      }
      
      // Generate unique filename
      const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
      const fileName = `email-image-${eventId}-${uniqueSuffix}.${imageType}`;
      
      // Upload to S3
      const result = await uploadToS3({
        Bucket: process.env.S3_BUCKET!,
        Key: fileName,
        Body: imageBuffer,
        ContentType: `image/${imageType}`,
      });
      
      // Replace the base64 src with S3 URL in the HTML
      const newImgTag = fullMatch.replace(/src="data:image\/[^;]+;base64,[^"]+"/, `src="${result.Location}"`);
      processedHtml = processedHtml.replace(fullMatch, newImgTag);
      
      processedCount++;
      console.log(`Successfully uploaded email image: ${fileName} (${(imageBuffer.length / 1024).toFixed(2)}KB)`);
      
    } catch (error) {
      skippedCount++;
      skipReasons.push(`Upload failed: ${error.message}`);
      console.error('Failed to upload email image to S3:', error);
      // Continue processing other images even if one fails
    }
  }
  
  return {
    html: processedHtml,
    stats: {
      processed: processedCount,
      skipped: skippedCount,
      reasons: skipReasons
    }
  };
};


export const getEvents = async (req: AuthRequest, res: Response) => {
  try {
    let whereClause: any = { brand_id: req.user.brand_id };
    // Maps event_id → effective role for non-admin collaborators
    const roleMap = new Map<number, 'viewer' | 'manager'>();

    if (!req.user.is_admin) {
      // Non-admin users: only user-level EventAccess grants access.
      // Brand-level EventBrandCollaboration is admin-only (mirrors findEventForUser priority 3).
      const userAccessRows = await EventAccess.findAll({
        where: { user_id: req.user.id, status: 'Accepted' },
        attributes: ['event_id', 'role'],
      });

      for (const r of userAccessRows) roleMap.set((r as any).event_id, (r as any).role);

      const accessibleIds = [...roleMap.keys()];
      if (accessibleIds.length === 0) {
        return res.json({ events: [] });
      }
      whereClause = { id: accessibleIds };
    } else {
      // Admin: check brand-level collabs to include events from other brands
      const brandAccessRows = await EventBrandCollaboration.findAll({
        where: { brand_id: req.user.brand_id, status: 'Accepted' },
        attributes: ['event_id', 'role'],
      });
      for (const r of brandAccessRows) roleMap.set((r as any).event_id, (r as any).role);

      if (brandAccessRows.length > 0) {
        const collabIds = brandAccessRows.map((r: any) => r.event_id);
        whereClause = { [Op.or]: [{ brand_id: req.user.brand_id }, { id: collabIds }] };
      }
    }

    const events = await Event.findAll({
      where: whereClause,
      include: [
        { model: Brand, as: 'brand' },
        { model: EventTag, as: 'tags', through: { attributes: [] } },
        { model: EventDay, as: 'days', order: [['date_and_time', 'ASC']] }
      ],
      order: [['date_and_time', 'DESC']]
    });

    const eventsWithRole = events.map((e: any) => {
      const eventJson = e.toJSON();
      if (req.user.is_admin && e.brand_id === req.user.brand_id) {
        eventJson.user_role = 'owner';
      } else {
        eventJson.user_role = roleMap.get(e.id) ?? 'viewer';
      }
      return eventJson;
    });

    res.json({ events: eventsWithRole });
  } catch (error) {
    console.error('Get events error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const getEvent = async (req: AuthRequest, res: Response) => {
  try {
    const eventId = parseId(req.params.id);
    if (isNaN(eventId)) return res.status(400).json({ error: 'Invalid event ID' });

    const effectiveRole = await resolveEventRole(req, eventId);
    if (!effectiveRole) return res.status(403).json({ error: 'No access to this event' });
    const eventWhereClause: any = { id: eventId };

    const [event, ticketStatRows] = await Promise.all([
      Event.findOne({
        where: eventWhereClause,
        include: [
          { model: Brand, as: 'brand' },
          { model: EventReferrer, as: 'referrers' },
          { model: TicketType, as: 'ticketTypes', include: [{ model: EventDay, as: 'days', through: { attributes: [] }, order: [['date_and_time', 'ASC']] }] },
          { model: EventTag, as: 'tags', through: { attributes: [] } },
          { model: EventDay, as: 'days', order: [['date_and_time', 'ASC']] }
        ]
      }),
      // Single query to get sold + pending counts for all ticket types at once
      Ticket.findAll({
        attributes: [
          'ticket_type_id',
          [
            fn('SUM', literal(`CASE WHEN status IN ('Payment Confirmed', 'Ticket sent.') THEN number_of_entries ELSE 0 END`)),
            'sold_count'
          ],
          [
            fn('SUM', literal(`CASE WHEN status NOT IN ('Payment Confirmed', 'Ticket sent.') AND status NOT IN ('Canceled', 'Refunded') THEN number_of_entries ELSE 0 END`)),
            'pending_count'
          ],
        ],
        where: {
          event_id: eventId,
          status: { [Op.notIn]: ['Canceled', 'Refunded'] },
        },
        group: ['ticket_type_id'],
        raw: true,
      }),
    ]);

    if (!event) {
      return res.status(404).json({ error: 'Event not found' });
    }

    // Build a lookup map from the aggregated query result
    const statsMap = new Map<number, { sold: number; pending: number }>();
    for (const row of ticketStatRows as any[]) {
      statsMap.set(row.ticket_type_id, {
        sold: parseInt(row.sold_count, 10) || 0,
        pending: parseInt(row.pending_count, 10) || 0,
      });
    }

    // Process ticket types using the pre-aggregated stats
    const processedTicketTypes = ((event as any).ticketTypes ?? []).map((ticketType: any) => {
      const stats = statsMap.get(ticketType.id) ?? { sold: 0, pending: 0 };
      const maxTickets: number = ticketType.max_tickets;
      const remaining = maxTickets === 0 ? null : Math.max(0, maxTickets - stats.sold);
      return {
        ...ticketType.toJSON(),
        sold_tickets: stats.sold,
        pending_tickets: stats.pending,
        remaining_tickets: remaining,
        days: (ticketType as any).days ?? [],
      };
    });

    const eventResponse = {
      ...event.toJSON(),
      ticketTypes: processedTicketTypes,
      user_role: effectiveRole,
    };

    res.json({ event: eventResponse });
  } catch (error) {
    console.error('Get event error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const createEvent = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    console.log('createEvent status field:', req.body.status);

    const {
      title,
      date_and_time,
      venue,
      description,
      ticket_price,
      close_time,
      poster_url,
      rsvp_link,
      verification_pin,
      verification_link,
      supports_gcash,
      supports_qrph,
      supports_card,
      supports_ubp,
      supports_dob,
      supports_maya,
      supports_grabpay,
      max_tickets,
      ticket_naming,
      buy_shortlink,
      slug,
      countdown_display,
      show_tickets_remaining,
      google_place_id,
      venue_address,
      venue_latitude,
      venue_longitude,
      venue_phone,
      venue_website,
      venue_maps_url,
      status,
      ticketTypes,
      event_type,
      ticketing_enabled,
      external_ticket_link,
      listed_on_ticketing,
      tags,
      walk_in_enabled,
      walk_in_supports_cash,
      walk_in_supports_gcash,
      walk_in_supports_card,
      walk_in_max_count,
      walkInTypes,
      days
    } = req.body;

    const parsedTicketTypes = parseJsonField(ticketTypes, 'ticketTypes', res);
    if (ticketTypes !== undefined && parsedTicketTypes === null) return;

    const parsedDays = parseJsonField(days, 'days', res);
    if (days !== undefined && parsedDays === null) return;

    // Parse ticketing_enabled early so we can skip ticket-related validation when disabled
    const isTicketingEnabled = parseBool(ticketing_enabled, true);

    // Validate basic fields
    if (!title || !date_and_time || !venue) {
      return res.status(400).json({
        error: 'Title, date/time, and venue are required'
      });
    }

    // Only validate ticket types when ticketing is enabled
    if (isTicketingEnabled) {
      if (!parsedTicketTypes || !Array.isArray(parsedTicketTypes) || parsedTicketTypes.length === 0) {
        // Fallback to legacy ticket_price approach if ticketTypes not provided
        if (!ticket_price && ticket_price !== 0) {
          return res.status(400).json({
            error: 'At least one ticket type is required'
          });
        }
      } else {
        // Validate ticket types structure
        for (let i = 0; i < parsedTicketTypes.length; i++) {
          const ticketType = parsedTicketTypes[i];
          if (!ticketType.name || ticketType.price === undefined) {
            return res.status(400).json({
              error: `Ticket type ${i + 1}: Name and price are required`
            });
          }
          if (isNaN(parseFloat(ticketType.price)) || parseFloat(ticketType.price) < 0) {
            return res.status(400).json({
              error: `Ticket type ${i + 1}: Invalid price`
            });
          }
        }
      }
    }

    // Handle poster upload if provided
    let finalPosterUrl = poster_url;
    if (req.file) {
      // Generate unique filename for S3
      const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
      const extension = path.extname(req.file.originalname);
      const fileName = `event-poster-${uniqueSuffix}${extension}`;

      try {
        // Upload to S3
        const result = await uploadToS3({
          Bucket: process.env.S3_BUCKET!,
          Key: fileName,
          Body: req.file.buffer,
          ContentType: req.file.mimetype
        });
        finalPosterUrl = result.Location;
      } catch (uploadError) {
        console.error('S3 upload error:', uploadError);
        return res.status(500).json({ error: 'Failed to upload poster image' });
      }
    }

    // Check slug availability in DB before creating the event
    if (slug && slug.trim()) {
      if (await isSlugInUseInDb(slug.trim(), req.user.brand_id)) {
        return res.status(409).json({ error: 'SLUG_IN_USE', message: 'SLUG_IN_USE' });
      }
    }

    // Generate verification PIN and slug
    const eventSlug = (slug && slug.trim()) ? slug.trim() : generateEventSlug(title);
    const generatedPIN = verification_pin || generateVerificationPIN();
    
    // Create event without shortlinks first to get the ID
    const event = await Event.create({
      title,
      date_and_time: new Date(date_and_time),
      venue,
      description,
      ticket_price: ticket_price ?? 0,
      close_time: close_time ? new Date(close_time) : null,
      poster_url: finalPosterUrl,
      rsvp_link,
      verification_pin: generatedPIN,
      verification_link: verification_link || '', // Placeholder, will be updated below
      supports_gcash: supports_gcash !== undefined ? supports_gcash : true,
      supports_qrph: supports_qrph !== undefined ? supports_qrph : true,
      supports_card: supports_card !== undefined ? supports_card : true,
      supports_ubp: supports_ubp !== undefined ? supports_ubp : true,
      supports_dob: supports_dob !== undefined ? supports_dob : true,
      supports_maya: supports_maya !== undefined ? supports_maya : true,
      supports_grabpay: supports_grabpay !== undefined ? supports_grabpay : true,
      max_tickets: max_tickets || 0,
      ticket_naming: ticket_naming || 'Regular',
      buy_shortlink: buy_shortlink || '', // Placeholder, will be updated below
      countdown_display: countdown_display || '1_week',
      show_tickets_remaining: show_tickets_remaining !== undefined ? show_tickets_remaining : true,
      brand_id: req.user.brand_id,
      google_place_id: google_place_id || null,
      venue_address: venue_address || null,
      venue_city: parseCityFromAddress(venue_address),
      venue_latitude: venue_latitude || null,
      venue_longitude: venue_longitude || null,
      venue_phone: venue_phone || null,
      venue_website: venue_website || null,
      venue_maps_url: venue_maps_url || null,
      status: status || 'draft',
      event_type: event_type || null,
      ticketing_enabled: parseBool(ticketing_enabled, true),
      external_ticket_link: external_ticket_link || null,
      listed_on_ticketing: parseBool(listed_on_ticketing, true),
      walk_in_enabled: parseBool(walk_in_enabled, false),
      walk_in_supports_cash: parseBool(walk_in_supports_cash, true),
      walk_in_supports_gcash: parseBool(walk_in_supports_gcash, false),
      walk_in_supports_card: parseBool(walk_in_supports_card, false),
      walk_in_max_count: walk_in_max_count !== undefined ? parseInt(walk_in_max_count) : 0,
      url_slug: slug ? slug.trim() : null,
    });

    // Only generate shortlinks if event is being published
    if (event.status === 'published') {
      const strictMode = !!event.url_slug;
      try {
        const eventSlug = event.url_slug || generateEventSlug(event.title);
        let finalVerificationLink = verification_link;
        let finalBuyLink = buy_shortlink;
        
        // Generate shortlinks if not provided for published events
        if (!verification_link || verification_link.trim() === '') {
          finalVerificationLink = await generateVerificationLink(event.id, eventSlug, req.user.brand_id, strictMode);
        }
        
        if (event.ticketing_enabled && (!buy_shortlink || buy_shortlink.trim() === '')) {
          finalBuyLink = await generateBuyLink(event.id, eventSlug, req.user.brand_id, strictMode);
        }

        // Update event with generated shortlinks
        await event.update({
          verification_link: finalVerificationLink || '',
          buy_shortlink: finalBuyLink || ''
        });
        
        // Refresh event to get updated values
        await event.reload();
      } catch (error: any) {
        console.error('URL generation error:', error);
        if (error.message === 'SLUG_IN_USE') {
          // Clean up the event that was created before the slug conflict was detected
          await event.destroy();
          return res.status(409).json({ error: 'SLUG_IN_USE', message: error.message });
        }
        // Event was created but URL generation failed for other reasons - still return success but log error
        console.warn('Event created but shortlink generation failed:', error.message);
      }
    }

    // Assign tags if provided (supports both `tags` JSON array and `tags[]` FormData array)
    const rawTags = tags ?? req.body['tags[]'];
    if (rawTags !== undefined) {
      const tagIds = Array.isArray(rawTags) ? rawTags.map(Number).filter(Boolean) : [];
      await (event as any).setTags(tagIds);
    }

    // Create EventDays — either from provided `days` array or a single day from date_and_time
    const createdEventDays: EventDay[] = [];
    // Maps _temp_id (client proxy) → actual created event_day.id, for day_ids resolution on ticket types
    const tempIdMap = new Map<number, number>();
    if (parsedDays && Array.isArray(parsedDays) && parsedDays.length > 0) {
      const sortedDays = [...parsedDays].sort((a, b) => new Date(a.date_and_time).getTime() - new Date(b.date_and_time).getTime());
      for (const day of sortedDays) {
        const ed = await EventDay.create({
          event_id: event.id,
          date_and_time: new Date(day.date_and_time),
          label: day.label ? day.label.trim() : null
        });
        createdEventDays.push(ed);
        if (day._temp_id) tempIdMap.set(Number(day._temp_id), ed.id);
      }
      // Keep event.date_and_time in sync with first day
      await event.update({ date_and_time: createdEventDays[0].date_and_time });
    } else {
      const ed = await EventDay.create({
        event_id: event.id,
        date_and_time: new Date(date_and_time),
        label: null
      });
      createdEventDays.push(ed);
    }

    // Create ticket types only when ticketing is enabled
    // When disabled, ticket types are skipped now and can be added when ticketing is later enabled
    if (isTicketingEnabled) {
      if (parsedTicketTypes && Array.isArray(parsedTicketTypes) && parsedTicketTypes.length > 0) {
        // Create provided ticket types, including start_date and end_date
        for (const ticketType of parsedTicketTypes) {
          const createdType = await TicketType.create({
            event_id: event.id,
            name: ticketType.name.trim(),
            price: parseFloat(ticketType.price),
            max_tickets: ticketType.max_tickets !== undefined ? ticketType.max_tickets : 0,
            start_date: ticketType.start_date ? new Date(ticketType.start_date) : null,
            end_date: ticketType.end_date ? new Date(ticketType.end_date) : null,
            disabled: ticketType.disabled !== undefined ? ticketType.disabled : false,
            special_instructions: ticketType.special_instructions ? ticketType.special_instructions.trim() : null,
            special_instructions_for_scanner: ticketType.special_instructions_for_scanner ? ticketType.special_instructions_for_scanner.trim() : null
          });
          // Link to specified days or all event days by default.
          // day_ids may contain _temp_id proxies (for new events) — resolve them first.
          const filteredDayIds: number[] = Array.isArray(ticketType.day_ids)
            ? ticketType.day_ids.map(Number).map((id: number) => tempIdMap.get(id) ?? id).filter((id: number) => createdEventDays.some(d => d.id === id))
            : [];
          const dayIds: number[] = filteredDayIds.length > 0 ? filteredDayIds : createdEventDays.map(d => d.id);
          for (const dayId of dayIds) {
            await TicketTypeDay.create({ ticket_type_id: createdType.id, event_day_id: dayId });
          }
        }
      } else {
        // Create default ticket type using legacy ticket_price and ticket_naming
        const createdType = await TicketType.create({
          event_id: event.id,
          name: ticket_naming || 'Regular',
          price: parseFloat(ticket_price),
          max_tickets: 0,
          start_date: null,
          end_date: null,
          disabled: false
        });
        for (const day of createdEventDays) {
          await TicketTypeDay.create({ ticket_type_id: createdType.id, event_day_id: day.id });
        }
      }
    }

    // Create walk-in types if provided
    const parsedWalkInTypesCreate = parseJsonField(walkInTypes, 'walkInTypes', res) ?? [];
    if (parsedWalkInTypesCreate && Array.isArray(parsedWalkInTypesCreate)) {
      for (const wt of parsedWalkInTypesCreate) {
        await WalkInType.create({
          event_id: event.id,
          name: wt.name?.trim() || '',
          price: wt.price !== undefined ? parseFloat(wt.price) : 0,
          max_slots: wt.max_slots !== undefined ? parseInt(wt.max_slots) : 0
        });
      }
    }

    // Schedule event-close payout if brand has payout_on_event_close enabled (published events only)
    try {
      const brand = await Brand.findByPk(event.brand_id, { attributes: ['id', 'payout_on_event_close'] });
      if (brand?.payout_on_event_close && event.status === 'published') {
        (event as any).days = createdEventDays;
        const closeTime = resolvePayoutCloseTime(event);
        scheduleEventClosePayout(event.id, event.brand_id, closeTime);
      }
    } catch (scheduleErr) {
      console.error('Failed to schedule event-close payout:', scheduleErr);
    }

    res.status(201).json({
      message: 'Event created successfully',
      event
    });
  } catch (error) {
    console.error('Create event error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const updateEvent = async (req: AuthRequest, res: Response) => {
  try {
    const eventId = parseId(req.params.id);
    if (isNaN(eventId)) return res.status(400).json({ error: 'Invalid event ID' });
    
    const {
      title,
      date_and_time,
      venue,
      description,
      ticket_price,
      close_time,
      poster_url,
      rsvp_link,
      verification_pin,
      verification_link,
      supports_gcash,
      supports_qrph,
      supports_card,
      supports_ubp,
      supports_dob,
      supports_maya,
      supports_grabpay,
      max_tickets,
      ticket_naming,
      buy_shortlink,
      slug,
      countdown_display,
      show_tickets_remaining,
      google_place_id,
      venue_address,
      venue_latitude,
      venue_longitude,
      venue_phone,
      venue_website,
      venue_maps_url,
      status,
      ticketTypes,
      walkInTypes,
      walk_in_enabled,
      walk_in_supports_cash,
      walk_in_supports_gcash,
      walk_in_supports_card,
      walk_in_max_count,
      event_type,
      ticketing_enabled,
      external_ticket_link,
      listed_on_ticketing,
      show_attendee_count,
      tags,
      days
    } = req.body;

    const parsedTicketTypes = parseJsonField(ticketTypes, 'ticketTypes', res);
    if (ticketTypes !== undefined && parsedTicketTypes === null) return;

    const parsedDaysUpdate = parseJsonField(days, 'days', res);
    if (days !== undefined && parsedDaysUpdate === null) return;

    const parsedWalkInTypes = parseJsonField(walkInTypes, 'walkInTypes', res);
    if (walkInTypes !== undefined && parsedWalkInTypes === null) return;

    const updateRole = await resolveEventRole(req, eventId);
    if (updateRole !== 'owner' && updateRole !== 'manager') {
      return res.status(403).json({ error: 'Manager access required for this operation' });
    }
    const event = await findEventForUser(req, eventId);
    if (!event) return res.status(404).json({ error: 'Event not found' });

    // Handle poster upload if provided
    let finalPosterUrl = poster_url || event.poster_url;
    if (req.file) {
      // Generate unique filename for S3
      const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
      const extension = path.extname(req.file.originalname);
      const fileName = `event-poster-${eventId}-${uniqueSuffix}${extension}`;

      try {
        // Upload to S3
        const result = await uploadToS3({
          Bucket: process.env.S3_BUCKET!,
          Key: fileName,
          Body: req.file.buffer,
          ContentType: req.file.mimetype
        });
        finalPosterUrl = result.Location;

        // Delete old poster from S3 if it exists
        if (event.poster_url && event.poster_url.startsWith('https://')) {
          try {
            const oldUrl = new URL(event.poster_url);
            const oldKey = oldUrl.pathname.substring(1);

            await deleteFromS3({
              Bucket: process.env.S3_BUCKET!,
              Key: oldKey
            });
          } catch (deleteError) {
            console.error('Error deleting old poster:', deleteError);
          }
        }
      } catch (uploadError) {
        console.error('S3 upload error:', uploadError);
        return res.status(500).json({ error: 'Failed to upload poster image' });
      }
    }

    // Check slug availability in DB before updating.
    // Always check (even when slug is unchanged) to catch pre-existing duplicates in the DB.
    if (slug && slug.trim()) {
      if (await isSlugInUseInDb(slug.trim(), req.user.brand_id, event.id)) {
        return res.status(409).json({ error: 'SLUG_IN_USE', message: 'SLUG_IN_USE' });
      }
    }

    // Handle URL generation if new URLs are being set
    let updatedVerificationLink = verification_link || event.verification_link;
    let updatedBuyLink = buy_shortlink || event.buy_shortlink;

    // Resolve ticketing_enabled after update
    const newTicketingEnabled = ticketing_enabled !== undefined
      ? parseBool(ticketing_enabled, true)
      : event.ticketing_enabled;

    // Only generate shortlinks for published events that are missing them
    const isPublished = (status !== undefined ? status : event.status) === 'published';
    const effectiveSlug = (slug && slug.trim()) || event.url_slug || generateEventSlug(title || event.title);
    const strictMode = !!(slug && slug.trim()) || !!event.url_slug;
    const needsVerificationLink = isPublished && !event.verification_link && !verification_link;
    const needsBuyLink = isPublished && newTicketingEnabled && !event.buy_shortlink && !buy_shortlink;

    if (needsVerificationLink || needsBuyLink) {
      try {
        if (needsVerificationLink) {
          updatedVerificationLink = await generateVerificationLink(event.id, effectiveSlug, req.user.brand_id, strictMode);
        }
        if (needsBuyLink) {
          updatedBuyLink = await generateBuyLink(event.id, effectiveSlug, req.user.brand_id, strictMode);
        }
      } catch (error: any) {
        console.error('URL generation error during update:', error);
        if (error.message === 'SLUG_IN_USE') {
          return res.status(409).json({ error: 'SLUG_IN_USE', message: error.message });
        }
        console.warn('URL generation failed but continuing with event update:', error.message);
        // Don't fail the entire update if shortlink generation fails for other reasons
      }
    }


    await event.update({
      title: title || event.title,
      date_and_time: date_and_time ? new Date(date_and_time) : event.date_and_time,
      venue: venue || event.venue,
      description,
      ticket_price: ticket_price !== undefined ? ticket_price : event.ticket_price,
      close_time: close_time !== undefined ? (close_time === '' ? null : new Date(close_time)) : event.close_time,
      poster_url: finalPosterUrl,
      rsvp_link,
      verification_pin: verification_pin || event.verification_pin,
      verification_link: updatedVerificationLink,
      supports_gcash: supports_gcash !== undefined ? supports_gcash : event.supports_gcash,
      supports_qrph: supports_qrph !== undefined ? supports_qrph : event.supports_qrph,
      supports_card: supports_card !== undefined ? supports_card : event.supports_card,
      supports_ubp: supports_ubp !== undefined ? supports_ubp : event.supports_ubp,
      supports_dob: supports_dob !== undefined ? supports_dob : event.supports_dob,
      supports_maya: supports_maya !== undefined ? supports_maya : event.supports_maya,
      supports_grabpay: supports_grabpay !== undefined ? supports_grabpay : event.supports_grabpay,
      max_tickets: max_tickets !== undefined ? max_tickets : event.max_tickets,
      ticket_naming: ticket_naming || event.ticket_naming,
      buy_shortlink: updatedBuyLink,
      countdown_display: countdown_display !== undefined ? countdown_display : event.countdown_display,
      show_tickets_remaining: show_tickets_remaining !== undefined ? show_tickets_remaining : event.show_tickets_remaining,
      google_place_id: google_place_id !== undefined ? (google_place_id === '' ? null : google_place_id) : event.google_place_id,
      venue_address: venue_address !== undefined ? (venue_address === '' ? null : venue_address) : event.venue_address,
      venue_city: venue_address !== undefined ? parseCityFromAddress(venue_address === '' ? null : venue_address) : event.venue_city,
      venue_latitude: venue_latitude !== undefined ? (venue_latitude === '' ? null : venue_latitude) : event.venue_latitude,
      venue_longitude: venue_longitude !== undefined ? (venue_longitude === '' ? null : venue_longitude) : event.venue_longitude,
      venue_phone: venue_phone !== undefined ? (venue_phone === '' ? null : venue_phone) : event.venue_phone,
      venue_website: venue_website !== undefined ? (venue_website === '' ? null : venue_website) : event.venue_website,
      venue_maps_url: venue_maps_url !== undefined ? (venue_maps_url === '' ? null : venue_maps_url) : event.venue_maps_url,
      status: status !== undefined ? status : event.status,
      event_type: event_type !== undefined ? (event_type === '' ? null : event_type) : event.event_type,
      ticketing_enabled: ticketing_enabled !== undefined ? parseBool(ticketing_enabled, true) : event.ticketing_enabled,
      external_ticket_link: external_ticket_link !== undefined ? (external_ticket_link === '' ? null : external_ticket_link) : event.external_ticket_link,
      listed_on_ticketing: listed_on_ticketing !== undefined ? parseBool(listed_on_ticketing, true) : event.listed_on_ticketing,
      show_attendee_count: show_attendee_count !== undefined ? parseBool(show_attendee_count, true) : event.show_attendee_count,
      walk_in_enabled: walk_in_enabled !== undefined ? walk_in_enabled : event.walk_in_enabled,
      walk_in_supports_cash: walk_in_supports_cash !== undefined ? walk_in_supports_cash : event.walk_in_supports_cash,
      walk_in_supports_gcash: walk_in_supports_gcash !== undefined ? walk_in_supports_gcash : event.walk_in_supports_gcash,
      walk_in_supports_card: walk_in_supports_card !== undefined ? walk_in_supports_card : event.walk_in_supports_card,
      walk_in_max_count: walk_in_max_count !== undefined ? walk_in_max_count : event.walk_in_max_count,
      url_slug: slug !== undefined ? (slug ? slug.trim() : null) : event.url_slug,
    });

    // Update tags if provided (supports both `tags` JSON array and `tags[]` FormData array)
    const rawTagsUpdate = tags ?? req.body['tags[]'];
    if (rawTagsUpdate !== undefined) {
      const tagIds = Array.isArray(rawTagsUpdate) ? rawTagsUpdate.map(Number).filter(Boolean) : [];
      await (event as any).setTags(tagIds);
    }

    // Update ticket types if provided in request
    if (parsedTicketTypes && Array.isArray(parsedTicketTypes)) {
      const requestedIds = parsedTicketTypes.filter(tt => tt.id).map(tt => parseInt(tt.id, 10)).filter(Boolean);
      // Get all ticket types for this event
      const existingTicketTypes = await TicketType.findAll({ where: { event_id: event.id } });
      const existingIds = existingTicketTypes.map(tt => tt.id);

      // Find ticket types to delete (in DB but not in request)
      const idsToDelete = existingIds.filter(id => !requestedIds.includes(id));

      // Only allow deletion if not last ticket type and no tickets exist for that type
      for (const id of idsToDelete) {
        // Check if this is the last ticket type (skip when ticketing is disabled)
        if (newTicketingEnabled && existingIds.length <= 1) {
          return res.status(400).json({ error: 'Cannot delete the last ticket type. Events must have at least one ticket type.' });
        }
        // Check if confirmed/sold tickets exist for this type
        const ticketTypeInstance = existingTicketTypes.find(tt => tt.id === id);
        if (ticketTypeInstance) {
          const soldCount = await ticketTypeInstance.getSoldCount();
          if (soldCount > 0) {
            return res.status(400).json({ error: 'Cannot delete ticket type as there are confirmed tickets associated with it' });
          }
        }
        // Delete ticket type
        const deleted = await TicketType.destroy({ where: { id, event_id: event.id } });
        if (!deleted) {
          return res.status(500).json({ error: `Failed to delete ticket type with id ${id}` });
        }
      }

      // Update or create ticket types
      for (const ticketType of parsedTicketTypes) {
        if (ticketType.id) {
          const updateFields = {
            name: ticketType.name?.trim(),
            price: ticketType.price !== undefined ? parseFloat(ticketType.price) : undefined,
            max_tickets: ticketType.max_tickets !== undefined ? ticketType.max_tickets : undefined,
            start_date: ticketType.start_date ? new Date(ticketType.start_date) : null,
            end_date: ticketType.end_date ? new Date(ticketType.end_date) : null,
            disabled: ticketType.disabled !== undefined ? ticketType.disabled : undefined,
            special_instructions: ticketType.special_instructions !== undefined ? (ticketType.special_instructions ? ticketType.special_instructions.trim() : null) : undefined,
            special_instructions_for_scanner: ticketType.special_instructions_for_scanner !== undefined ? (ticketType.special_instructions_for_scanner ? ticketType.special_instructions_for_scanner.trim() : null) : undefined
          };
          // Remove undefined fields
          Object.keys(updateFields).forEach(key => updateFields[key] === undefined && delete updateFields[key]);
          const [updatedCount] = await TicketType.update(updateFields, { where: { id: ticketType.id, event_id: event.id } });
          if (updatedCount === 0) {
            return res.status(500).json({ error: `Failed to update ticket type with id ${ticketType.id}` });
          }
          // Update day assignments if day_ids provided
          if (Array.isArray(ticketType.day_ids)) {
            const allEventDays = await EventDay.findAll({ where: { event_id: event.id } });
            await TicketTypeDay.destroy({ where: { ticket_type_id: ticketType.id } });
            const filteredUpdatedDayIds: number[] = ticketType.day_ids.map(Number).filter((id: number) => allEventDays.some(d => d.id === id));
            const updatedDayIds: number[] = filteredUpdatedDayIds.length > 0 ? filteredUpdatedDayIds : allEventDays.map((d: any) => d.id);
            for (const dayId of updatedDayIds) {
              await TicketTypeDay.create({ ticket_type_id: ticketType.id, event_day_id: dayId });
            }
          }
        } else {
          // Create new ticket type
          const created = await TicketType.create({
            event_id: event.id,
            name: ticketType.name?.trim() || '',
            price: ticketType.price !== undefined ? parseFloat(ticketType.price) : 0,
            max_tickets: ticketType.max_tickets !== undefined ? ticketType.max_tickets : 0,
            start_date: ticketType.start_date ? new Date(ticketType.start_date) : null,
            end_date: ticketType.end_date ? new Date(ticketType.end_date) : null,
            disabled: ticketType.disabled !== undefined ? ticketType.disabled : false,
            special_instructions: ticketType.special_instructions ? ticketType.special_instructions.trim() : null,
            special_instructions_for_scanner: ticketType.special_instructions_for_scanner ? ticketType.special_instructions_for_scanner.trim() : null
          });
          if (!created) {
            return res.status(500).json({ error: 'Failed to create new ticket type' });
          }
          // Link to specified days or all event days by default
          const allEventDays = await EventDay.findAll({ where: { event_id: event.id } });
          const filteredNewDayIds: number[] = Array.isArray(ticketType.day_ids)
            ? ticketType.day_ids.map(Number).filter((id: number) => allEventDays.some(d => d.id === id))
            : [];
          const newDayIds: number[] = filteredNewDayIds.length > 0 ? filteredNewDayIds : allEventDays.map((d: any) => d.id);
          for (const dayId of newDayIds) {
            await TicketTypeDay.create({ ticket_type_id: created.id, event_day_id: dayId });
          }
        }
      }
    }

    // Update event days if provided in request
    if (parsedDaysUpdate && Array.isArray(parsedDaysUpdate) && parsedDaysUpdate.length > 0) {
      const existingDays = await EventDay.findAll({ where: { event_id: event.id }, order: [['date_and_time', 'ASC']] });
      const existingDayIds = existingDays.map((d: any) => d.id);
      const requestedDayIds = parsedDaysUpdate.filter((d: any) => d.id).map((d: any) => parseInt(d.id, 10)).filter(Boolean);

      // Delete days not present in request (block if any have scan logs or sold tickets that would be orphaned)
      const dayIdsToDelete = existingDayIds.filter((id: number) => !requestedDayIds.includes(id));
      const survivingDayIds = existingDayIds.filter((id: number) => !dayIdsToDelete.includes(id));
      for (const id of dayIdsToDelete) {
        const scanLogCount = await TicketScanLog.count({ where: { event_day_id: id } });
        if (scanLogCount > 0) {
          return res.status(400).json({ error: 'Cannot remove an event day that already has scan activity' });
        }

        // Find ticket types assigned exclusively to this day (not on any surviving day)
        const typesOnThisDay = await TicketTypeDay.findAll({ where: { event_day_id: id } });
        for (const ttd of typesOnThisDay) {
          const alsoOnSurvivingDay = survivingDayIds.length > 0 && await TicketTypeDay.count({
            where: { ticket_type_id: ttd.ticket_type_id, event_day_id: { [Op.in]: survivingDayIds } }
          }) > 0;
          if (!alsoOnSurvivingDay) {
            const soldCount = await Ticket.count({
              where: { ticket_type_id: ttd.ticket_type_id, status: { [Op.in]: ['Payment Confirmed', 'Ticket sent.'] } }
            });
            if (soldCount > 0) {
              const ticketType = await TicketType.findByPk(ttd.ticket_type_id, { attributes: ['name'] });
              const day = existingDays.find((d: any) => d.id === id);
              const dayLabel = day?.label || new Date(day?.date_and_time).toLocaleDateString();
              return res.status(400).json({
                error: `Cannot remove "${dayLabel}" — ticket type "${ticketType?.name}" has sold tickets and is not assigned to any other day.`
              });
            }
          }
        }
      }
      for (const id of dayIdsToDelete) {
        await TicketTypeDay.destroy({ where: { event_day_id: id } });
        await EventDay.destroy({ where: { id, event_id: event.id } });
      }

      // Update or create days
      const updatedDays: EventDay[] = [];
      const sortedDaysUpdate = [...parsedDaysUpdate].sort((a: any, b: any) => new Date(a.date_and_time).getTime() - new Date(b.date_and_time).getTime());
      for (const day of sortedDaysUpdate) {
        if (day.id) {
          const [, rows] = await EventDay.update(
            { date_and_time: new Date(day.date_and_time), label: day.label ? day.label.trim() : null },
            { where: { id: parseInt(day.id, 10), event_id: event.id }, returning: true }
          );
          if (rows && rows[0]) updatedDays.push(rows[0]);
          else {
            const existing = existingDays.find((d: any) => d.id === parseInt(day.id, 10));
            if (existing) updatedDays.push(existing);
          }
        } else {
          const newDay = await EventDay.create({
            event_id: event.id,
            date_and_time: new Date(day.date_and_time),
            label: day.label ? day.label.trim() : null
          });
          updatedDays.push(newDay);
          // Do not auto-assign new days to existing ticket types.
          // Organisers must explicitly set day assignments via the "Valid On" field.
        }
      }

      // Keep event.date_and_time in sync with first day
      if (updatedDays.length > 0) {
        const firstDay = updatedDays.reduce((a, b) => a.date_and_time < b.date_and_time ? a : b);
        await event.update({ date_and_time: firstDay.date_and_time });
      }
    } else if (date_and_time && (!parsedDaysUpdate || parsedDaysUpdate.length === 0)) {
      // If only date_and_time was updated (legacy / single-day path), sync the single EventDay
      const existingDays = await EventDay.findAll({ where: { event_id: event.id } });
      if (existingDays.length === 1) {
        await EventDay.update({ date_and_time: new Date(date_and_time) }, { where: { id: existingDays[0].id } });
      }
    }

    // Update walk-in types if provided in request
    if (parsedWalkInTypes && Array.isArray(parsedWalkInTypes)) {
      const requestedWalkInIds = parsedWalkInTypes.filter((wt: any) => wt.id).map((wt: any) => parseInt(wt.id, 10)).filter(Boolean);
      const existingWalkInTypes = await WalkInType.findAll({ where: { event_id: event.id } });
      const existingWalkInIds = existingWalkInTypes.map((wt: any) => wt.id);

      // Find walk-in types to delete (in DB but not in request)
      const walkInIdsToDelete = existingWalkInIds.filter((id: number) => !requestedWalkInIds.includes(id));

      for (const id of walkInIdsToDelete) {
        // Check if there are transactions using this type
        const transactionCount = await WalkInTransactionItem.count({
          where: { walk_in_type_id: id }
        });
        if (transactionCount > 0) {
          return res.status(400).json({ error: 'Cannot delete walk-in type that has transactions' });
        }
        await WalkInType.destroy({ where: { id, event_id: event.id } });
      }

      // Update or create walk-in types
      for (const walkInType of parsedWalkInTypes) {
        if (walkInType.id) {
          const updateFields: any = {};
          if (walkInType.name !== undefined) updateFields.name = walkInType.name.trim();
          if (walkInType.price !== undefined) updateFields.price = parseFloat(walkInType.price);
          if (walkInType.max_slots !== undefined) updateFields.max_slots = parseInt(walkInType.max_slots);
          await WalkInType.update(updateFields, { where: { id: walkInType.id, event_id: event.id } });
        } else {
          await WalkInType.create({
            event_id: event.id,
            name: walkInType.name?.trim() || '',
            price: walkInType.price !== undefined ? parseFloat(walkInType.price) : 0,
            max_slots: walkInType.max_slots !== undefined ? parseInt(walkInType.max_slots) : 0
          });
        }
      }
    }

    // Reload the event with tickets and tags to return complete data
    const updatedEventWithTickets = await Event.findByPk(event.id, {
      include: [
        {
          model: require('../models').Ticket,
          as: 'tickets',
          attributes: ['id', 'name', 'status', 'number_of_entries']
        },
        { model: EventTag, as: 'tags', through: { attributes: [] } }
      ]
    });

    // Update event-close payout schedule if brand has payout_on_event_close enabled (published events only)
    try {
      const brand = await Brand.findByPk(event.brand_id, { attributes: ['id', 'payout_on_event_close'] });
      if (brand?.payout_on_event_close && event.status === 'published') {
        if (event.close_time || event.date_and_time) {
          (event as any).days = await EventDay.findAll({ where: { event_id: event.id }, attributes: ['date_and_time'], order: [['date_and_time', 'ASC']] });
          const closeTime = resolvePayoutCloseTime(event);
          scheduleEventClosePayout(event.id, event.brand_id, closeTime);
        } else {
          cancelEventClosePayout(event.id);
        }
      } else {
        cancelEventClosePayout(event.id);
      }
    } catch (scheduleErr) {
      console.error('Failed to update event-close payout schedule:', scheduleErr);
    }

    res.json({
      message: 'Event updated successfully',
      event: updatedEventWithTickets
    });
  } catch (error) {
    console.error('Update event error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const setSelectedEvent = async (req: AuthRequest, res: Response) => {
  try {
    const { event_id } = req.body;

    if (!event_id) {
      return res.status(400).json({ error: 'Event ID is required' });
    }

    const eventIdNum = parseId(event_id);
    const event = await findEventForUser(req, eventIdNum);
    if (!event) return res.status(404).json({ error: 'Event not found' });

    res.json({
      message: 'Selected event updated',
      selected_event_id: event_id,
      event: {
        id: event.id,
        title: event.title,
        date_and_time: event.date_and_time
      }
    });
  } catch (error) {
    console.error('Set selected event error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const addTicket = async (req: AuthRequest, res: Response) => {
  try {
    // Check if request body contains an array of tickets or a single ticket
    const isArrayRequest = Array.isArray(req.body) || Array.isArray(req.body.tickets);
    const ticketsData = isArrayRequest 
      ? (Array.isArray(req.body) ? req.body : req.body.tickets)
      : [req.body]; // Wrap single ticket in array

    if (!Array.isArray(ticketsData) || ticketsData.length === 0) {
      return res.status(400).json({ 
        error: 'Ticket data is required' 
      });
    }

    // Validate all tickets first
    for (let i = 0; i < ticketsData.length; i++) {
      const ticket = ticketsData[i];
      const {
        event_id,
        ticket_type_id,
        name,
        email_address,
        contact_number,
        number_of_entries = 1
      } = ticket;

      if (!event_id || !ticket_type_id || !name || !email_address) {
        const errorMsg = ticketsData.length > 1 
          ? `Ticket ${i + 1}: Event ID, ticket type ID, name, and email are required` 
          : 'Event ID, ticket type ID, name, and email are required';
        return res.status(400).json({ error: errorMsg });
      }

      if (!contact_number) {
        const errorMsg = ticketsData.length > 1 
          ? `Ticket ${i + 1}: Contact number is required` 
          : 'Contact number is required';
        return res.status(400).json({ error: errorMsg });
      }
    }

    // Non-admins must have manager access to every event referenced in the request
    if (!req.user.is_admin) {
      const uniqueEventIds = [...new Set(ticketsData.map((t: any) => parseId(t.event_id)).filter((id: number) => !isNaN(id)))];
      for (const eid of uniqueEventIds) {
        if (!await requireManagerAccess(req, res, eid)) return;
      }
    }

    const createdTickets = [];

    // Process each ticket
    for (const ticketData of ticketsData) {
      const {
        event_id,
        ticket_type_id,
        name,
        email_address,
        contact_number,
        number_of_entries = 1,
        referrer_code,
        send_email = true,
        price_per_ticket,
        payment_processing_fee,
        platform_fee,
        ticket_paid = false,
        order_timestamp
      } = ticketData;

      const eventIdNum = parseInt(event_id, 10);
      const ticketTypeIdNum = parseInt(ticket_type_id, 10);

      if (!ticket_type_id || isNaN(ticketTypeIdNum)) {
        const errorMsg = ticketsData.length > 1 
          ? `Ticket ${name}: Ticket type ID is required` 
          : 'Ticket type ID is required';
        return res.status(400).json({ error: errorMsg });
      }

      // Get event details (validate each ticket against its event)
      const event = await Event.findOne({
        where: { 
          id: eventIdNum,
          brand_id: req.user.brand_id
        },
        include: [{ model: Brand, as: 'brand' }]
      });

      if (!event) {
        const errorMsg = ticketsData.length > 1 
          ? `Event not found for ticket: ${name}` 
          : 'Event not found';
        return res.status(404).json({ error: errorMsg });
      }

      // Get and validate ticket type
      const ticketType = await TicketType.findOne({
        where: {
          id: ticketTypeIdNum,
          event_id: eventIdNum
        }
      });

      if (!ticketType) {
        const errorMsg = ticketsData.length > 1 
          ? `Invalid ticket type for ticket: ${name}` 
          : 'Invalid ticket type';
        return res.status(404).json({ error: errorMsg });
      }

      // Check ticket type availability — same logic as the public buy page.
      // Admins always bypass.
      if (!req.user.is_admin) {
        // 1. Check ticket type start_date / end_date
        if (!ticketType.isAvailable()) {
          const errorMsg = ticketsData.length > 1
            ? `Ticket type is not available for ticket: ${name}`
            : 'This ticket type is not currently available';
          return res.status(400).json({ error: errorMsg });
        }

        // 2. For multi-day events, check if any of the ticket type's assigned days
        //    ended more than 8h ago (same rule as the public buy page).
        const eventDaysForCheck = await EventDay.findAll({
          where: { event_id: eventIdNum },
          order: [['date_and_time', 'ASC']]
        });
        if (eventDaysForCheck.length > 1) {
          const ttDayLinks = await TicketTypeDay.findAll({
            where: { ticket_type_id: ticketTypeIdNum }
          });
          if (ttDayLinks.length > 0) {
            const ttDayIds = new Set(ttDayLinks.map((link: any) => link.event_day_id));
            const assignedDays = eventDaysForCheck.filter((d: any) => ttDayIds.has(d.id));
            const now = new Date();
            const isDayExpired = !ticketType.end_date && assignedDays.some((d: any) => {
              const endOfDay = new Date(new Date(d.date_and_time).getTime() + 8 * 60 * 60 * 1000);
              return endOfDay < now;
            });
            if (isDayExpired) {
              const errorMsg = ticketsData.length > 1
                ? `Ticket type is no longer available for ticket: ${name}`
                : 'This ticket type is no longer available';
              return res.status(400).json({ error: errorMsg });
            }
          }
        }
      }

      // Find referrer if code provided
      let referrer = null;
      if (referrer_code) {
        referrer = await EventReferrer.findOne({
          where: { 
            referral_code: referrer_code,
            event_id 
          }
        });
      }

      // Generate unique ticket code for this event
      const ticketCode = await generateUniqueTicketCode(eventIdNum);

      // Use custom price if provided, otherwise use ticket type's price
      const ticketPrice = price_per_ticket !== undefined ? price_per_ticket : ticketType.price;

      // Calculate total amount and processing fee
      const totalAmount = ticketPrice * number_of_entries;
      const processingFee = payment_processing_fee !== undefined ? Number(payment_processing_fee) : 0;

      // Use provided platform fee if available (for transfers), otherwise calculate it
      let platformFeeValue;
      if (platform_fee !== undefined && platform_fee !== null) {
        // Use the provided platform fee (including 0)
        platformFeeValue = Number(platform_fee);
      } else {
        // Calculate platform fee based on brand settings
        const platformFeeCalc = await calculatePlatformFeeForEventTickets(
          event.brand_id,
          ticketPrice,
          number_of_entries,
          processingFee
        );
        // Ensure it's always a number, default to 0 if calculation returns null/undefined
        platformFeeValue = platformFeeCalc.totalPlatformFee ?? 0;
      }

      let paymentLink = null;
      let ticket;

      if (ticket_paid || totalAmount === 0) {
        // No payment required — either marked as paid or complementary (zero price)
        ticket = await Ticket.create({
          event_id: eventIdNum,
          ticket_type_id: ticketTypeIdNum,
          name,
          email_address,
          contact_number,
          number_of_entries,
          ticket_code: ticketCode,
          status: 'Payment Confirmed',
          price_per_ticket: ticketPrice,
          payment_processing_fee: processingFee,
          platform_fee: platformFeeValue,
          referrer_id: referrer?.id || null,
          order_timestamp: order_timestamp ? new Date(order_timestamp) : new Date(),
          date_paid: new Date()
        });
      } else {
        // Create PayMongo payment link for unpaid tickets
        paymentLink = await paymentService.createPaymentLink({
          amount: totalAmount * 100, // Convert to cents
          description: `${event.title} - ${number_of_entries} ${ticketType.name} ${number_of_entries === 1 ? 'ticket' : 'tickets'}`,
          remarks: `Ticket code: ${ticketCode}`
        });

        if (!paymentLink) {
          const errorMsg = ticketsData.length > 1
            ? `Failed to create payment link for ticket: ${name}`
            : 'Failed to create payment link';
          return res.status(500).json({ error: errorMsg });
        }

        ticket = await Ticket.create({
          event_id: eventIdNum,
          ticket_type_id: ticketTypeIdNum,
          name,
          email_address,
          contact_number,
          number_of_entries,
          ticket_code: ticketCode,
          status: 'New',
          payment_link: paymentLink.attributes.checkout_url,
          payment_link_id: paymentLink.id,
          price_per_ticket: ticketPrice,
          payment_processing_fee: processingFee,
          platform_fee: platformFeeValue,
          referrer_id: referrer?.id || null,
          order_timestamp: order_timestamp ? new Date(order_timestamp) : new Date()
        });

        // Send payment link email if requested
        if (send_email) {
          const emailSent = await sendPaymentLinkEmail(
            {
              email_address,
              name,
              ticket_code: ticketCode,
              number_of_entries,
              price_per_ticket: ticketPrice,
              payment_processing_fee: processingFee,
              ticket_type: {
                id: ticketType.id,
                name: ticketType.name
              }
            },
            {
              title: event.title,
              date_and_time: event.date_and_time,
              venue: event.venue
            },
            paymentLink.attributes.checkout_url,
            {
              brand_name: event.brand?.brand_name
            },
            req.user.brand_id
          );

          if (!emailSent) {
            console.warn(`Failed to send payment link email for ticket: ${name}, but ticket was created successfully`);
          }
        }
      }

      createdTickets.push({
        id: ticket.id,
        ticket_code: ticketCode,
        name,
        email_address,
        status: ticket.status,
        payment_link: paymentLink?.attributes?.checkout_url || null,
        total_amount: totalAmount
      });
    }

    // Return appropriate response based on single vs multiple tickets
    if (ticketsData.length === 1) {
      // Single ticket response (backward compatibility)
      res.status(201).json({
        message: 'Ticket created successfully',
        ticket: createdTickets[0]
      });
    } else {
      // Multiple tickets response
      res.status(201).json({
        message: `${createdTickets.length} tickets created successfully`,
        tickets: createdTickets
      });
    }
  } catch (error) {
    console.error('Add ticket error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};


export const getTickets = async (req: AuthRequest, res: Response) => {
  try {
    const { 
      event_id, 
      page = '1', 
      per_page = '20', 
      sort_column, 
      sort_direction = 'desc',
      status_filter,  // Add status filter for specific tab filtering
      ...filters 
    } = req.query;
    
    const eventIdNum = event_id ? parseInt(event_id as string, 10) : undefined;
    const pageNum = parseInt(page as string, 10);
    const perPageNum = Math.min(parseInt(per_page as string, 10), 100); // Max 100 per page
    const offset = (pageNum - 1) * perPageNum;

    // Validate event_id if provided
    if (event_id && (isNaN(eventIdNum!) || eventIdNum! <= 0)) {
      return res.status(400).json({ error: 'Invalid event ID' });
    }

    // Validate pagination parameters
    if (isNaN(pageNum) || pageNum < 1) {
      return res.status(400).json({ error: 'Invalid page number' });
    }

    if (isNaN(perPageNum) || perPageNum < 1) {
      return res.status(400).json({ error: 'Invalid per_page number' });
    }

    const where: any = {};
    if (event_id) {
      const event = await findEventForUser(req, eventIdNum!);
      if (!event) return res.status(404).json({ error: 'Event not found' });
      where.event_id = eventIdNum;
    } else {
      // No specific event requested — restrict to events accessible by this brand
      // (owned events + accepted brand-level collabs) to prevent cross-brand data leaks.
      const ownedEventIds = (await Event.findAll({
        where: { brand_id: req.user.brand_id },
        attributes: ['id'],
      })).map((e: any) => e.id);

      const collabEventIds = (await EventBrandCollaboration.findAll({
        where: { brand_id: req.user.brand_id, status: 'Accepted' },
        attributes: ['event_id'],
      })).map((c: any) => c.event_id);

      const accessibleIds = [...new Set([...ownedEventIds, ...collabEventIds])];
      where.event_id = { [Op.in]: accessibleIds };
    }

    // Apply status filter for specific tabs
    if (status_filter) {
      if (status_filter === 'sent') {
        // For tickets tab - show "Ticket sent." and "Refunded" tickets
        where.status = ['Ticket sent.', 'Refunded'];
      } else if (status_filter === 'pending') {
        // For abandoned orders tab - show "New" and "Payment Confirmed"
        where.status = ['New', 'Payment Confirmed'];
      } else if (typeof status_filter === 'string') {
        where.status = status_filter;
      }
    }

    // Apply search filters
    if (filters.name) {
      where.name = { [Op.like]: `%${filters.name}%` };
    }
    if (filters.email_address) {
      where.email_address = { [Op.like]: `%${filters.email_address}%` };
    }
    if (filters.contact_number) {
      where.contact_number = { [Op.like]: `%${filters.contact_number}%` };
    }
    if (filters.ticket_code) {
      where.ticket_code = { [Op.like]: `%${filters.ticket_code}%` };
    }
    if (filters.status && !status_filter) {
      where.status = filters.status;
    }
    if (filters.number_of_entries) {
      where.number_of_entries = parseInt(filters.number_of_entries as string, 10);
    }

    // Build sorting
    const allowedSortColumns = ['id', 'name', 'email_address', 'contact_number', 'number_of_entries', 'ticket_code', 'status', 'order_timestamp', 'date_paid', 'number_of_claimed_entries'];
    const sortColumn = allowedSortColumns.includes(sort_column as string) ? sort_column as string : 'id';
    const sortDir = ['asc', 'desc'].includes(sort_direction as string) ? sort_direction as string : 'desc';
    
    const order: any = [[sortColumn, sortDir]];

    const { count, rows: tickets } = await Ticket.findAndCountAll({
      where,
      include: [
        { model: Event, as: 'event' },
        { model: EventReferrer, as: 'referrer' },
        {
          model: TicketType, as: 'ticketType',
          include: [{ model: EventDay, as: 'days', attributes: ['id'], through: { attributes: [] } }]
        },
        {
          model: TicketScanLog,
          as: 'scanLogs',
          required: false,
          include: [{ model: EventDay, as: 'eventDay', attributes: ['id', 'date_and_time', 'label'] }]
        }
      ],
      order,
      limit: perPageNum,
      offset: offset,
      distinct: true
    });

    // Build pagination info
    const totalPages = Math.ceil(count / perPageNum);
    const pagination = {
      current_page: pageNum,
      total_pages: totalPages,
      total_count: count,
      per_page: perPageNum,
      has_next: pageNum < totalPages,
      has_prev: pageNum > 1
    };

    res.json({ 
      tickets,
      pagination 
    });
  } catch (error) {
    console.error('Get tickets error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const refreshVerificationPIN = async (req: AuthRequest, res: Response) => {
  try {
    const eventId = parseId(req.params.id);
    if (isNaN(eventId)) return res.status(400).json({ error: 'Invalid event ID' });

    const event = await findEventForUser(req, eventId);
    if (!event) return res.status(404).json({ error: 'Event not found' });

    // Generate new verification PIN
    const newPIN = generateVerificationPIN();
    
    await event.update({
      verification_pin: newPIN
    });

    res.json({
      message: 'Verification PIN refreshed successfully',
      verification_pin: newPIN
    });
  } catch (error) {
    console.error('Refresh verification PIN error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const markTicketPaid = async (req: AuthRequest, res: Response) => {
  try {
    const ticketIds = parseTicketIds(req.body, res);
    if (!ticketIds) return;

    // Find tickets that belong to user's brand and can be marked as paid (New status)
    const tickets = await Ticket.findAll({
      where: { 
        id: ticketIds,
        status: 'New'
      },
      include: [
        { 
          model: Event, 
          as: 'event',
          where: { brand_id: req.user.brand_id },
          include: [{ model: Brand, as: 'brand' }]
        }
      ]
    });

    if (tickets.length === 0) {
      return res.status(404).json({ error: 'No eligible tickets found for marking as paid (only New status tickets can be marked as paid)' });
    }

    if (!req.user.is_admin) {
      for (const eid of [...new Set(tickets.map((t: any) => t.event_id))]) {
        if (!await requireManagerAccess(req, res, eid)) return;
      }
    }

    // Update all tickets to 'Payment Confirmed' status and set platform fee
    for (const ticket of tickets) {
      // Calculate platform fee for this ticket
      const platformFeeCalc = await calculatePlatformFeeForEventTickets(
        ticket.event.brand_id,
        ticket.price_per_ticket || 0,
        ticket.number_of_entries,
        ticket.payment_processing_fee || 0
      );

      // Update individual ticket with platform fee
      await ticket.update({
        status: 'Payment Confirmed',
        platform_fee: platformFeeCalc.totalPlatformFee,
        date_paid: new Date()
      });
    }

    // Send payment confirmation emails
    let emailErrors = 0;
    for (const ticket of tickets) {
      try {
        const emailSent = await sendPaymentConfirmationEmail(
          {
            email_address: ticket.email_address,
            name: ticket.name,
            ticket_code: ticket.ticket_code
          },
          {
            title: ticket.event.title
          },
          {
            brand_name: ticket.event.brand?.brand_name
          },
          req.user.brand_id
        );

        if (!emailSent) {
          emailErrors++;
          console.warn(`Failed to send payment confirmation email for ticket ${ticket.id}`);
        }
      } catch (error) {
        emailErrors++;
        console.error(`Error sending payment confirmation email for ticket ${ticket.id}:`, error);
      }
    }

    const message = tickets.length === 1 
      ? 'Ticket marked as paid successfully'
      : `${tickets.length} tickets marked as paid successfully`;

    res.json({ 
      message: emailErrors > 0 ? `${message} (${emailErrors} email notifications failed)` : message,
      updated_count: tickets.length,
      ticket_ids: tickets.map(t => t.id),
      tickets: tickets.length === 1 ? tickets[0] : tickets
    });
  } catch (error) {
    console.error('Mark ticket paid error:', error);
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

export const getEventReferrers = async (req: AuthRequest, res: Response) => {
  try {
    const { event_id } = req.query;
    const eventIdNum = event_id ? parseId(event_id) : NaN;
    if (!event_id || isNaN(eventIdNum) || eventIdNum <= 0) {
      return res.status(400).json({ error: 'Valid event ID is required' });
    }

    const event = await findEventForUser(req, eventIdNum);
    if (!event) return res.status(404).json({ error: 'Event not found' });

    // Get referrers for this event with sales data
    const referrers = await EventReferrer.findAll({
      where: { event_id: eventIdNum },
      order: [['id', 'ASC']]
    });

    // Calculate sales data for each referrer
    const referrersWithSales = await Promise.all(
      referrers.map(async (referrer) => {
        // Get tickets sold through this referrer
        const tickets = await Ticket.findAll({
          where: { 
            event_id: eventIdNum,
            referrer_id: referrer.id,
            status: ['Payment Confirmed', 'Ticket sent.']
          }
        });

        const ticketsSold = tickets.reduce((sum, ticket) => sum + ticket.number_of_entries, 0);
        const grossAmount = tickets.reduce((sum, ticket) => sum + (ticket.price_per_ticket * ticket.number_of_entries), 0);
        const processingFees = tickets.reduce((sum, ticket) => sum + ticket.payment_processing_fee, 0);
        const netAmount = grossAmount - processingFees;

        return {
          id: referrer.id,
          name: referrer.name,
          referral_code: referrer.referral_code,
          tickets_sold: ticketsSold,
          gross_amount_sold: grossAmount,
          net_amount_sold: netAmount,
          referral_shortlink: referrer.referral_shortlink || ''
        };
      })
    );

    res.json({ referrers: referrersWithSales });
  } catch (error) {
    console.error('Get event referrers error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const createEventReferrer = async (req: AuthRequest, res: Response) => {
  try {
    const { event_id, name, referral_code, slug } = req.body;

    if (!event_id || !name || !referral_code || !slug) {
      return res.status(400).json({
        error: 'Event ID, name, referral code, and slug are required'
      });
    }

    const eventIdNum = parseId(event_id);
    if (!await requireManagerAccess(req, res, eventIdNum)) return;

    const event = await findEventForUser(req, eventIdNum);
    if (!event) return res.status(404).json({ error: 'Event not found' });

    // Check for duplicate referral codes
    const existingReferrer = await EventReferrer.findOne({
      where: { referral_code }
    });

    if (existingReferrer) {
      return res.status(400).json({ error: 'A referrer with this referral code already exists' });
    }

    try {
      // Generate referral shortlink
      const frontendUrl = await getBrandFrontendUrl(req.user.brand_id);
      const originalUrl = `${frontendUrl}/public/tickets/buy/${eventIdNum}?ref=${referral_code}`;
      const referralShortlink = await createShortLink(originalUrl, slug);

      // Create the referrer
      const referrer = await EventReferrer.create({
        event_id: eventIdNum,
        name,
        referral_code,
        referral_shortlink: referralShortlink
      });

      res.status(201).json({
        message: 'Event referrer created successfully',
        referrer: {
          id: referrer.id,
          name: referrer.name,
          referral_code: referrer.referral_code,
          tickets_sold: 0,
          gross_amount_sold: 0,
          net_amount_sold: 0,
          referral_shortlink: referrer.referral_shortlink
        }
      });
    } catch (shortlinkError) {
      console.error('Failed to create referral shortlink:', shortlinkError);
      
      // Create referrer without shortlink
      const referrer = await EventReferrer.create({
        event_id: eventIdNum,
        name,
        referral_code,
        referral_shortlink: ''
      });

      res.status(201).json({
        message: 'Event referrer created successfully (shortlink generation failed)',
        referrer: {
          id: referrer.id,
          name: referrer.name,
          referral_code: referrer.referral_code,
          tickets_sold: 0,
          gross_amount_sold: 0,
          net_amount_sold: 0,
          referral_shortlink: referrer.referral_shortlink
        }
      });
    }
  } catch (error) {
    console.error('Create event referrer error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const updateEventReferrer = async (req: AuthRequest, res: Response) => {
  try {
    const referrerId = parseId(req.params.id);
    if (isNaN(referrerId)) return res.status(400).json({ error: 'Invalid referrer ID' });

    const { name, referral_code } = req.body;

    if (!name || !referral_code) {
      return res.status(400).json({ 
        error: 'Name and referral code are required' 
      });
    }

    // Find the referrer and verify access
    const referrer = await EventReferrer.findOne({
      where: { id: referrerId },
      include: [{
        model: Event,
        as: 'event',
        where: { brand_id: req.user.brand_id }
      }]
    });

    if (!referrer) {
      return res.status(404).json({ error: 'Referrer not found' });
    }

    if (!await requireManagerAccess(req, res, referrer.event_id)) return;

    // Check for duplicate referral codes (excluding current referrer)
    const existingReferrer = await EventReferrer.findOne({
      where: { 
        referral_code,
        id: { [require('sequelize').Op.ne]: referrerId }
      }
    });

    if (existingReferrer) {
      return res.status(400).json({ error: 'A referrer with this referral code already exists' });
    }

    // Update the referrer
    await referrer.update({
      name,
      referral_code
    });

    res.json({
      message: 'Event referrer updated successfully',
      referrer: {
        id: referrer.id,
        name: referrer.name,
        referral_code: referrer.referral_code,
        referral_shortlink: referrer.referral_shortlink
      }
    });
  } catch (error) {
    console.error('Update event referrer error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const deleteEventReferrer = async (req: AuthRequest, res: Response) => {
  try {
    const referrerId = parseId(req.params.id);
    if (isNaN(referrerId)) return res.status(400).json({ error: 'Invalid referrer ID' });

    // Find the referrer and verify access
    const referrer = await EventReferrer.findOne({
      where: { id: referrerId },
      include: [{
        model: Event,
        as: 'event',
        where: { brand_id: req.user.brand_id }
      }]
    });

    if (!referrer) {
      return res.status(404).json({ error: 'Referrer not found' });
    }

    if (!await requireManagerAccess(req, res, referrer.event_id)) return;

    // Check if there are any tickets associated with this referrer
    const ticketCount = await Ticket.count({
      where: { referrer_id: referrerId }
    });

    if (ticketCount > 0) {
      return res.status(400).json({ 
        error: 'Cannot delete referrer as there are tickets associated with it' 
      });
    }

    // Delete the referrer
    await referrer.destroy();

    res.json({
      message: 'Event referrer deleted successfully'
    });
  } catch (error) {
    console.error('Delete event referrer error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const cancelTicket = async (req: AuthRequest, res: Response) => {
  try {
    const ticketIds = parseTicketIds(req.body, res);
    if (!ticketIds) return;

    // Find tickets that belong to user's brand, are not already canceled, and have no claimed entries
    const tickets = await Ticket.findAll({
      where: {
        id: ticketIds,
        status: { [Op.ne]: 'Canceled' },
        number_of_claimed_entries: 0
      },
      include: [
        { 
          model: Event, 
          as: 'event',
          where: { brand_id: req.user.brand_id },
          include: [{ model: Brand, as: 'brand' }]
        }
      ]
    });

    if (tickets.length === 0) {
      return res.status(404).json({ error: 'No eligible tickets found for cancellation (tickets may already be canceled, claimed, or not found)' });
    }

    if (!req.user.is_admin) {
      for (const eid of [...new Set(tickets.map((t: any) => t.event_id))]) {
        if (!await requireManagerAccess(req, res, eid)) return;
      }
    }

    // Update all tickets to 'Canceled' status
    await Ticket.update(
      { status: 'Canceled' },
      { 
        where: { 
          id: tickets.map(t => t.id)
        }
      }
    );

    // Process cancellation emails and QR code deletion for paid/sent tickets
    let emailErrors = 0;
    let qrCodeErrors = 0;
    for (const ticket of tickets) {
      const originalStatus = ticket.status;
      
      // Send cancellation email if ticket was already paid/sent
      if (originalStatus === 'Payment Confirmed' || originalStatus === 'Ticket sent.') {
        try {
          const emailSent = await sendTicketCancellationEmail(
            {
              email_address: ticket.email_address,
              name: ticket.name,
              ticket_code: ticket.ticket_code
            },
            {
              title: ticket.event.title
            },
            {
              brand_name: ticket.event.brand?.brand_name
            },
            req.user.brand_id
          );
          
          if (!emailSent) {
            emailErrors++;
            console.warn(`Failed to send cancellation email for ticket ${ticket.id}`);
          }
        } catch (error) {
          emailErrors++;
          console.error(`Error sending cancellation email for ticket ${ticket.id}:`, error);
        }
        
        // Delete QR code from S3
        try {
          const qrDeleted = await deleteTicketQRCode(ticket.event.id, ticket.ticket_code);
          if (!qrDeleted) {
            qrCodeErrors++;
            console.warn(`Failed to delete QR code from S3 for ticket ${ticket.id}`);
          }
        } catch (error) {
          qrCodeErrors++;
          console.error(`Error deleting QR code for ticket ${ticket.id}:`, error);
        }
      }
    }

    const message = tickets.length === 1 
      ? 'Ticket canceled successfully'
      : `${tickets.length} tickets canceled successfully`;

    let warningMessage = '';
    if (emailErrors > 0 || qrCodeErrors > 0) {
      const warnings = [];
      if (emailErrors > 0) warnings.push(`${emailErrors} cancellation emails failed`);
      if (qrCodeErrors > 0) warnings.push(`${qrCodeErrors} QR code deletions failed`);
      warningMessage = ` (${warnings.join(', ')})`;
    }

    res.json({ 
      message: `${message}${warningMessage}`,
      cancelled_count: tickets.length,
      ticket_ids: tickets.map(t => t.id),
      tickets: tickets.length === 1 ? { id: tickets[0].id, status: 'Canceled' } : tickets.map(t => ({ id: t.id, status: 'Canceled' }))
    });
  } catch (error) {
    console.error('Cancel ticket error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const refundTicket = async (req: AuthRequest, res: Response) => {
  try {
    const { reason } = req.body;
    const ticketIds = parseTicketIds(req.body, res);
    if (!ticketIds) return;

    // Find tickets that belong to user's brand and are eligible for refund
    const tickets = await Ticket.findAll({
      where: {
        id: ticketIds,
        status: { [Op.in]: ['Payment Confirmed', 'Ticket sent.'] },
        number_of_claimed_entries: 0 // Only unclaimed tickets can be refunded
      },
      include: [
        {
          model: Event,
          as: 'event',
          where: { brand_id: req.user.brand_id },
          include: [{ model: Brand, as: 'brand' }]
        },
        { model: TicketType, as: 'ticketType' }
      ]
    });

    if (tickets.length === 0) {
      return res.status(404).json({
        error: 'No eligible tickets found for refund (tickets must be paid, not sent, and not claimed)'
      });
    }

    if (!req.user.is_admin) {
      for (const eid of [...new Set(tickets.map((t: any) => t.event_id))]) {
        if (!await requireManagerAccess(req, res, eid)) return;
      }
    }

    // Process refunds through Paymongo
    const refundResults = [];
    const refundErrors = [];

    for (const ticket of tickets) {
      try {
        await paymentService.refundTicket(ticket.id, reason);
        refundResults.push({
          id: ticket.id,
          status: 'Refunded',
          success: true
        });
        const ticketAny = ticket as any;
        if (ticketAny.email_address) {
          sendTicketRefundEmail(
            {
              email_address: ticketAny.email_address,
              name: ticketAny.name || '',
              ticket_code: ticketAny.ticket_code || '',
              ticket_type: ticketAny.ticketType || null
            },
            { title: ticketAny.event?.title || '' },
            { brand_name: ticketAny.event?.brand?.brand_name },
            ticketAny.event?.brand_id ?? req.user.brand_id
          ).catch((err: any) => console.error('Failed to send refund email:', err));
        }
      } catch (error: any) {
        refundErrors.push({
          id: ticket.id,
          error: error.message || 'Refund failed'
        });
      }
    }

    const successCount = refundResults.length;
    const errorCount = refundErrors.length;

    if (successCount === 0) {
      return res.status(500).json({
        error: 'All refunds failed',
        details: refundErrors
      });
    }

    const message = successCount === 1
      ? 'Ticket refunded successfully'
      : `${successCount} ticket${successCount > 1 ? 's' : ''} refunded successfully`;

    let warningMessage = '';
    if (errorCount > 0) {
      warningMessage = ` (${errorCount} refund${errorCount > 1 ? 's' : ''} failed)`;
    }

    res.json({
      message: `${message}${warningMessage}`,
      refunded_count: successCount,
      failed_count: errorCount,
      refunded_tickets: refundResults,
      failed_refunds: refundErrors.length > 0 ? refundErrors : undefined
    });
  } catch (error) {
    console.error('Refund ticket error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const resendTicket = async (req: AuthRequest, res: Response) => {
  try {
    const ticketIds = parseTicketIds(req.body, res);
    if (!ticketIds) return;

    // Find tickets that can be resent (Payment Confirmed or Ticket sent status)
    const tickets = await Ticket.findAll({
      where: {
        id: ticketIds,
        status: ['Payment Confirmed', 'Ticket sent.']
      },
      include: [
        {
          model: Event,
          as: 'event',
          include: [
            { model: Brand, as: 'brand' },
            { model: EventDay, as: 'days', attributes: ['id', 'date_and_time', 'label'] }
          ]
        },
        {
          model: TicketType,
          as: 'ticketType',
          attributes: ['id', 'name', 'price', 'special_instructions'],
          include: [
            { model: EventDay, as: 'days', attributes: ['id', 'date_and_time', 'label'] }
          ]
        }
      ]
    });

    if (tickets.length === 0) {
      return res.status(404).json({ error: 'No eligible tickets found for resending (only Payment Confirmed and Ticket sent tickets can be resent)' });
    }

    for (const eid of [...new Set(tickets.map((t: any) => t.event_id))]) {
      if (!await requireManagerAccess(req, res, eid)) return;
    }

    let successCount = 0;
    let failedCount = 0;
    const errors: string[] = [];

    // Process each ticket
    for (const ticket of tickets) {
      try {
        // Send ticket email using helper function
        const emailSent = await sendTicketEmail(
          {
            email_address: ticket.email_address,
            name: ticket.name,
            ticket_code: ticket.ticket_code,
            number_of_entries: ticket.number_of_entries,
            audience_user_id: ticket.audience_user_id,
            ticket_type: (ticket as any).ticketType ? {
              id: (ticket as any).ticketType.id,
              name: (ticket as any).ticketType.name,
              special_instructions: (ticket as any).ticketType.special_instructions || null,
              days: (ticket as any).ticketType.days || []
            } : undefined
          },
          {
            id: ticket.event.id,
            title: ticket.event.title,
            date_and_time: ticket.event.date_and_time,
            venue: ticket.event.venue,
            rsvp_link: ticket.event.rsvp_link,
            venue_address: ticket.event.venue_address,
            venue_latitude: ticket.event.venue_latitude,
            venue_longitude: ticket.event.venue_longitude,
            venue_maps_url: ticket.event.venue_maps_url,
            days: (ticket as any).event.days || []
          },
          {
            brand_name: ticket.event.brand?.brand_name,
            brand_color: ticket.event.brand?.brand_color
          },
          req.user.brand_id,
          [],
          !ticket.price_per_ticket || ticket.price_per_ticket <= 0
        );

        if (emailSent) {
          // Update status to "Ticket sent." if it wasn't already
          if (ticket.status !== 'Ticket sent.') {
            await ticket.update({ status: 'Ticket sent.' });
          }
          successCount++;
        } else {
          failedCount++;
          errors.push(`Ticket ${ticket.id}: Failed to send email`);
        }
      } catch (error) {
        console.error(`Failed to resend ticket ${ticket.id}:`, error);
        failedCount++;
        errors.push(`Ticket ${ticket.id}: ${error instanceof Error ? error.message : 'Unknown error'}`);
      }
    }

    if (successCount === 0) {
      return res.status(500).json({ 
        error: 'Failed to send any tickets',
        errors: errors
      });
    }

    const message = tickets.length === 1 
      ? 'Ticket resent successfully'
      : `${successCount} ticket(s) resent successfully${failedCount > 0 ? `, ${failedCount} failed` : ''}`;

    res.json({ 
      message: message,
      success_count: successCount,
      failed_count: failedCount,
      errors: failedCount > 0 ? errors : undefined,
      tickets: tickets.length === 1 ? { id: tickets[0].id, status: 'Ticket sent.' } : tickets.map(t => ({ id: t.id, status: 'Ticket sent.' }))
    });
  } catch (error) {
    console.error('Resend ticket error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const cancelAllUnpaidTickets = async (req: AuthRequest, res: Response) => {
  try {
    const { event_id } = req.body;

    if (!event_id) {
      return res.status(400).json({ error: 'Event ID is required' });
    }

    const eventIdNum = parseId(event_id);
    if (isNaN(eventIdNum) || eventIdNum <= 0) return res.status(400).json({ error: 'Invalid event ID' });

    if (!await requireManagerAccess(req, res, eventIdNum)) return;

    const event = await findEventForUser(req, eventIdNum, [{ model: Brand, as: 'brand' }]);
    if (!event) return res.status(404).json({ error: 'Event not found' });

    // Find all unpaid tickets for this event
    const unpaidTickets = await Ticket.findAll({
      where: {
        event_id: eventIdNum,
        status: 'New'
      }
    });

    if (unpaidTickets.length === 0) {
      return res.json({
        message: 'No unpaid tickets found to cancel',
        canceled_count: 0
      });
    }

    // Update all unpaid tickets to canceled status
    const [updatedCount] = await Ticket.update(
      { status: 'Canceled' },
      {
        where: {
          event_id: eventIdNum,
          status: 'New'
        }
      }
    );

    res.json({
      message: `Successfully canceled ${updatedCount} unpaid ticket(s)`,
      canceled_count: updatedCount,
      event_id: eventIdNum
    });
  } catch (error) {
    console.error('Cancel all unpaid tickets error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const verifyAllPayments = async (req: AuthRequest, res: Response) => {
  try {
    const { event_id } = req.body;

    if (!event_id) {
      return res.status(400).json({ error: 'Event ID is required' });
    }

    const eventIdNum = parseId(event_id);
    if (isNaN(eventIdNum) || eventIdNum <= 0) return res.status(400).json({ error: 'Invalid event ID' });

    if (!await requireManagerAccess(req, res, eventIdNum)) return;

    const event = await findEventForUser(req, eventIdNum);
    if (!event) return res.status(404).json({ error: 'Event not found' });

    // Find all tickets with payment links (similar to PHP logic)
    const ticketsToVerify = await Ticket.findAll({
      where: {
        event_id: eventIdNum,
        status: 'New',
        payment_link_id: { [Op.not]: null }
      }
    });

    if (ticketsToVerify.length === 0) {
      return res.json({
        message: 'No tickets with payment links found to verify',
        verified_count: 0,
        event_id: eventIdNum
      });
    }

    let verifiedCount = 0;
    const verificationResults = [];

    // Process each ticket's payment verification
    for (const ticket of ticketsToVerify) {
      try {
        // Get payment information from PayMongo using the payment_link_id
        const paymentLink = await paymentService.getPaymentLink(ticket.payment_link_id);
        
        if (paymentLink && paymentLink.attributes?.status === 'paid') {
          // Calculate processing fee from payments
          let processingFee = 0;
          if (paymentLink.attributes?.payments) {
            processingFee = paymentLink.attributes.payments.reduce((total: number, payment: any) => {
              return total + ((payment.data?.attributes?.amount - payment.data?.attributes?.net_amount) / 100);
            }, 0);
          }

          // Update ticket payment status
          const success = await paymentService.updateTicketPaymentStatus(ticket.id, processingFee);
          
          if (success) {
            verifiedCount++;
            verificationResults.push({
              ticket_id: ticket.id,
              status: 'verified',
              processing_fee: processingFee
            });
          } else {
            verificationResults.push({
              ticket_id: ticket.id,
              status: 'failed_to_update'
            });
          }
        } else {
          verificationResults.push({
            ticket_id: ticket.id,
            status: 'payment_not_confirmed'
          });
        }
      } catch (error) {
        console.error(`Failed to verify payment for ticket ${ticket.id}:`, error);
        verificationResults.push({
          ticket_id: ticket.id,
          status: 'verification_error',
          error: error.message
        });
      }
    }

    res.json({
      message: `Payment verification completed. ${verifiedCount} out of ${ticketsToVerify.length} tickets were verified`,
      verified_count: verifiedCount,
      total_checked: ticketsToVerify.length,
      event_id: eventIdNum,
      details: verificationResults
    });
  } catch (error) {
    console.error('Verify all payments error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Helper function to prepare branded email HTML
const prepareBrandedEmailHtml = (
  messageContent: string, 
  event: any, 
  includeBanner: boolean, 
  isTestEmail: boolean = false
): string => {
  const brandName = event.brand?.brand_name || 'Label Dashboard';
  
  if (!includeBanner || !event.brand) {
    // For non-branded emails, create a simple wrapper with footer
    const testHeader = isTestEmail ? `
      <div style="text-align: center; margin-bottom: 20px;">
        <small style="color: #666; font-size: 11px; font-style: italic;">Test email</small>
      </div>
    ` : '';
    
    const footer = `
      <div style="border-top: 1px solid #D9D9D9; margin-top: 30px; padding-top: 20px; text-align: center;">
        <div style="font-family: Arial, Helvetica, sans-serif; font-size: 12px; line-height: 1.5; color: #666;">
          This message was sent by ${brandName}. Not sure why you are receiving this? <a href="mailto:support@melt-records.com" style="color: #1595e7; text-decoration: none;">Contact us for help</a>.
        </div>
      </div>
    `;
    
    // Apply responsive image styling to content
    const styledContent = `
      <div style="max-width: 600px; margin: 0 auto; padding: 20px; font-family: Arial, Helvetica, sans-serif; font-size: 14px; line-height: 1.5;">
        <style>
          img {
            max-width: 100% !important;
            height: auto !important;
            display: block;
          }
          @media (max-width: 620px) {
            .email-content {
              font-size: 16px !important;
            }
          }
          @media (max-width: 520px) {
            .email-content {
              font-size: 16px !important;
            }
          }
        </style>
        <div class="email-content">
          ${testHeader}
          ${messageContent}
          ${footer}
        </div>
      </div>
    `;
    
    return styledContent;
  }

  const brandColor = event.brand.brand_color || '#1595e7';
  const brandLogo = event.brand.logo_url || '';
  
  // Use mobile-friendly div-based structure instead of complex table template
  // This matches the structure used for non-branded emails for consistent mobile behavior
  const brandedBanner = `
    <div style="background-color: ${brandColor}; padding: 20px; text-align: center; margin-bottom: 20px;">
      ${brandLogo ? `<img src="${brandLogo}" alt="${event.brand.brand_name}" width="105" style="width: auto; height: auto; max-width: 105px; max-height: 42px; margin-bottom: 10px;">` : ''}
      <h2 style="color: white; margin: 0; font-family: Arial, sans-serif;">${event.title}</h2>
    </div>
  `;
  
  const footer = `
    <div style="border-top: 1px solid #D9D9D9; margin-top: 30px; padding-top: 20px; text-align: center;">
      <div style="font-family: Arial, Helvetica, sans-serif; font-size: 12px; line-height: 1.5; color: #666;">
        This message was sent by ${brandName}. Not sure why you are receiving this? <a href="mailto:support@melt-records.com" style="color: #1595e7; text-decoration: none;">Contact us for help</a>.
      </div>
    </div>
  `;
  
  const testHeader = isTestEmail ? `
    <div style="text-align: center; margin-bottom: 20px;">
      <small style="color: #666; font-size: 11px; font-style: italic;">Test email</small>
    </div>
  ` : '';
  
  // Use the same mobile-friendly structure as non-branded emails
  const styledContent = `
    <div style="max-width: 600px; margin: 0 auto; padding: 20px; font-family: Arial, Helvetica, sans-serif; font-size: 14px; line-height: 1.5;">
      <style>
        img {
          max-width: 100% !important;
          height: auto !important;
          display: block;
        }
        @media (max-width: 620px) {
          .email-content {
            font-size: 16px !important;
          }
        }
        @media (max-width: 520px) {
          .email-content {
            font-size: 16px !important;
          }
        }
      </style>
      <div class="email-content">
        ${testHeader}
        ${brandedBanner}
        ${messageContent}
        ${footer}
      </div>
    </div>
  `;
  
  return styledContent;
};

// Shared function for sending event emails (both regular and test)
const sendEventEmailShared = async (
  recipients: string[],
  subject: string,
  message: string,
  event: any,
  includeBanner: boolean,
  isTestEmail: boolean,
  brandId: number
): Promise<{ successCount: number; failedCount: number }> => {
  // Add responsive image styling to message content
  const styledMessage = addResponsiveImageStyling(message);

  // Prepare branded email HTML using shared helper
  const htmlMessage = prepareBrandedEmailHtml(styledMessage, event, includeBanner, isTestEmail);

  const emailSubject = isTestEmail ? `[TEST] ${subject}` : subject;
  const eventContext = {
    eventTitle: event.title,
    messageContent: message,
    isTestEmail: isTestEmail
  };

  // sendEmailWithInlineImages handles the loop + grouped logging internally
  const result = await sendEmailWithInlineImages(recipients, emailSubject, htmlMessage, brandId, undefined, eventContext);
  return { successCount: result.successCount, failedCount: result.failedCount };
};

export const sendEventEmail = async (req: AuthRequest, res: Response) => {
  try {
    const { event_id, subject, message, include_banner = true } = req.body;

    if (!event_id || !subject || !message) {
      return res.status(400).json({ 
        error: 'Event ID, subject, and message are required' 
      });
    }

    // Additional validation to prevent abuse
    if (subject.length > 500) {
      return res.status(400).json({ 
        error: 'Subject line too long (maximum 500 characters)' 
      });
    }

    if (message.length > 10 * 1024 * 1024) { // 10MB limit for message content
      return res.status(400).json({
        error: 'Message content too large (maximum 10MB)'
      });
    }

    const eventIdNum = parseId(event_id);
    if (isNaN(eventIdNum) || eventIdNum <= 0) return res.status(400).json({ error: 'Invalid event ID' });

    if (!await requireManagerAccess(req, res, eventIdNum)) return;

    const event = await findEventForUser(req, eventIdNum, [{ model: Brand, as: 'brand' }]);
    if (!event) return res.status(404).json({ error: 'Event not found' });

    // Get all confirmed ticket holders (Payment Confirmed or Ticket sent)
    const tickets = await Ticket.findAll({
      where: {
        event_id: eventIdNum,
        status: ['Payment Confirmed', 'Ticket sent.']
      }
    });

    if (tickets.length === 0) {
      return res.json({
        message: 'No confirmed ticket holders found for this event',
        recipients_count: 0,
        success_count: 0,
        failed_count: 0
      });
    }

    // Get unique email addresses from ticket holders
    const uniqueEmails = [...new Set(tickets.map(ticket => ticket.email_address))];
    
    // Use shared email sending function
    const { successCount, failedCount } = await sendEventEmailShared(
      uniqueEmails,
      subject,
      message,
      event,
      include_banner,
      false, // isTestEmail = false
      req.user.brand_id
    );

    res.json({
      message: `Email sending completed. ${successCount} sent successfully, ${failedCount} failed.`,
      recipients_count: uniqueEmails.length,
      success_count: successCount,
      failed_count: failedCount,
      event_title: event.title
    });
  } catch (error) {
    console.error('Send event email error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const sendTestEventEmail = async (req: AuthRequest, res: Response) => {
  try {
    const { event_id, subject, message, emails, include_banner = true } = req.body;

    if (!event_id || !subject || !message || !emails) {
      return res.status(400).json({ 
        error: 'Event ID, subject, message, and emails are required' 
      });
    }

    if (!Array.isArray(emails) || emails.length === 0) {
      return res.status(400).json({ 
        error: 'Emails must be a non-empty array' 
      });
    }

    // Validate email addresses
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    const invalidEmails = emails.filter(email => !emailRegex.test(email));
    if (invalidEmails.length > 0) {
      return res.status(400).json({ 
        error: `Invalid email addresses: ${invalidEmails.join(', ')}` 
      });
    }

    // Additional validation to prevent abuse
    if (subject.length > 500) {
      return res.status(400).json({ 
        error: 'Subject line too long (maximum 500 characters)' 
      });
    }

    if (message.length > 10 * 1024 * 1024) { // 10MB limit for message content
      return res.status(400).json({ 
        error: 'Message content too large (maximum 10MB)' 
      });
    }

    if (emails.length > 10) { // Limit test emails to 10 recipients
      return res.status(400).json({
        error: 'Too many test recipients (maximum 10 allowed)'
      });
    }

    const eventIdNum = parseId(event_id);
    if (isNaN(eventIdNum) || eventIdNum <= 0) return res.status(400).json({ error: 'Invalid event ID' });

    if (!await requireManagerAccess(req, res, eventIdNum)) return;

    const event = await findEventForUser(req, eventIdNum, [{ model: Brand, as: 'brand' }]);
    if (!event) return res.status(404).json({ error: 'Event not found' });

    // Use shared email sending function
    const { successCount, failedCount } = await sendEventEmailShared(
      emails,
      subject,
      message,
      event,
      include_banner,
      true, // isTestEmail = true
      req.user.brand_id
    );

    res.json({
      message: `Test email sending completed. ${successCount} sent successfully, ${failedCount} failed.`,
      recipients_count: emails.length,
      success_count: successCount,
      failed_count: failedCount,
      event_title: event.title
    });
  } catch (error) {
    console.error('Send test event email error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const getEventTicketHoldersCount = async (req: AuthRequest, res: Response) => {
  try {
    const { event_id } = req.query;

    if (!event_id) {
      return res.status(400).json({ error: 'Event ID is required' });
    }

    const eventIdNum = parseId(event_id);
    if (isNaN(eventIdNum) || eventIdNum <= 0) return res.status(400).json({ error: 'Invalid event ID' });

    const event = await findEventForUser(req, eventIdNum);
    if (!event) return res.status(404).json({ error: 'Event not found' });

    // Get confirmed ticket holders count
    const tickets = await Ticket.findAll({
      where: {
        event_id: eventIdNum,
        status: ['Payment Confirmed', 'Ticket sent.']
      },
      attributes: ['email_address']
    });

    // Count unique email addresses
    const uniqueEmails = [...new Set(tickets.map(ticket => ticket.email_address))];
    
    res.json({
      event_id: eventIdNum,
      recipients_count: uniqueEmails.length,
      total_confirmed_tickets: tickets.length
    });
  } catch (error) {
    console.error('Get event ticket holders count error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const getEventTicketSummary = async (req: AuthRequest, res: Response) => {
  try {
    const { event_id } = req.query;

    if (!event_id) {
      return res.status(400).json({ error: 'Event ID is required' });
    }

    const eventIdNum = parseId(event_id);
    if (isNaN(eventIdNum) || eventIdNum <= 0) return res.status(400).json({ error: 'Invalid event ID' });

    const event = await findEventForUser(req, eventIdNum);
    if (!event) return res.status(404).json({ error: 'Event not found' });

    // Get ALL tickets for this event to calculate summary statistics
    const allTickets = await Ticket.findAll({
      where: {
        event_id: eventIdNum
      },
      attributes: [
        'ticket_type_id',
        'status',
        'number_of_entries',
        'number_of_claimed_entries',
        'price_per_ticket',
        'payment_processing_fee',
        'platform_fee'
      ],
      include: [
        {
          model: TicketType,
          as: 'ticketType',
          attributes: ['id', 'name'],
          required: false
        }
      ]
    });

    // Filter confirmed tickets (both Payment Confirmed and Ticket sent) - EXCLUDING Refunded
    const confirmedTickets = allTickets.filter(ticket =>
      ticket.status === 'Ticket sent.' || ticket.status === 'Payment Confirmed'
    );

    // Get refunded tickets (for fee calculations)
    const refundedTickets = allTickets.filter(ticket => ticket.status === 'Refunded');

    // Count only "Ticket sent." tickets for tickets sold (matching PHP logic) - EXCLUDING Refunded
    const totalTicketsSold = allTickets
      .filter(ticket => ticket.status === 'Ticket sent.')
      .reduce((sum, ticket) => sum + ticket.number_of_entries, 0);

    // Count total checked in guests from all confirmed tickets (refunded cannot be checked in)
    const totalCheckedIn = confirmedTickets.reduce((sum, ticket) => sum + (ticket.number_of_claimed_entries || 0), 0);

    // Calculate total revenue from confirmed/sent tickets ONLY (refunded tickets excluded)
    const totalRevenue = confirmedTickets.reduce((sum, ticket) => {
      const price = Number(ticket.price_per_ticket) || 0;
      const entries = Number(ticket.number_of_entries) || 0;
      return sum + (price * entries);
    }, 0);

    // Calculate total processing fees from confirmed/sent tickets AND refunded tickets
    const totalProcessingFee = [...confirmedTickets, ...refundedTickets].reduce((sum, ticket) => {
      return sum + (Number(ticket.payment_processing_fee) || 0);
    }, 0);

    // Calculate total platform fees from confirmed/sent tickets AND refunded tickets
    const platformFee = [...confirmedTickets, ...refundedTickets].reduce((sum, ticket) => {
      return sum + (Number(ticket.platform_fee) || 0);
    }, 0);

    // Grand total after platform fee (only from non-refunded tickets)
    const grandTotal = Number((totalRevenue - platformFee).toFixed(2)) || 0;

    // Net revenue after processing fees (only from non-refunded tickets)
    const netRevenue = Number((totalRevenue - totalProcessingFee).toFixed(2)) || 0;
    
    // Tax calculation (0.5% of net revenue)
    const tax = Number((netRevenue * 0.005).toFixed(2)) || 0;
    
    // Admin grand total after processing fees and tax
    const adminGrandTotal = Number((netRevenue * 0.995).toFixed(2)) || 0;

    // Check-in breakdown by event day
    const eventDays = await EventDay.findAll({ where: { event_id: eventIdNum }, order: [['date_and_time', 'ASC']] });
    let checked_in_by_day: { day_id: number; label: string | null; date: string; count: number; valid_tickets: number }[] = [];
    if (eventDays.length > 1) {
      const eventDayIds = eventDays.map((d: any) => d.id);

      const scanLogs = await TicketScanLog.findAll({
        where: { event_day_id: { [Op.in]: eventDayIds } },
        attributes: ['event_day_id', 'entries_claimed']
      });
      const dayTotals = new Map<number, number>();
      for (const log of scanLogs) {
        dayTotals.set(log.event_day_id, (dayTotals.get(log.event_day_id) || 0) + (log.entries_claimed || 0));
      }

      // Compute valid ticket count per day via TicketTypeDay
      const ticketTypeDays = await TicketTypeDay.findAll({
        where: { event_day_id: { [Op.in]: eventDayIds } },
        attributes: ['ticket_type_id', 'event_day_id']
      });
      // Map: day_id -> Set of valid ticket_type_ids for that day
      const validTypesByDay = new Map<number, Set<number>>();
      for (const ttd of ticketTypeDays) {
        if (!validTypesByDay.has(ttd.event_day_id)) validTypesByDay.set(ttd.event_day_id, new Set());
        validTypesByDay.get(ttd.event_day_id)!.add(ttd.ticket_type_id);
      }
      // Count confirmed ticket entries valid per day
      const sentTickets = allTickets.filter(t => t.status === 'Ticket sent.' || t.status === 'Payment Confirmed');
      const dayValidTickets = new Map<number, number>();
      for (const day of eventDays) {
        const validTypes = validTypesByDay.get((day as any).id);
        const count = sentTickets
          .filter(t => !validTypes || validTypes.size === 0 || validTypes.has(t.ticket_type_id!))
          .reduce((sum, t) => sum + (Number(t.number_of_entries) || 0), 0);
        dayValidTickets.set((day as any).id, count);
      }

      checked_in_by_day = eventDays.map((day: any) => ({
        day_id: day.id,
        label: day.label || null,
        date: day.date_and_time,
        count: dayTotals.get(day.id) || 0,
        valid_tickets: dayValidTickets.get(day.id) || 0
      }));
    }

    // Revenue breakdown by ticket type (confirmed/sent only)
    const revenueByTicketTypeMap = new Map<string, number>();
    for (const ticket of confirmedTickets) {
      const typeName = (ticket as any).ticketType?.name || 'Regular';
      const revenue = (Number(ticket.price_per_ticket) || 0) * (Number(ticket.number_of_entries) || 0);
      revenueByTicketTypeMap.set(typeName, (revenueByTicketTypeMap.get(typeName) || 0) + revenue);
    }
    const by_ticket_type = Array.from(revenueByTicketTypeMap.entries()).map(([name, revenue]) => ({
      name,
      revenue: Number(revenue.toFixed(2))
    }));

    res.json({
      event_id: eventIdNum,
      summary: {
        total_tickets_sold: totalTicketsSold,
        total_checked_in: totalCheckedIn,
        total_revenue: totalRevenue,
        total_processing_fee: totalProcessingFee,
        net_revenue: netRevenue,
        platform_fee: platformFee,
        grand_total: grandTotal,
        tax: tax,
        admin_grand_total: adminGrandTotal,
        by_ticket_type,
        checked_in_by_day: checked_in_by_day.length > 0 ? checked_in_by_day : undefined
      }
    });
  } catch (error) {
    console.error('Get event ticket summary error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const exportEventTicketsCsv = async (req: AuthRequest, res: Response) => {
  try {
    const eventIdNum = parseId(req.query.event_id);
    if (isNaN(eventIdNum)) return res.status(400).json({ error: 'Invalid event ID' });

    const event = await findEventForUser(req, eventIdNum);
    if (!event) return res.status(404).json({ error: 'Event not found' });

    // Get ALL confirmed tickets for this event (no pagination, no filters)
    const tickets = await Ticket.findAll({
      where: {
        event_id: eventIdNum,
        status: 'Ticket sent.' // Only confirmed tickets like the main view
      },
      include: [
        {
          model: Event,
          as: 'event',
          attributes: ['title']
        },
        {
          model: EventReferrer,
          as: 'referrer',
          attributes: ['name'],
          required: false
        },
        {
          model: TicketType,
          as: 'ticketType',
          attributes: ['name', 'special_instructions_for_scanner'],
          required: false
        }
      ],
      order: [['id', 'DESC']]
    });

    // Format tickets for CSV export (matching frontend format)
    const csvData = tickets.map(ticket => ({
      name: ticket.name,
      email_address: ticket.email_address,
      contact_number: ticket.contact_number || '',
      number_of_entries: ticket.number_of_entries,
      ticket_code: ticket.ticket_code,
      ticket_type: ticket.ticketType?.name || '',
      scanner_instructions: ticket.ticketType?.special_instructions_for_scanner || '',
      referrer_name: ticket.referrer?.name || '',
      notes: '' // Empty notes column to match PHP format
    }));

    res.json({
      event_id: eventIdNum,
      event_title: event.title,
      tickets: csvData,
      total_count: tickets.length
    });
  } catch (error) {
    console.error('Export event tickets CSV error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const exportEventPendingTicketsCsv = async (req: AuthRequest, res: Response) => {
  try {
    const eventIdNum = parseId(req.query.event_id);
    if (isNaN(eventIdNum)) return res.status(400).json({ error: 'Invalid event ID' });

    const event = await findEventForUser(req, eventIdNum);
    if (!event) return res.status(404).json({ error: 'Event not found' });

    // Get ALL pending tickets for this event (no pagination, no filters)
    const tickets = await Ticket.findAll({
      where: {
        event_id: eventIdNum,
        status: ['New', 'Payment Confirmed'] // Pending tickets statuses
      },
      include: [
        {
          model: Event,
          as: 'event',
          attributes: ['title']
        },
        {
          model: EventReferrer,
          as: 'referrer',
          attributes: ['name'],
          required: false
        },
        {
          model: TicketType,
          as: 'ticketType',
          attributes: ['name', 'special_instructions_for_scanner'],
          required: false
        }
      ],
      order: [['id', 'DESC']]
    });

    // Format tickets for CSV export (matching frontend format for pending orders)
    const csvData = tickets.map(ticket => ({
      name: ticket.name,
      email_address: ticket.email_address,
      contact_number: ticket.contact_number || '',
      number_of_entries: ticket.number_of_entries,
      ticket_code: '', // Empty ticket code for pending orders
      ticket_type: ticket.ticketType?.name || '',
      scanner_instructions: ticket.ticketType?.special_instructions_for_scanner || '',
      referrer_name: ticket.referrer?.name || '',
      notes: '', // Empty notes column to match PHP format
      status: ticket.status
    }));

    res.json({
      event_id: eventIdNum,
      event_title: event.title,
      tickets: csvData,
      total_count: tickets.length
    });
  } catch (error) {
    console.error('Export event pending tickets CSV error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const publishEvent = async (req: AuthRequest, res: Response) => {
  try {
    const { slug } = req.body;
    const eventId = parseId(req.params.id);
    if (isNaN(eventId)) return res.status(400).json({ error: 'Invalid event ID' });

    const event = await findEventForUser(req, eventId);
    if (!event) return res.status(404).json({ error: 'Event not found' });

    if (!await requireManagerAccess(req, res, eventId)) return;

    if (event.status === 'published') {
      return res.status(400).json({ error: 'Event is already published' });
    }

    // Generate shortlinks when publishing if they don't exist
    let updatedFields: any = { status: 'published' };

    if (!event.verification_link || (event.ticketing_enabled && !event.buy_shortlink)) {
      // Use stored url_slug, then provided slug from request, then auto-generate from title
      const eventSlug = event.url_slug || (slug && slug.trim()) || generateEventSlug(event.title);
      const strictMode = !!(event.url_slug || (slug && slug.trim()));
      console.log('Publishing event with slug:', eventSlug);

      if (!event.verification_link) {
        console.log('Generating verification link...');
        updatedFields.verification_link = await generateVerificationLink(event.id, eventSlug, req.user.brand_id, strictMode);
        console.log('Generated verification link:', updatedFields.verification_link);
      }

      if (event.ticketing_enabled && !event.buy_shortlink) {
        console.log('Generating buy link...');
        updatedFields.buy_shortlink = await generateBuyLink(event.id, eventSlug, req.user.brand_id, strictMode);
        console.log('Generated buy link:', updatedFields.buy_shortlink);
      }
    }

    await event.update(updatedFields);
    await event.reload(); // Reload to get the updated data

    // Reload the event with tickets to return complete data
    const eventWithTickets = await Event.findByPk(event.id, {
      include: [
        {
          model: require('../models').Ticket,
          as: 'tickets',
          attributes: ['id', 'name', 'status', 'number_of_entries']
        }
      ]
    });

    // Schedule event-close payout if brand has payout_on_event_close enabled
    try {
      const brand = await Brand.findByPk(event.brand_id, { attributes: ['id', 'payout_on_event_close'] });
      if (brand?.payout_on_event_close) {
        (event as any).days = await EventDay.findAll({ where: { event_id: event.id }, attributes: ['date_and_time'], order: [['date_and_time', 'ASC']] });
        const closeTime = resolvePayoutCloseTime(event);
        scheduleEventClosePayout(event.id, event.brand_id, closeTime);
      }
    } catch (scheduleErr) {
      console.error('Failed to schedule event-close payout:', scheduleErr);
    }

    res.json({
      message: 'Event published successfully',
      event: eventWithTickets
    });
  } catch (error: any) {
    console.error('Publish event error:', error);
    if (error.message === 'SLUG_IN_USE') {
      return res.status(409).json({ error: 'SLUG_IN_USE', message: error.message });
    }
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const unpublishEvent = async (req: AuthRequest, res: Response) => {
  try {
    const eventId = parseId(req.params.id);
    if (isNaN(eventId)) return res.status(400).json({ error: 'Invalid event ID' });

    const event = await findEventForUser(req, eventId);
    if (!event) return res.status(404).json({ error: 'Event not found' });

    if (!await requireManagerAccess(req, res, eventId)) return;

    if (event.status === 'draft') {
      return res.status(400).json({ error: 'Event is already a draft' });
    }

    // Check if there are any confirmed tickets
    const confirmedTicketsCount = await Ticket.count({
      where: {
        event_id: eventId,
        status: ['Payment Confirmed', 'Ticket sent.']
      }
    });

    if (confirmedTicketsCount > 0) {
      return res.status(400).json({ 
        error: 'Cannot unpublish event with confirmed tickets' 
      });
    }

    await event.update({ status: 'draft' });

    // Reload the event with tickets to return complete data
    const eventWithTickets = await Event.findByPk(event.id, {
      include: [
        {
          model: require('../models').Ticket,
          as: 'tickets',
          attributes: ['id', 'name', 'status', 'number_of_entries']
        }
      ]
    });

    // Cancel any pending payout timer since the event is no longer published
    cancelEventClosePayout(eventId);

    res.json({
      message: 'Event unpublished successfully',
      event: eventWithTickets
    });
  } catch (error) {
    console.error('Unpublish event error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const getPaymentConfig = async (req: AuthRequest, res: Response) => {
  const minCard = process.env.MIN_AMOUNT_CARD ? parseFloat(process.env.MIN_AMOUNT_CARD) : null;
  const minDob  = process.env.MIN_AMOUNT_DOB  ? parseFloat(process.env.MIN_AMOUNT_DOB)  : null;
  res.json({ min_card: minCard, min_dob: minDob });
};

export const getShortlinkDomain = async (req: AuthRequest, res: Response) => {
  const shortlinkDomain = process.env.SHORT_IO_DOMAIN || null;
  res.json({ shortlink_domain: shortlinkDomain });
};

// Helper: determine if countdown should be shown
const shouldShowCountdown = (event: any): boolean => {
  const now = new Date();
  const closeTime = resolveEventCloseTime(event);
  const timeDiff = closeTime.getTime() - now.getTime();
  const daysDiff = Math.ceil(timeDiff / (1000 * 3600 * 24));

  if (timeDiff <= 0) return false;

  switch (event.countdown_display) {
    case 'always': return true;
    case '1_week': return daysDiff <= 7;
    case '3_days': return daysDiff <= 3;
    case '1_day':  return daysDiff <= 1;
    case 'never':
    default:       return false;
  }
};

// Admin-only preview of an event in the public ticket-buy shape (no status filter)
export const getEventPreview = async (req: AuthRequest, res: Response) => {
  try {
    const eventId = parseId(req.params.id);
    if (isNaN(eventId)) return res.status(400).json({ error: 'Invalid event ID' });

    const event = await findEventForUser(req, eventId, [
      { model: Brand, as: 'brand', attributes: ['id', 'brand_name', 'brand_color', 'logo_url'] },
      { model: EventDay, as: 'days', attributes: ['date_and_time'], order: [['date_and_time', 'ASC']] }
    ]);
    if (!event) return res.status(404).json({ error: 'Event not found' });

    // Get enabled ticket types with availability info
    const ticketTypes = await TicketType.findAll({
      where: { event_id: eventId, disabled: false },
      include: [{
        model: Ticket,
        as: 'tickets',
        required: false,
        attributes: ['id']
      }],
      order: [['id', 'ASC']]
    });

    const processedTicketTypes = [];
    for (const ticketType of ticketTypes) {
      const isAvailable = ticketType.isAvailable();
      const isSoldOut = await ticketType.isSoldOut();
      const remainingTickets = await ticketType.getRemainingTickets();
      const soldCount = await ticketType.getSoldCount();

      processedTicketTypes.push({
        id: ticketType.id,
        name: ticketType.name,
        price: ticketType.price,
        is_available: isAvailable,
        is_sold_out: isSoldOut,
        remaining_tickets: remainingTickets,
        sold_count: soldCount,
        special_instructions: ticketType.special_instructions || null
      });
    }

    // Calculate remaining tickets if max_tickets is set
    let remainingTickets = null;
    if (event.max_tickets && event.max_tickets > 0) {
      const totalSold = await Ticket.sum('number_of_entries', {
        where: {
          event_id: eventId,
          status: { [Op.in]: ['Payment Confirmed', 'Ticket sent.'] }
        }
      });
      remainingTickets = event.max_tickets - (totalSold || 0);
    }

    const priceDisplay = getEventDisplayPriceSync(event);

    // Build walk-in info if enabled
    let walkInTypes: any[] | undefined;
    if (event.walk_in_enabled) {
      const witList = await WalkInType.findAll({
        where: { event_id: eventId },
        order: [['id', 'ASC']]
      });
      walkInTypes = [];
      for (const wit of witList) {
        const remainingSlots = await wit.getRemainingSlots();
        walkInTypes.push({
          name: wit.name,
          price: wit.price,
          remaining_slots: remainingSlots
        });
      }
    }

    res.json({
      event: {
        id: event.id,
        title: event.title,
        description: event.description,
        date_and_time: event.date_and_time,
        close_time: event.close_time,
        venue: event.venue,
        poster_url: event.poster_url,
        ticket_price: priceDisplay.amount,
        ticket_price_display: priceDisplay.displayText,
        ticket_naming: event.ticket_naming || 'Regular',
        max_tickets: event.max_tickets,
        remaining_tickets: remainingTickets,
        is_closed: false,
        show_countdown: shouldShowCountdown(event),
        show_tickets_remaining: (event as any).show_tickets_remaining !== undefined ? (event as any).show_tickets_remaining : true,
        supports_card: event.supports_card,
        supports_gcash: event.supports_gcash,
        supports_qrph: event.supports_qrph,
        supports_ubp: event.supports_ubp,
        supports_dob: event.supports_dob,
        supports_maya: event.supports_maya,
        supports_grabpay: event.supports_grabpay,
        buy_shortlink: event.buy_shortlink,
        google_place_id: event.google_place_id,
        venue_address: event.venue_address,
        venue_latitude: event.venue_latitude,
        venue_longitude: event.venue_longitude,
        venue_phone: event.venue_phone,
        venue_website: event.venue_website,
        venue_maps_url: event.venue_maps_url,
        walk_in_enabled: event.walk_in_enabled || false,
        walkInTypes,
        brand: event.brand ? {
          id: event.brand.id,
          name: event.brand.brand_name,
          color: event.brand.brand_color,
          logo_url: event.brand.logo_url
        } : null,
        ticketTypes: processedTicketTypes
      }
    });
  } catch (error) {
    console.error('Get event preview error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const updateEventMemberDiscount = async (req: AuthRequest, res: Response) => {
  try {
    const eventId = parseId(req.params.id);
    if (isNaN(eventId)) return res.status(400).json({ error: 'Invalid event ID' });

    const { member_discount_type, member_discount_amount } = req.body;

    // Validate discount type
    if (member_discount_type !== null && member_discount_type !== undefined) {
      if (!['fixed', 'percent'].includes(member_discount_type)) {
        return res.status(400).json({ error: 'member_discount_type must be "fixed", "percent", or null' });
      }
    }

    // Validate discount amount
    if (member_discount_amount !== null && member_discount_amount !== undefined) {
      const amount = parseFloat(member_discount_amount);
      if (isNaN(amount) || amount < 0) {
        return res.status(400).json({ error: 'member_discount_amount must be a non-negative number' });
      }
    }

    // If type is set, amount must be set (and vice versa)
    const hasType = member_discount_type !== null && member_discount_type !== undefined && member_discount_type !== '';
    const hasAmount = member_discount_amount !== null && member_discount_amount !== undefined;
    if (hasType !== hasAmount) {
      return res.status(400).json({ error: 'member_discount_type and member_discount_amount must both be set or both be null' });
    }

    const event = await Event.findByPk(eventId);
    if (!event) {
      return res.status(404).json({ error: 'Event not found' });
    }

    await event.update({
      member_discount_type: hasType ? member_discount_type : null,
      member_discount_amount: hasAmount ? parseFloat(member_discount_amount) : null,
    });

    return res.json({ event });
  } catch (error) {
    console.error('Update event member discount error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const getRefundableTicketInfo = async (req: AuthRequest, res: Response) => {
  try {
    const eventId = parseId(req.params.id);
    if (isNaN(eventId)) return res.status(400).json({ error: 'Invalid event ID' });

    if (!await requireManagerAccess(req, res, eventId)) return;

    const tickets = await Ticket.findAll({
      attributes: ['price_per_ticket', 'number_of_entries'],
      where: {
        event_id: eventId,
        status: { [Op.in]: ['Payment Confirmed', 'Ticket sent.'] },
        number_of_claimed_entries: 0,
      },
      raw: true,
    });

    const count = tickets.length;
    const amount = (tickets as any[]).reduce(
      (sum: number, t: any) => sum + (parseFloat(t.price_per_ticket) || 0) * (parseInt(t.number_of_entries, 10) || 1),
      0
    );

    res.json({ count, amount });
  } catch (error) {
    console.error('Get refundable ticket info error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const cancelEvent = async (req: AuthRequest, res: Response) => {
  try {
    const eventId = parseId(req.params.id);
    if (isNaN(eventId)) return res.status(400).json({ error: 'Invalid event ID' });

    const { refund_tickets = false, notify_ticket_holders = false, custom_message } = req.body;

    const event = await findEventForUser(req, eventId);
    if (!event) return res.status(404).json({ error: 'Event not found' });

    if (!await requireManagerAccess(req, res, eventId)) return;

    if (event.status === 'canceled') {
      return res.status(400).json({ error: 'Event is already canceled' });
    }

    // Block if any ticket has been scanned/claimed
    const claimedTickets = await Ticket.findAll({
      where: {
        event_id: eventId,
        number_of_claimed_entries: { [Op.gt]: 0 }
      }
    });

    if (claimedTickets.length > 0) {
      return res.status(400).json({
        error: `Cannot cancel: ${claimedTickets.length} ticket(s) have been scanned/claimed`
      });
    }

    // Find refundable tickets
    const refundableTickets = await Ticket.findAll({
      where: {
        event_id: eventId,
        status: { [Op.in]: ['Payment Confirmed', 'Ticket sent.'] }
      }
    });

    let refunded_count = 0;
    let failed_count = 0;

    const cancelEventBrand = refund_tickets ? await Brand.findByPk(event.brand_id) : null;
    const failed_tickets: Array<{
      ticket_id: number;
      ticket_code: string;
      buyer_name: string;
      email: string;
      amount: number;
      entries: number;
      error: string;
    }> = [];

    let manual_count = 0;
    // Track per-email refund outcome for personalized notification emails
    const emailRefundOutcome = new Map<string, 'refunded' | 'failed' | 'manual'>();
    if (refund_tickets && refundableTickets.length > 0) {
      for (const ticket of refundableTickets) {
        const ticketEmail = (ticket as any).email_address;
        // Manually marked tickets have no payment_id — skip PayMongo refund
        if (!(ticket as any).payment_id && !(ticket as any).payment_link_id && !(ticket as any).checkout_key) {
          manual_count++;
          if (ticketEmail && !emailRefundOutcome.has(ticketEmail)) emailRefundOutcome.set(ticketEmail, 'manual');
          continue;
        }
        try {
          const success = await paymentService.refundTicket(ticket.id, 'Event canceled');
          if (success) {
            refunded_count++;
            if (ticketEmail) emailRefundOutcome.set(ticketEmail, 'refunded');
            const tAny = ticket as any;
            if (ticketEmail) {
              sendTicketRefundEmail(
                {
                  email_address: ticketEmail,
                  name: tAny.name || '',
                  ticket_code: tAny.ticket_code || '',
                  ticket_type: null
                },
                { title: event.title },
                { brand_name: (cancelEventBrand as any)?.brand_name },
                event.brand_id
              ).catch((err: any) => console.error('Failed to send refund email:', err));
            }
          } else {
            failed_count++;
            if (ticketEmail && !emailRefundOutcome.has(ticketEmail)) emailRefundOutcome.set(ticketEmail, 'failed');
            failed_tickets.push({
              ticket_id: ticket.id,
              ticket_code: (ticket as any).ticket_code || '',
              buyer_name: (ticket as any).name || '',
              email: ticketEmail || '',
              amount: (ticket as any).price_per_ticket || 0,
              entries: (ticket as any).number_of_entries || 0,
              error: 'Refund returned false'
            });
          }
        } catch (err: any) {
          failed_count++;
          if (ticketEmail && !emailRefundOutcome.has(ticketEmail)) emailRefundOutcome.set(ticketEmail, 'failed');
          failed_tickets.push({
            ticket_id: ticket.id,
            ticket_code: (ticket as any).ticket_code || '',
            buyer_name: (ticket as any).name || '',
            email: ticketEmail || '',
            amount: (ticket as any).price_per_ticket || 0,
            entries: (ticket as any).number_of_entries || 0,
            error: err?.message || 'Unknown error'
          });
        }
      }
    }

    if (notify_ticket_holders && refundableTickets.length > 0) {
      // Deduplicate by email
      const seenEmails = new Set<string>();
      const recipients: Array<{ email: string; name: string }> = [];

      for (const ticket of refundableTickets) {
        const email = (ticket as any).email_address;
        const name = (ticket as any).name;
        if (email && !seenEmails.has(email)) {
          seenEmails.add(email);
          recipients.push({ email, name });
        }
      }

      // Load brand for styled email
      const brand = await Brand.findByPk(event.brand_id);
      const brandColor = (brand as any)?.brand_color || '#1595e7';
      const brandName = (brand as any)?.brand_name || '';
      const logoUrl = (brand as any)?.logo_url || '';
      const brandLogoHtml = logoUrl
        ? `<img src="${logoUrl}" alt="${brandName}" width="105" style="width: auto; height: auto; max-width: 105px; max-height: 42px; margin-bottom: 12px; display: block; margin-left: auto; margin-right: auto;">`
        : '';

      const eventDate = new Date(event.date_and_time).toLocaleDateString('en-PH', {
        weekday: 'long', year: 'numeric', month: 'long', day: 'numeric'
      });

      const defaultMessage = `<p>Dear Ticket Holder,</p><p>We're sorry to inform you that <strong>${event.title}</strong> scheduled on <strong>${eventDate}</strong>${event.venue ? ` at <strong>${event.venue}</strong>` : ''} has been <strong>canceled</strong>.</p><p>We apologize for any inconvenience this may have caused.</p>`;

      const messageContent = (custom_message && custom_message.trim())
        ? custom_message
        : defaultMessage;

      const emailTemplate = loadEmailTemplate('event_canceled_email');

      const buildRefundNotice = (outcome: 'refunded' | 'failed' | 'manual' | undefined): string => {
        const noticeStyle = 'font-family: Arial, Helvetica, sans-serif; font-size: 13px; line-height: 1.5;';
        if (outcome === 'refunded') {
          return `<table width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation" style="margin-top: 20px;">
            <tr>
              <td style="background-color: #fef9c3; border: 1px solid #fde047; border-radius: 6px; padding: 14px 16px;">
                <div class="pc-font-alt" style="${noticeStyle} color: #713f12;">
                  A refund for your ticket(s) has been initiated and will be returned to your original payment method within a few business days. Note that platform fees are non-refundable.
                </div>
              </td>
            </tr>
          </table>`;
        } else if (outcome === 'failed' || outcome === 'manual') {
          return `<table width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation" style="margin-top: 20px;">
            <tr>
              <td style="background-color: #f3f4f6; border: 1px solid #d1d5db; border-radius: 6px; padding: 14px 16px;">
                <div class="pc-font-alt" style="${noticeStyle} color: #374151;">
                  The event organizer will be in touch with you regarding refunds &amp; other concerns.
                </div>
              </td>
            </tr>
          </table>`;
        }
        return '';
      };

      for (const recipient of recipients) {
        const subject = `"${event.title}" has been canceled`;
        const personalizedMessage = messageContent.replace(/Dear Ticket Holder/g, `Dear ${recipient.name || 'Ticket Holder'}`);
        const outcome = refund_tickets ? (emailRefundOutcome.get(recipient.email) ?? 'failed') : undefined;
        const refundNoticeHtml = buildRefundNotice(outcome);

        const htmlBody = processTemplate(emailTemplate, {
          EVENT_TITLE: event.title,
          BRAND_COLOR: brandColor,
          BRAND_NAME: brandName,
          BRAND_LOGO: brandLogoHtml,
          MESSAGE_CONTENT: personalizedMessage,
          REFUND_NOTICE: refundNoticeHtml,
        });

        try {
          await sendEmail([recipient.email], subject, htmlBody, event.brand_id);
        } catch (err) {
          console.error(`Failed to send cancellation email to ${recipient.email}:`, err);
        }
      }
    }

    // Mark event as canceled
    await event.update({ status: 'canceled' });

    return res.json({
      success: true,
      refunded_count,
      failed_count,
      manual_count,
      failed_tickets
    });
  } catch (error) {
    console.error('Cancel event error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};
