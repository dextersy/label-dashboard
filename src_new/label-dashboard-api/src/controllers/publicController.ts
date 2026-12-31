import { Request, Response } from 'express';
import { Ticket, Event, EventReferrer, Brand, User, Domain, Artist, ArtistAccess, Release, ArtistImage, TicketType, Song, Fundraiser, Donation, ReleaseSong, WalkInType, WalkInTransaction, WalkInTransactionItem, EventTag, AudienceUser, EventLike, AudienceFollow, AudienceConnection, EventBrandCollaboration, EventDay } from '../models';
import { generateSecureToken } from '../utils/tokenUtils';
import { claimTicketsByEmailInternal } from './audienceAuthController';
import { sequelize } from '../config/database';
import { PaymentService } from '../utils/paymentService';
import { generateUniqueTicketCode, sendTicketEmail } from '../utils/ticketEmailService';
import { getBrandFrontendUrl } from '../utils/brandUtils';
import { sendEmail, sendArtistRegistrationNotification, sendTicketAdminNotification } from '../utils/emailService';
import { getBrandAdminUserIds, createNotificationsForUsers } from '../utils/notificationService';
import { getEventDisplayPriceSync } from '../utils/eventPriceUtils';
import { resolveEventCloseTime } from '../utils/eventCloseTime';
import { getRecommendedEventsForEvent } from '../utils/eventRecommendations';
import { Op, fn, col, literal } from 'sequelize';
import jwt from 'jsonwebtoken';
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import { headS3Object, getS3ObjectStream, getS3PublicUrl } from '../utils/s3Service';
import { getRequestDomain } from '../utils/requestUtils';
import { getLockedArtistIds } from '../utils/artistUtils';
import { awardTicketPoints, awardSharePoints } from '../utils/audiencePoints';
import type { ZipArchive as ZipArchiveType } from 'archiver';
const getZipArchive = async (opts: ConstructorParameters<typeof ZipArchiveType>[0]): Promise<ZipArchiveType> => {
  const { ZipArchive } = await import('archiver');
  return new ZipArchive(opts);
};
import path from 'path';

const paymentService = new PaymentService();

// Optionally extract audience user ID from Authorization header (no error if missing/invalid)
const getOptionalAudienceUserId = (req: Request): number | null => {
  try {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];
    if (!token || token === 'null' || token === 'undefined') return null;
    if (!process.env.JWT_SECRET) return null;
    const decoded = jwt.verify(token, process.env.JWT_SECRET) as any;
    if (decoded.type !== 'audience' || !decoded.audienceUserId) return null;
    return decoded.audienceUserId as number;
  } catch {
    return null;
  }
};

// Helper function to determine if countdown should be shown for an event
const shouldShowCountdown = (event: any): boolean => {
  const now = new Date();
  const closeTime = resolveEventCloseTime(event);
  const timeDiff = closeTime.getTime() - now.getTime();
  const daysDiff = Math.ceil(timeDiff / (1000 * 3600 * 24));

  // Don't show countdown if ticket sales have already closed
  if (timeDiff <= 0) {
    return false;
  }

  switch (event.countdown_display) {
    case 'always':
      return true;
    case '1_week':
      return daysDiff <= 7;
    case '3_days':
      return daysDiff <= 3;
    case '1_day':
      return daysDiff <= 1;
    case 'never':
    default:
      return false;
  }
};

// Helper function to set ticket access cookie
const setTicketAccessCookie = (res: Response, ticketId: number, eventId: number): void => {
  if (!process.env.JWT_SECRET) {
    console.error('JWT_SECRET not configured, skipping cookie');
    return;
  }

  const token = jwt.sign(
    { ticketId, eventId },
    process.env.JWT_SECRET,
    { expiresIn: '1h' } // Cookie expires in 1 hour
  );

  res.cookie('ticket_access_token', token, {
    httpOnly: true,  // Prevents JavaScript access (XSS protection)
    secure: true, // Required for sameSite=none (browser enforced, regardless of actual protocol)
    sameSite: 'none', // Allow cross-origin cookies (frontend and backend on different ports)
    maxAge: 3600000  // 1 hour in milliseconds
  });
};

// Helper function to get total tickets sold for an event
const getTotalTicketsSold = async (eventId: number): Promise<number> => {
  const result = await Ticket.sum('number_of_entries', {
    where: {
      event_id: eventId,
      status: {
        [Op.in]: ['Payment Confirmed', 'Ticket sent.']
      }
    }
  });
  return result || 0;
};

// Get event details for public ticket purchasing
export const getEventForPublic = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const eventId = parseInt(id as string, 10);

    if (isNaN(eventId)) {
      return res.status(400).json({ error: 'Invalid event ID' });
    }

    const event = await Event.findOne({
      where: {
        id: eventId,
        status: { [Op.in]: ['published', 'canceled'] },
      },
      include: [
        {
          model: Brand,
          as: 'brand',
          attributes: ['id', 'brand_name', 'brand_color', 'logo_url'],
          include: [{ model: Domain, as: 'domains', required: false, attributes: ['domain_name', 'is_primary'] }]
        },
        {
          model: EventTag,
          as: 'tags',
          through: { attributes: [] },
          attributes: ['id', 'name', 'is_custom']
        }
      ]
    });

    if (!event) {
      return res.status(404).json({ error: 'Event not found' });
    }

    // Get event days
    const eventDays = await EventDay.findAll({
      where: { event_id: eventId },
      order: [['date_and_time', 'ASC']],
      attributes: ['id', 'date_and_time', 'label']
    });

    // Attach days to event so resolveEventCloseTime can derive the close time
    (event as any).days = eventDays;

    // Get ticket types with their valid days, plus sold counts in one aggregation query
    const [ticketTypes, ticketSoldAgg] = await Promise.all([
      TicketType.findAll({
        where: { event_id: eventId, disabled: false },
        include: [
          { model: EventDay, as: 'days', through: { attributes: [] }, attributes: ['id', 'date_and_time', 'label'] }
        ],
        order: [['id', 'ASC']]
      }),
      Ticket.findAll({
        attributes: [
          'ticket_type_id',
          [fn('SUM', col('number_of_entries')), 'sold_count']
        ],
        where: {
          event_id: eventId,
          status: { [Op.in]: ['Payment Confirmed', 'Ticket sent.'] }
        },
        group: ['ticket_type_id'],
        raw: true
      }) as unknown as Promise<{ ticket_type_id: number; sold_count: string }[]>
    ]);

    // Build lookup: ticket_type_id -> sold count
    const soldByType = new Map<number, number>();
    let totalSoldFromAgg = 0;
    for (const row of ticketSoldAgg) {
      const count = parseInt(row.sold_count, 10) || 0;
      soldByType.set(row.ticket_type_id, count);
      totalSoldFromAgg += count;
    }

    const now = new Date();
    const processedTicketTypes = ticketTypes.map((ticketType) => {
      const soldCount = soldByType.get(ticketType.id) ?? 0;
      const isSoldOut = ticketType.max_tickets > 0 && soldCount >= ticketType.max_tickets;
      const remainingTickets = ticketType.max_tickets > 0 ? Math.max(0, ticketType.max_tickets - soldCount) : null;
      const isAvailable = ticketType.isAvailable();
      const ttDays: any[] = (ticketType as any).days || [];
      const isDayExpired = eventDays.length > 1 && ttDays.length > 0 && !ticketType.end_date && ttDays.some((d: any) => {
        const endOfDay = new Date(new Date(d.date_and_time).getTime() + 8 * 60 * 60 * 1000);
        return endOfDay < now;
      });
      return {
        id: ticketType.id,
        name: ticketType.name,
        price: ticketType.price,
        is_available: isAvailable && !isDayExpired,
        is_sold_out: isSoldOut,
        remaining_tickets: remainingTickets,
        sold_count: soldCount,
        special_instructions: ticketType.special_instructions || null,
        days: ttDays.map((d: any) => ({ id: d.id, date_and_time: d.date_and_time, label: d.label || null }))
      };
    });

    // Check if event is closed due to time.
    // For multiday events without an explicit close_time, fall back to 8h after the last day's
    // start time so ticket sales remain open through the final day (timezone-agnostic).
    // For single-day events (or explicit close_time), use close_time / date_and_time as before.
    let fallbackCloseTime: Date;
    if (!event.close_time && eventDays.length > 1) {
      fallbackCloseTime = new Date(new Date((eventDays[eventDays.length - 1] as any).date_and_time).getTime() + 8 * 60 * 60 * 1000);
    } else {
      fallbackCloseTime = event.close_time ? new Date(event.close_time) : new Date(event.date_and_time);
    }
    const isClosedByTime = new Date() > fallbackCloseTime;

    // Event is closed if time has passed
    const isEventClosed = isClosedByTime;

    // Calculate remaining tickets if max_tickets is set (reuse the aggregation computed above)
    const totalSold = totalSoldFromAgg;
    let remainingTickets = null;
    if (event.max_tickets && event.max_tickets > 0) {
      remainingTickets = event.max_tickets - totalSold;
    }

    // Get like count and optional user_liked status
    const likeCount = await EventLike.count({ where: { event_id: eventId } });
    const audienceUserId = getOptionalAudienceUserId(req);
    let userLiked = false;
    if (audienceUserId) {
      const existing = await EventLike.findOne({ where: { event_id: eventId, audience_user_id: audienceUserId } });
      userLiked = !!existing;
    }

    // Get display price from ticket types
    const priceDisplay = getEventDisplayPriceSync(event);

    // Build walk-in info if enabled
    let walkInTypes: any[] | undefined;
    if (event.walk_in_enabled) {
      const [witList, witSoldAgg] = await Promise.all([
        WalkInType.findAll({
          where: { event_id: eventId },
          order: [['id', 'ASC']]
        }),
        WalkInTransactionItem.findAll({
          attributes: [
            'walk_in_type_id',
            [fn('SUM', col('quantity')), 'sold_count']
          ],
          where: {
            walk_in_type_id: {
              [Op.in]: literal(`(SELECT id FROM walk_in_type WHERE event_id = ${eventId})`)
            }
          },
          group: ['walk_in_type_id'],
          raw: true
        }) as unknown as Promise<{ walk_in_type_id: number; sold_count: string }[]>
      ]);

      const soldByWalkInType = new Map<number, number>();
      for (const row of witSoldAgg) {
        soldByWalkInType.set(row.walk_in_type_id, parseInt(row.sold_count, 10) || 0);
      }

      walkInTypes = witList.map((wit) => {
        const sold = soldByWalkInType.get(wit.id) ?? 0;
        const remainingSlots = wit.max_slots > 0 ? Math.max(0, wit.max_slots - sold) : null;
        return { name: wit.name, price: wit.price, remaining_slots: remainingSlots };
      });
    }

    res.json({
      event: {
        id: event.id,
        title: event.title,
        status: event.status,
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
        is_closed: isEventClosed,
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
        tickets_sold: event.show_attendee_count !== false ? totalSold : undefined,
        walk_in_enabled: event.walk_in_enabled || false,
        ticketing_enabled: event.ticketing_enabled !== false,
        listed_on_ticketing: event.listed_on_ticketing !== false,
        external_ticket_link: event.external_ticket_link || null,
        walkInTypes,
        event_type: event.event_type || null,
        tags: (event as any).tags || [],
        brand: event.brand ? {
          id: event.brand.id,
          name: event.brand.brand_name,
          color: event.brand.brand_color,
          logo_url: event.brand.logo_url,
          domain: (() => { const domains: any[] = (event.brand as any).domains || []; return (domains.find((d: any) => d.is_primary) || domains[0])?.domain_name ?? null; })()
        } : null,
        ticketTypes: processedTicketTypes,
        days: eventDays.map(d => ({ id: d.id, date_and_time: d.date_and_time, label: d.label || null })),
        like_count: likeCount,
        user_liked: userLiked,
        member_discount_type: event.member_discount_type || null,
        member_discount_amount: event.member_discount_amount ?? null,
        co_organizers: await (async () => {
          const collabs = await EventBrandCollaboration.findAll({
            where: { event_id: eventId, status: 'Accepted' },
            include: [{ model: Brand, as: 'brand', attributes: ['id', 'brand_name', 'logo_url'] }],
          });
          return collabs.map((c: any) => c.brand).filter(Boolean).map((b: any) => ({ id: b.id, name: b.brand_name, logo_url: b.logo_url || null }));
        })(),
      }
    });
  } catch (error) {
    console.error('Get event for public error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Get available ticket types for public purchase (respects availability rules)
export const getAvailableTicketTypesPublic = async (req: Request, res: Response) => {
  try {
    const { event_id } = req.query;

    if (!event_id) {
      return res.status(400).json({ error: 'Event ID is required' });
    }

    const eventIdNum = parseInt(event_id as string, 10);

    if (isNaN(eventIdNum) || eventIdNum <= 0) {
      return res.status(400).json({ error: 'Invalid event ID' });
    }

    // Get all ticket types and sold counts in parallel
    const [ticketTypes, ticketSoldAgg] = await Promise.all([
      TicketType.findAll({
        where: { event_id: eventIdNum, disabled: false },
        order: [['id', 'ASC']]
      }),
      Ticket.findAll({
        attributes: [
          'ticket_type_id',
          [fn('SUM', col('number_of_entries')), 'sold_count']
        ],
        where: {
          event_id: eventIdNum,
          status: { [Op.in]: ['Payment Confirmed', 'Ticket sent.'] }
        },
        group: ['ticket_type_id'],
        raw: true
      }) as unknown as Promise<{ ticket_type_id: number; sold_count: string }[]>
    ]);

    const soldByType = new Map<number, number>();
    for (const row of ticketSoldAgg) {
      soldByType.set(row.ticket_type_id, parseInt(row.sold_count, 10) || 0);
    }

    const availableTicketTypes = [];
    for (const ticketType of ticketTypes) {
      const isAvailable = ticketType.isAvailable();
      if (!isAvailable) continue; // Only hide if outside date range

      const soldCount = soldByType.get(ticketType.id) ?? 0;
      const isSoldOut = ticketType.max_tickets > 0 && soldCount >= ticketType.max_tickets;
      const remainingTickets = ticketType.max_tickets > 0 ? Math.max(0, ticketType.max_tickets - soldCount) : null;

      availableTicketTypes.push({
        ...ticketType.toJSON(),
        is_available: isAvailable,
        is_sold_out: isSoldOut,
        remaining_tickets: remainingTickets,
        sold_count: soldCount
      });
    }
    res.json({ ticketTypes: availableTicketTypes });
  } catch (error) {
    console.error('Get available ticket types error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Unified endpoint to get ticket details - supports both cookie and code-based authentication
export const getTicketDetails = async (req: Request, res: Response) => {
  try {
    // Check if authenticating via cookie or via code/pin parameters
    const token = req.cookies?.ticket_access_token;
    const { ticket_code, event_id, verification_pin } = req.body;

    // Try cookie authentication first (but fall through to code auth if JWT is invalid)
    if (token && process.env.JWT_SECRET) {
      // Verify and decode the JWT token
      let decoded: any;
      try {
        decoded = jwt.verify(token, process.env.JWT_SECRET);
        const { ticketId, eventId } = decoded;

        // Validate JWT payload data
        if (!ticketId || !eventId ||
            typeof ticketId !== 'number' || typeof eventId !== 'number' ||
            !Number.isInteger(ticketId) || !Number.isInteger(eventId) ||
            ticketId <= 0 || eventId <= 0) {
          console.warn('Invalid JWT payload: ticketId or eventId is not a valid positive integer');
          // Fall through to code-based auth
          throw new Error('Invalid token payload');
        }

        // Load ticket with related data
        const ticket = await Ticket.findOne({
          where: { id: ticketId, event_id: eventId },
          include: [
            {
              model: Event,
              as: 'event',
              include: [
                {
                  model: Brand,
                  as: 'brand'
                }
              ]
            },
            {
              model: TicketType,
              as: 'ticketType',
              include: [{ model: EventDay, as: 'days', through: { attributes: [] }, attributes: ['id', 'date_and_time', 'label'] }]
            }
          ]
        });

        if (!ticket) {
          return res.status(404).json({ error: 'Ticket not found' });
        }

        const ticketEventDays = await EventDay.findAll({
          where: { event_id: eventId },
          order: [['date_and_time', 'ASC']],
          attributes: ['id', 'date_and_time', 'label']
        });

        // Return ticket details for cookie-authenticated request
        return res.json({
          success: true,
          ticket: {
            id: ticket.id,
            ticket_code: ticket.ticket_code,
            name: ticket.name,
            email_address: ticket.email_address,
            contact_number: ticket.contact_number,
            number_of_entries: ticket.number_of_entries,
            status: ticket.status,
            price_per_ticket: ticket.price_per_ticket,
            total_price: ticket.price_per_ticket * ticket.number_of_entries,
            order_timestamp: ticket.order_timestamp,
            date_paid: ticket.date_paid,
            event: ticket.event ? {
              id: ticket.event.id,
              title: ticket.event.title,
              date_and_time: ticket.event.date_and_time,
              venue: ticket.event.venue,
              venue_address: ticket.event.venue_address,
              venue_maps_url: ticket.event.venue_maps_url,
              poster_url: ticket.event.poster_url,
              buy_shortlink: ticket.event.buy_shortlink,
              days: ticketEventDays.map(d => ({ id: d.id, date_and_time: d.date_and_time, label: d.label || null })),
              brand: ticket.event.brand ? {
                id: ticket.event.brand.id,
                name: ticket.event.brand.brand_name,
                color: ticket.event.brand.brand_color,
                logo_url: ticket.event.brand.logo_url
              } : undefined
            } : undefined,
            ticketType: ticket.ticketType ? {
              id: ticket.ticketType.id,
              name: ticket.ticketType.name,
              price: ticket.ticketType.price,
              days: ((ticket.ticketType as any).days || []).map((d: any) => ({ id: d.id, date_and_time: d.date_and_time, label: d.label || null }))
            } : undefined
          }
        });
      } catch (jwtError) {
        // JWT verification failed - fall through to code-based auth if available
        // Don't return early to allow fallback authentication
      }
    }

    // Fall back to code-based authentication
    if (!event_id || !ticket_code || !verification_pin) {
      return res.status(401).json({
        error: 'Authentication required'
      });
    }

    // Extract domain from request for multibrand validation
    const requestDomain = getRequestDomain(req);

    const ticket = await Ticket.findOne({
      where: {
        event_id,
        ticket_code: ticket_code.toUpperCase()
      },
      include: [
        {
          model: Event,
          as: 'event',
          include: [{
            model: Brand,
            as: 'brand',
            include: [{
              model: Domain,
              as: 'domains',
              attributes: ['domain_name']
            }]
          }]
        },
        {
          model: TicketType,
          as: 'ticketType',
          attributes: ['id', 'name', 'price', 'special_instructions_for_scanner'],
          include: [{ model: EventDay, as: 'days', through: { attributes: [] }, attributes: ['id', 'date_and_time', 'label'] }]
        },
        { model: EventReferrer, as: 'referrer' }
      ]
    });

    if (!ticket) {
      return res.status(404).json({ error: 'Ticket not found' });
    }

    // Validate that the event belongs to the brand associated with the current domain
    if (ticket.event.brand && ticket.event.brand.domains && requestDomain) {
      const eventBrandDomains = ticket.event.brand.domains.map((d: any) => d.domain_name);
      const isDomainValid = eventBrandDomains.includes(requestDomain);

      if (!isDomainValid) {
        return res.status(404).json({ error: 'Ticket not found' });
      }
    } else {
      // Fail securely: if we cannot validate brand/domain, deny access
      return res.status(404).json({ error: 'Ticket not found' });
    }

    // Verify PIN matches the event's verification PIN
    if (verification_pin !== ticket.event.verification_pin) {
      return res.status(403).json({ error: 'Invalid verification PIN' });
    }

    // Only show tickets that are confirmed (matching PHP logic)
    if (ticket.status !== 'Ticket sent.') {
      return res.status(404).json({ error: 'Ticket not found or not confirmed' });
    }

    // Calculate remaining entries
    const remainingEntries = ticket.number_of_entries - ticket.number_of_claimed_entries;

    // Return ticket details for code-authenticated request
    res.json({
      ticket: {
        id: ticket.id,
        ticket_code: ticket.ticket_code,
        name: ticket.name,
        email_address: ticket.email_address,
        number_of_entries: ticket.number_of_entries,
        number_of_claimed_entries: ticket.number_of_claimed_entries,
        remaining_entries: remainingEntries,
        status: ticket.status,
        event: {
          id: ticket.event.id,
          title: ticket.event.title,
          date_and_time: ticket.event.date_and_time,
          venue: ticket.event.venue
        },
        referrer: ticket.referrer ? {
          name: ticket.referrer.name,
          code: ticket.referrer.referral_code
        } : null,
        ticketType: (ticket as any).ticketType ? {
          id: (ticket as any).ticketType.id,
          name: (ticket as any).ticketType.name,
          price: (ticket as any).ticketType.price,
          special_instructions_for_scanner: (ticket as any).ticketType.special_instructions_for_scanner || null,
          days: ((ticket as any).ticketType.days || []).map((d: any) => ({ id: d.id, date_and_time: d.date_and_time, label: d.label || null }))
        } : null
      }
    });
  } catch (error) {
    console.error('Get ticket details error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const buyTicket = async (req: Request, res: Response) => {
  try {
    const {
      event_id,
      name,
      email_address,
      contact_number,
      number_of_entries = 1,
      ticket_type_id,
      referral_code
    } = req.body;

    if (!event_id || !name || !email_address || !contact_number) {
      return res.status(400).json({ 
        error: 'Event ID, name, email, and contact number are required' 
      });
    }

    const eventIdNum = parseInt(event_id, 10);
    const requestDomain = getRequestDomain(req);

    // Resolve audience user from optional Authorization header
    let audienceUserId: number | null = null;
    const authHeader = req.headers['authorization'];
    const audienceToken = authHeader && authHeader.split(' ')[1];
    if (audienceToken && audienceToken !== 'null' && audienceToken !== 'undefined' && process.env.JWT_SECRET) {
      try {
        const decoded = jwt.verify(audienceToken, process.env.JWT_SECRET) as any;
        if (decoded.type === 'audience' && decoded.audienceUserId) {
          audienceUserId = decoded.audienceUserId;
        }
      } catch {
        // Invalid audience token — ignore and proceed as guest
      }
    }

    // Get event details
    const event = await Event.findOne({
      where: { id: eventIdNum },
      include: [
        {
          model: Brand,
          as: 'brand'
        },
        {
          model: TicketType,
          as: 'ticketTypes',
          attributes: ['id', 'name', 'price', 'special_instructions'],
          where: { disabled: false },
          include: [
            { model: EventDay, as: 'days', attributes: ['id', 'date_and_time', 'label'] }
          ]
        },
        {
          model: EventDay,
          as: 'days',
          attributes: ['id', 'date_and_time', 'label']
        }
      ]
    });

    if (!event) {
      return res.status(404).json({ error: 'Event not found' });
    }

    // Validate the request domain belongs to the event's brand hierarchy (walk up to root brand)
    if (requestDomain) {
      let brandId: number | null = event.brand_id;
      let domainValid = false;
      while (brandId !== null) {
        const brand = await Brand.findOne({
          where: { id: brandId },
          include: [{ model: Domain, as: 'domains', attributes: ['domain_name'] }]
        });
        if (!brand) break;
        if (brand.domains?.some((d: any) => d.domain_name === requestDomain)) {
          domainValid = true;
          break;
        }
        brandId = brand.parent_brand ?? null;
      }
      if (!domainValid) {
        return res.status(403).json({ error: 'Invalid domain' });
      }
    }

    // Check if event is closed — mirror the same multiday fallback used in the public event detail endpoint:
    // for multiday events without an explicit close_time, allow purchases until 8h after the last day's
    // start time; for single-day events (or explicit close_time) use close_time / date_and_time.
    const purchaseEventDays: any[] = (event as any).days ?? [];
    let buyCloseTime: Date;
    if (!event.close_time && purchaseEventDays.length > 1) {
      const sortedDays = [...purchaseEventDays].sort((a, b) => new Date(a.date_and_time).getTime() - new Date(b.date_and_time).getTime());
      buyCloseTime = new Date(new Date(sortedDays[sortedDays.length - 1].date_and_time).getTime() + 8 * 60 * 60 * 1000);
    } else {
      buyCloseTime = event.close_time ? new Date(event.close_time) : new Date(event.date_and_time);
    }
    if (new Date() > buyCloseTime) {
      return res.status(400).json({ error: 'Ticket sales are closed for this event' });
    }

    // Check remaining tickets if max_tickets is set
    if (event.max_tickets && event.max_tickets > 0) {
      const totalSold = await getTotalTicketsSold(eventIdNum);
      const remainingTickets = event.max_tickets - totalSold;
      if (number_of_entries > remainingTickets) {
        return res.status(400).json({ error: 'Not enough tickets available' });
      }
    }

    // Find referrer if code provided
    let referrer = null;
    if (referral_code && referral_code.trim() !== '') {
      referrer = await EventReferrer.findOne({
        where: { 
          referral_code: referral_code.trim(),
          event_id: eventIdNum 
        }
      });
    }

    // Determine ticket price based on selected ticket type
    let ticketPrice = event.ticket_price; // Default to legacy price
    let selectedTicketType = null;
    
    if (ticket_type_id && (event as any).ticketTypes) {
      selectedTicketType = (event as any).ticketTypes.find((tt: any) => tt.id === parseInt(ticket_type_id));
      if (selectedTicketType) {
        ticketPrice = selectedTicketType.price;
      }
    }

    // Generate unique ticket code
    const ticketCode = await generateUniqueTicketCode(eventIdNum);

    // Calculate total amount
    const totalAmount = ticketPrice * number_of_entries;

    // Apply member discount for logged-in audience users
    let memberDiscountAmount = 0;
    if (audienceUserId && event.member_discount_type && event.member_discount_amount) {
      if (event.member_discount_type === 'fixed') {
        memberDiscountAmount = Math.min(Number(event.member_discount_amount), totalAmount);
      } else if (event.member_discount_type === 'percent') {
        memberDiscountAmount = Math.round(totalAmount * Number(event.member_discount_amount) / 100 * 100) / 100;
      }
    }
    const chargedAmount = totalAmount - memberDiscountAmount;

    const ticketTypeName = selectedTicketType?.name || event.ticket_naming || 'Regular';
    const description = `${event.title} - ${number_of_entries} ${ticketTypeName} ${number_of_entries === 1 ? 'ticket' : 'tickets'}`;

    // Get brand's domain for success URL
    const brandDomain = await getBrandFrontendUrl(event.brand_id);

    // Save contact number to audience user account if not already set
    if (audienceUserId && contact_number) {
      AudienceUser.findByPk(audienceUserId).then(auUser => {
        if (auUser && !auUser.contact_number) {
          auUser.update({ contact_number }).catch(err => console.error('Failed to save audience contact number:', err));
        }
      }).catch(() => {});
    }

    // Handle FREE tickets (skip payment workflow — includes discounted-to-zero cases)
    if (chargedAmount === 0) {
      // Create ticket record with "Ticket sent." status
      const ticket = await Ticket.create({
        event_id: eventIdNum,
        name,
        email_address: email_address.toLowerCase(),
        contact_number,
        number_of_entries,
        ticket_code: ticketCode,
        status: 'Ticket sent.',
        price_per_ticket: ticketPrice,
        ticket_type_id: selectedTicketType?.id || null,
        referrer_id: referrer?.id || null,
        audience_user_id: audienceUserId || undefined,
        member_discount_amount: memberDiscountAmount > 0 ? memberDiscountAmount : null,
        order_timestamp: new Date(),
        date_paid: new Date()
      });

      // Award points for free ticket (fire-and-forget)
      if (audienceUserId) {
        awardTicketPoints(audienceUserId, [ticket]).catch(err =>
          console.error('Failed to award free ticket points:', err)
        );
      }

      // Send ticket email immediately
      try {
        const emailRecommendations = await getRecommendedEventsForEvent(eventIdNum).catch(() => []);
        await sendTicketEmail(
          {
            email_address: ticket.email_address,
            name: ticket.name,
            ticket_code: ticket.ticket_code,
            number_of_entries: ticket.number_of_entries,
            audience_user_id: audienceUserId,
            ticket_type: selectedTicketType ? {
              id: selectedTicketType.id,
              name: selectedTicketType.name,
              special_instructions: selectedTicketType.special_instructions || null,
              days: (selectedTicketType as any).days || []
            } : undefined
          },
          {
            id: event.id,
            title: event.title,
            date_and_time: event.date_and_time,
            venue: event.venue,
            rsvp_link: event.rsvp_link,
            venue_address: event.venue_address,
            venue_latitude: event.venue_latitude,
            venue_longitude: event.venue_longitude,
            venue_maps_url: event.venue_maps_url,
            days: (event as any).days || []
          },
          {
            brand_name: event.brand?.brand_name,
            brand_color: event.brand?.brand_color
          },
          event.brand_id,
          emailRecommendations,
          true
        );
      } catch (emailError) {
        console.error('Failed to send free ticket email:', emailError);
        // Continue even if email fails - ticket is still registered
      }

      // Send admin notification email + in-app notifications (fire-and-forget)
      sendTicketAdminNotification({
        event,
        ticket,
        ticketTypeName: selectedTicketType?.name || event.ticket_naming || 'Regular',
        totalPayment: 0,
        platformFee: 0,
      }).catch(err => console.error('Failed to send free ticket admin notification:', err));

      // Set secure cookie for success page access
      setTicketAccessCookie(res, ticket.id, eventIdNum);

      // Return success response with direct URL to success page
      return res.json({
        success: true,
        ticket_id: ticket.id,
        ticket_code: ticketCode,
        total_amount: 0,
        member_discount: memberDiscountAmount > 0 ? memberDiscountAmount : undefined,
        url: `${brandDomain}/public/tickets/success`,
        message: 'Free ticket registered successfully!'
      });
    }

    // Handle PAID tickets (PayMongo checkout flow)
    // Prepare payment methods based on event settings and minimum amount requirements
    const MIN_AMOUNT_CARD = process.env.MIN_AMOUNT_CARD ? parseFloat(process.env.MIN_AMOUNT_CARD) : null;
    const MIN_AMOUNT_DOB  = process.env.MIN_AMOUNT_DOB  ? parseFloat(process.env.MIN_AMOUNT_DOB)  : null;

    const paymentMethods: string[] = [];
    if (event.supports_card && (MIN_AMOUNT_CARD === null || chargedAmount >= MIN_AMOUNT_CARD)) paymentMethods.push('card');
    if (event.supports_gcash) paymentMethods.push('gcash');
    if (event.supports_ubp  && (MIN_AMOUNT_DOB  === null || chargedAmount >= MIN_AMOUNT_DOB))  paymentMethods.push('dob_ubp');
    if (event.supports_dob  && (MIN_AMOUNT_DOB  === null || chargedAmount >= MIN_AMOUNT_DOB))  paymentMethods.push('dob');
    if (event.supports_qrph) paymentMethods.push('qrph');
    if (event.supports_maya) paymentMethods.push('paymaya');
    if (event.supports_grabpay) paymentMethods.push('grab_pay');

    // Create checkout session with billing information (matching PHP implementation)
    // When a member discount is applied, send the full order as a single line item to avoid
    // per-ticket rounding errors (e.g. ₱270 / 3 tickets could round to ₱90.01 each).
    const lineItems = memberDiscountAmount > 0
      ? [{ name: 'Tickets', amount: Math.round(chargedAmount * 100), currency: 'PHP', quantity: 1 }]
      : [{ name: 'Tickets', amount: ticketPrice * 100, currency: 'PHP', quantity: number_of_entries }];

    const checkoutSession = await paymentService.createCheckoutSession({
      line_items: lineItems,
      payment_method_types: paymentMethods,
      success_url: `${brandDomain}/public/tickets/success`,
      description,
      billing: {
        name: name,
        email: email_address,
        phone: contact_number
      }
    });

    if (!checkoutSession) {
      return res.status(500).json({ error: 'Failed to create checkout session' });
    }

    // Create ticket record
    const ticket = await Ticket.create({
      event_id: eventIdNum,
      name,
      email_address: email_address.toLowerCase(),
      contact_number,
      number_of_entries,
      ticket_code: ticketCode,
      status: 'New',
      price_per_ticket: ticketPrice,
      ticket_type_id: selectedTicketType?.id || null,
      referrer_id: referrer?.id || null,
      audience_user_id: audienceUserId || undefined,
      member_discount_amount: memberDiscountAmount > 0 ? memberDiscountAmount : null,
      order_timestamp: new Date()
    });

    // Store checkout session info in ticket
    await ticket.update({
      payment_link: checkoutSession.attributes.checkout_url,
      checkout_key: checkoutSession.attributes.client_key,
      payment_link_id: null
    });

    // Set secure cookie for success page access (will persist through PayMongo redirect)
    setTicketAccessCookie(res, ticket.id, eventIdNum);

    res.json({
      success: true,
      ticket_id: ticket.id,
      ticket_code: ticketCode,
      total_amount: chargedAmount,
      member_discount: memberDiscountAmount > 0 ? memberDiscountAmount : undefined,
      url: checkoutSession.attributes.checkout_url,
      message: 'Ticket created successfully. Redirecting to payment...'
    });
  } catch (error) {
    console.error('Buy ticket error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const downloadTicketPDF = async (req: Request, res: Response) => {
  let doc: any = null; // Declare doc outside try block for cleanup in catch

  try {
    const token = req.cookies.ticket_access_token;

    if (!token) {
      return res.status(401).json({ error: 'No ticket access token found' });
    }

    if (!process.env.JWT_SECRET) {
      return res.status(500).json({ error: 'Server configuration error' });
    }

    // Verify and decode the JWT token
    let decoded: any;
    try {
      decoded = jwt.verify(token, process.env.JWT_SECRET);
    } catch (jwtError) {
      return res.status(401).json({ error: 'Invalid or expired ticket access token' });
    }

    const { ticketId, eventId } = decoded;

    // Validate JWT payload data
    if (!ticketId || !eventId ||
        typeof ticketId !== 'number' || typeof eventId !== 'number' ||
        !Number.isInteger(ticketId) || !Number.isInteger(eventId) ||
        ticketId <= 0 || eventId <= 0) {
      console.warn('Invalid JWT payload in PDF download: ticketId or eventId is not a valid positive integer');
      return res.status(400).json({ error: 'Invalid ticket access token payload' });
    }

    // Load ticket with related data
    const ticket = await Ticket.findOne({
      where: { id: ticketId, event_id: eventId },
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
          include: [
            { model: EventDay, as: 'days', attributes: ['id', 'date_and_time', 'label'] }
          ]
        }
      ]
    });

    if (!ticket) {
      return res.status(404).json({ error: 'Ticket not found' });
    }

    // Validate ticket status - only allow PDF download for confirmed/paid tickets
    const validStatuses = ['Payment Confirmed', 'Ticket sent.'];
    if (!validStatuses.includes(ticket.status)) {
      return res.status(403).json({
        error: 'PDF download is only available for confirmed tickets'
      });
    }

    await streamTicketPDF(ticket, res);
  } catch (error) {
    console.error('Download ticket PDF error:', error);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Failed to generate PDF' });
    }
  }
};

/** Shared PDF generation — resolves when the PDF has been sent, rejects on any error */
async function streamTicketPDF(ticket: any, res: Response): Promise<void> {
  // Generate QR code as data URL
  const qrCodeDataUrl = await QRCode.toDataURL(ticket.ticket_code, {
    errorCorrectionLevel: 'M',
    type: 'image/png',
    width: 200,
    margin: 1
  });

  const qrDataParts = qrCodeDataUrl.split(',');
  if (qrDataParts.length < 2) {
    throw new Error('Invalid QR code data URL format');
  }

  return new Promise<void>((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 50 });
    const chunks: Buffer[] = [];

    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => {
      const pdfBuffer = Buffer.concat(chunks);
      const ticketCode = ticket.ticket_code || 'download';
      const sanitizedCode = ticketCode.replace(/[^A-Z0-9]/gi, '');
      const filename = `ticket-${sanitizedCode}.pdf`;
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Content-Length', pdfBuffer.length.toString());
      res.send(pdfBuffer);
      resolve();
    });
    doc.on('error', (err: Error) => {
      reject(err);
    });

    // Get brand info
    const brandName = ticket.event?.brand?.brand_name || 'Melt Records';

    const pageWidth = doc.page.width;
    const margin = 50;
    const contentWidth = pageWidth - margin * 2;

    // Header: Brand Tickets
    doc.fontSize(10).fillColor('#060606').text(`${brandName} Tickets`, { align: 'center' });
    doc.moveDown(0.3);

    // Main heading: "You're In!"
    doc.fontSize(24).font('Helvetica-Bold').fillColor('#000000').text("You're In!", { align: 'center' });
    doc.moveDown(0.5);

    // Thank you message
    doc.fontSize(11).font('Helvetica').fillColor('#333333').text('Thank you for your purchase!', { align: 'center' });
    const eventText = `This is your official ticket to ${ticket.event?.title || 'the event'}!`;
    doc.text(eventText, { align: 'center' });
    doc.moveDown(0.5);

    // Divider line
    doc.strokeColor('#D9D9D9').lineWidth(1.5).moveTo(margin, doc.y).lineTo(pageWidth - margin, doc.y).stroke();
    doc.moveDown(0.5);

    // Ticket holder
    doc.fontSize(10).fillColor('#333333').text(`This ticket is issued to ${ticket.name}.`, { align: 'center' });
    doc.moveDown(0.5);

    // Ticket type
    doc.fontSize(14).font('Helvetica-Bold').fillColor('#333333').text(ticket.ticketType?.name || 'Regular', { align: 'center' });
    doc.moveDown(0.5);

    // QR Code (centered, smaller)
    // Extract base64 data from validated data URL
    const qrImageBuffer = Buffer.from(qrDataParts[1], 'base64');
    const qrSize = 140;
    const qrX = (pageWidth - qrSize) / 2;
    doc.image(qrImageBuffer, qrX, doc.y, { width: qrSize });
    doc.moveDown(9);

    // Ticket code (large, bold, centered)
    doc.fontSize(32).font('Helvetica-Bold').fillColor('#333333').text(ticket.ticket_code, { align: 'center' });
    doc.moveDown(0.3);

    // Valid date(s) — shown below ticket code if ticket type has specific days
    const ticketDays: any[] = ticket.ticketType?.days || [];
    const eventDays: any[] = ticket.event?.days || [];
    const isMultiday = eventDays.length > 1;
    if (isMultiday) {
      const fmtDay = (d: any) => new Date(d.date_and_time).toLocaleDateString('en-US', {
        weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'Asia/Manila'
      });
      let validText: string;
      if (ticketDays.length > 0) {
        const sorted = [...ticketDays].sort((a, b) => new Date(a.date_and_time).getTime() - new Date(b.date_and_time).getTime());
        validText = `Valid on: ${sorted.map(fmtDay).join(', ')}`;
      } else {
        validText = 'Valid on: All days';
      }
      doc.fontSize(9).font('Helvetica').fillColor('#666666').text(validText, { align: 'center' });
      doc.moveDown(0.4);
    }

    // Admit X person(s)
    doc.fontSize(11).font('Helvetica').fillColor('#333333').text(
      `Admit ${ticket.number_of_entries} person(s).`,
      { align: 'center' }
    );
    doc.moveDown(0.5);

    // Divider line
    doc.strokeColor('#D9D9D9').lineWidth(1.5).moveTo(margin, doc.y).lineTo(pageWidth - margin, doc.y).stroke();
    doc.moveDown(0.5);

    // Event Details box (light gray background)
    const boxY = doc.y;
    const boxPadding = 15;
    const lineHeight = 16;
    const eventDaysForBox: any[] = ticket.event?.days || [];
    const isMultidayEvent = eventDaysForBox.length > 1;

    // Calculate box height dynamically
    // Single-day: Date + Time + Venue = 3 lines; multiday: one line per day + Venue
    let boxLineCount = isMultidayEvent ? eventDaysForBox.length + 1 : 3;
    if (ticket.event?.venue_address) boxLineCount += 1;
    const boxHeight = boxPadding * 2 + 20 + boxLineCount * lineHeight;

    doc.rect(margin, boxY, contentWidth, boxHeight).fillAndStroke('#f8f9fa', '#f8f9fa');

    // Event Details heading
    doc.fontSize(12).font('Helvetica-Bold').fillColor('#000000').text('Event Details', margin + boxPadding, boxY + boxPadding);

    if (ticket.event) {
      let detailY = boxY + boxPadding + 25;
      doc.fontSize(9).font('Helvetica').fillColor('#333333');

      if (isMultidayEvent) {
        // Show each day on its own line
        const sortedDays = [...eventDaysForBox].sort((a, b) => new Date(a.date_and_time).getTime() - new Date(b.date_and_time).getTime());
        sortedDays.forEach((day, i) => {
          const d = new Date(day.date_and_time);
          const dayDate = d.toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: 'Asia/Manila' });
          const dayTime = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Manila' });
          const label = day.label ? ` (${day.label})` : ` (Day ${i + 1})`;
          const prefix = i === 0 ? 'Dates: ' : '';
          if (i === 0) {
            doc.font('Helvetica-Bold').text(prefix, margin + boxPadding, detailY, { continued: true });
            doc.font('Helvetica').text(`${dayDate}, ${dayTime}${label}`);
          } else {
            doc.font('Helvetica').text(`${dayDate}, ${dayTime}${label}`, margin + boxPadding + 30, detailY);
          }
          detailY += lineHeight;
        });
      } else {
        const eventDate = new Date(ticket.event.date_and_time);
        const formattedDate = eventDate.toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: 'Asia/Manila' });
        const formattedTime = eventDate.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Manila' });

        doc.font('Helvetica-Bold').text('Date: ', margin + boxPadding, detailY, { continued: true });
        doc.font('Helvetica').text(formattedDate);

        detailY += lineHeight;
        doc.font('Helvetica-Bold').text('Time: ', margin + boxPadding, detailY, { continued: true });
        doc.font('Helvetica').text(formattedTime);
        detailY += lineHeight;
      }

      doc.font('Helvetica-Bold').text('Venue: ', margin + boxPadding, detailY, { continued: true });
      doc.font('Helvetica').text(ticket.event.venue);

      if (ticket.event.venue_address) {
        detailY += lineHeight;
        doc.font('Helvetica-Bold').text('Address: ', margin + boxPadding, detailY, { continued: true });
        doc.font('Helvetica').text(ticket.event.venue_address, { width: contentWidth - boxPadding * 3 });
      }
    }

    doc.y = boxY + boxHeight + 15;

    // Divider line
    doc.strokeColor('#D9D9D9').lineWidth(1.5).moveTo(margin, doc.y).lineTo(pageWidth - margin, doc.y).stroke();
    doc.moveDown(0.5);

    // Important reminders
    doc.fontSize(11).font('Helvetica-Bold').fillColor('#333333').text('Important reminders:', margin, doc.y);
    doc.moveDown(0.3);

    doc.fontSize(8).font('Helvetica').fillColor('#333333');
    const reminders = [
      'Please show this ticket at the gate to gain admission to the event.',
      'Tickets are non-refundable.',
      'If you need to change the name for this ticket, please contact us for support.',
      'Do not share this ticket code to anyone else, to avoid unauthorized use.'
    ];

    const specialInstructions = ticket.ticketType?.special_instructions;
    if (specialInstructions && specialInstructions.trim()) {
      reminders.push(`For "${ticket.ticketType?.name || 'Regular'}": ${specialInstructions.trim()}`);
    }

    reminders.forEach(reminder => {
      doc.text(`• ${reminder}`, margin + 5, doc.y);
      doc.moveDown(0.2);
    });
    doc.moveDown(0.3);

    // Divider line
    doc.strokeColor('#D9D9D9').lineWidth(1.5).moveTo(margin, doc.y).lineTo(pageWidth - margin, doc.y).stroke();
    doc.moveDown(0.5);

    // Footer
    doc.fontSize(9).font('Helvetica-Oblique').fillColor('#666666').text(
      'Powered by Spindly.',
      { align: 'center' }
    );

    // Finalize the PDF — triggers 'end' or 'error' event above
    doc.end();
  }); // end Promise
}

export const downloadAudienceTicketPDF = async (req: Request, res: Response) => {
  try {
    const audienceUser = (req as any).audienceUser as AudienceUser;
    const ticketCode = req.params['ticketCode'] as string;

    const ticket = await Ticket.findOne({
      where: { ticket_code: ticketCode.toUpperCase(), audience_user_id: audienceUser.id },
      include: [
        {
          model: Event,
          as: 'event',
          include: [
            { model: Brand, as: 'brand' },
            { model: EventDay, as: 'days', attributes: ['id', 'date_and_time', 'label'] }
          ],
        },
        {
          model: TicketType,
          as: 'ticketType',
          include: [
            { model: EventDay, as: 'days', attributes: ['id', 'date_and_time', 'label'] }
          ]
        },
      ],
    });

    if (!ticket) {
      return res.status(404).json({ error: 'Ticket not found' });
    }

    const validStatuses = ['Payment Confirmed', 'Ticket sent.'];
    if (!validStatuses.includes(ticket.status)) {
      return res.status(403).json({ error: 'PDF download is only available for confirmed tickets' });
    }

    await streamTicketPDF(ticket, res);
  } catch (error) {
    console.error('downloadAudienceTicketPDF error:', error);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Failed to generate PDF' });
    }
  }
};

export const verifyTicket = async (req: Request, res: Response) => {
  try {
    const { ticket_code, event_id } = req.body;

    if (!ticket_code) {
      return res.status(400).json({ error: 'Ticket code is required' });
    }

    const where: any = { ticket_code: ticket_code.toUpperCase() };
    if (event_id) {
      where.event_id = event_id;
    }

    const ticket = await Ticket.findOne({
      where,
      include: [
        { 
          model: Event, 
          as: 'event',
          include: [{ model: Brand, as: 'brand' }]
        }
      ]
    });

    if (!ticket) {
      return res.status(404).json({ 
        valid: false,
        error: 'Ticket not found' 
      });
    }

    const isValid = ticket.status === 'Payment Confirmed' || ticket.status === 'Ticket sent.';

    res.json({
      valid: isValid,
      ticket: isValid ? {
        ticket_code: ticket.ticket_code,
        name: ticket.name,
        number_of_entries: ticket.number_of_entries,
        status: ticket.status,
        event: {
          title: ticket.event.title,
          date_and_time: ticket.event.date_and_time,
          venue: ticket.event.venue
        }
      } : null,
      message: isValid ? 'Ticket is valid' : 'Ticket is not confirmed or has been cancelled'
    });
  } catch (error) {
    console.error('Verify ticket error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const ticketPaymentWebhook = async (req: Request, res: Response) => {
  try {
    const signature = req.headers['paymongo-signature'] as string;
    const payload = req.body;

    // Process webhook using the comprehensive implementation
    const isValid = await paymentService.processWebhook(payload, signature);
    
    // Always respond with 200 OK as per PHP implementation
    // PayMongo expects a 200 response to consider the webhook delivered
    res.status(200).json({ received: true, processed: isValid });
  } catch (error) {
    console.error('Payment webhook error:', error);
    // Still respond with 200 to prevent PayMongo from retrying
    res.status(200).json({ received: true, processed: false, error: 'Processing failed' });
  }
};

export const transferWebhook = async (req: Request, res: Response) => {
  try {
    const signature = req.headers['paymongo-signature'] as string;
    const payload = req.body;

    // Process transfer status update webhook
    const isValid = await paymentService.processTransferWebhook(payload, signature);

    // Always respond with 200 OK - PayMongo expects this to mark the webhook delivered
    res.status(200).json({ received: true, processed: isValid });
  } catch (error) {
    console.error('Transfer webhook error:', error);
    // Still respond with 200 to prevent PayMongo from retrying
    res.status(200).json({ received: true, processed: false, error: 'Processing failed' });
  }
};

// Get public event information by ID (without PIN requirement)
export const getPublicEventInfo = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;

    if (!id) {
      return res.status(400).json({ error: 'Event ID is required' });
    }

    // Extract domain from request for multibrand validation
    const requestDomain = getRequestDomain(req);

    const event = await Event.findOne({
      where: {
        id,
        status: { [Op.in]: ['published', 'canceled'] },
      },
      include: [{
        model: Brand,
        as: 'brand',
        include: [{
          model: Domain,
          as: 'domains',
          attributes: ['domain_name']
        }]
      }]
    });

    if (!event) {
      return res.status(404).json({ error: 'Event not found' });
    }

    // Validate that the event belongs to the brand associated with the current domain
    if (event.brand && event.brand.domains && requestDomain) {
      const eventBrandDomains = event.brand.domains.map((d: any) => d.domain_name);
      const isDomainValid = eventBrandDomains.includes(requestDomain);
      
      if (!isDomainValid) {
        return res.status(404).json({ error: 'Event not found' });
      }
    } else {
      // Fail securely: if we cannot validate brand/domain, deny access
      return res.status(404).json({ error: 'Event not found' });
    }

    // Build walk-in info if enabled
    let walkInInfo: any = undefined;
    if (event.walk_in_enabled) {
      const walkInTypes = await WalkInType.findAll({
        where: { event_id: event.id },
        order: [['id', 'ASC']]
      });

      const processedWalkInTypes = [];
      for (const wit of walkInTypes) {
        const soldCount = await wit.getSoldCount();
        const remainingSlots = await wit.getRemainingSlots();
        processedWalkInTypes.push({
          id: wit.id,
          name: wit.name,
          price: wit.price,
          max_slots: wit.max_slots,
          remaining_slots: remainingSlots
        });
      }

      walkInInfo = {
        enabled: true,
        types: processedWalkInTypes
      };
    }

    const eventDaysInfo = await EventDay.findAll({
      where: { event_id: event.id },
      order: [['date_and_time', 'ASC']],
      attributes: ['id', 'date_and_time', 'label']
    });

    res.json({
      event: {
        id: event.id,
        title: event.title,
        date_and_time: event.date_and_time,
        venue: event.venue,
        poster_url: event.poster_url,
        walk_in_enabled: event.walk_in_enabled || false,
        walk_in: walkInInfo,
        days: eventDaysInfo.map(d => ({ id: d.id, date_and_time: d.date_and_time, label: d.label || null })),
        brand: event.brand ? {
          id: event.brand.id,
          name: event.brand.brand_name,
          color: event.brand.brand_color,
          logo_url: event.brand.logo_url
        } : null
      }
    });
  } catch (error) {
    console.error('Get public event info error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Generate SEO page on-demand for social media crawlers
export const generateEventSEOPage = async (req: Request, res: Response) => {
  try {
    const eventId = parseInt(req.params.id as string, 10);
    
    if (isNaN(eventId)) {
      return res.status(404).send('Event not found');
    }

    // Get event details with brand information (no domain validation for SEO pages)
    const event = await Event.findOne({
      where: {
        id: eventId,
        status: 'published'
      },
      include: [
        {
          model: Brand,
          as: 'brand',
          include: [{
            model: Domain,
            as: 'domains',
            attributes: ['domain_name']
          }]
        },
        {
          model: TicketType,
          as: 'ticketTypes',
          attributes: ['id', 'name', 'price'],
          where: { disabled: false },
          required: false
        }
      ]
    });

    if (!event) {
      return res.status(404).send('Event not found');
    }

    // Support different URL patterns: the ticketing app uses /events/:id, the
    // dashboard uses /public/tickets/buy/:id. Callers pass ?redirectPath=events
    // to get the ticketing app URL.
    // For the ticketing app, the .htaccess also passes ?host= so we use the
    // actual frontend hostname rather than the brand's DB domain (which may be
    // an API domain and not the frontend URL).
    const isTicketingApp = req.query.redirectPath === 'events';
    const redirectPath = isTicketingApp ? 'events' : 'public/tickets/buy';

    let frontendHost: string;
    if (isTicketingApp && process.env.TICKETING_FRONTEND_URL) {
      frontendHost = process.env.TICKETING_FRONTEND_URL as string;
    } else {
      // Walk up the brand hierarchy to find a domain (organizer sub-brands inherit the parent domain)
      try {
        frontendHost = await getBrandFrontendUrl(event.brand_id);
      } catch {
        return res.status(404).send('Event not found');
      }
    }
    const frontendUrl = `${frontendHost}/${redirectPath}/${event.id}`;

    // Free only if every active ticket type is ₱0. Don't use event.ticket_price: it is stored
    // as 0 for events without in-house ticketing, where the real price is unknown.
    const ticketTypes: TicketType[] = (event as any).ticketTypes || [];
    const isFree = ticketTypes.length > 0 && ticketTypes.every(tt => Number(tt.price) === 0);

    // Generate meta tags for social sharing
    const siteName = event.brand?.brand_name || 'Melt Records';
    const title = isTicketingApp
      ? `${event.title}${siteName ? ' by ' + siteName : ''} | Your Scene`
      : `${isFree ? 'Register for' : 'Buy tickets to'} ${event.title}`;
    // Strip HTML tags from description (event descriptions may contain HTML markup)
    const rawDescription = event.description || `Get your tickets for ${event.title} at ${event.venue || 'this amazing event'}.`;
    const description = rawDescription.replace(/<[^>]*>/g, '').replace(/&[a-z]+;/gi, (e) => {
      const entities: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" };
      return entities[e] || e;
    }).trim();
    const image = event.poster_url || '';

    // Get display price from ticket types
    const priceDisplay = getEventDisplayPriceSync(event);

    // Generate structured data
    const structuredData = {
      "@context": "https://schema.org",
      "@type": "Event",
      "name": event.title,
      "description": description,
      "startDate": event.date_and_time,
      "location": {
        "@type": "Place",
        "name": event.venue
      },
      "image": event.poster_url,
      "offers": {
        "@type": "Offer",
        "price": priceDisplay.amount,
        "priceCurrency": "PHP",
        "availability": "https://schema.org/InStock",
        "url": frontendUrl
      },
      "organizer": {
        "@type": "Organization",
        "name": siteName
      }
    };

    // Generate SEO-optimized HTML for social media crawlers only
    const seoHTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>${title.replace(/"/g, '&quot;')}</title>
  <base href="/">
  <meta content='width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=0' name='viewport' />
  
  <!-- SEO Meta Tags for ${event.title.replace(/"/g, '&quot;')} -->
  <meta name="description" content="${description.replace(/"/g, '&quot;')}">
  
  <!-- Open Graph Meta Tags -->
  <meta property="og:title" content="${title.replace(/"/g, '&quot;')}">
  <meta property="og:description" content="${description.replace(/"/g, '&quot;')}">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="${siteName}">
  <meta property="og:url" content="${frontendUrl}">
  ${image ? `<meta property="og:image" content="${image}">` : ''}
  ${image ? `<meta property="og:image:width" content="1200">` : ''}
  ${image ? `<meta property="og:image:height" content="630">` : ''}
  
  <!-- Twitter Card Meta Tags -->
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${title.replace(/"/g, '&quot;')}">
  <meta name="twitter:description" content="${description.replace(/"/g, '&quot;')}">
  ${image ? `<meta name="twitter:image" content="${image}">` : ''}
  
  <!-- Canonical URL -->
  <link rel="canonical" href="${frontendUrl}">

  <!-- Structured Data -->
  <script type="application/ld+json">
${JSON.stringify(structuredData, null, 4)}
  </script>

  <!-- Auto-redirect for regular browsers (crawlers don't execute JS) -->
  <script>
    (function() {
      window.location.replace('${frontendUrl}');
    })();
  </script>

  <!-- Styles for crawler display -->
  <style>
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      margin: 0;
      padding: 20px;
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .container { 
      max-width: 500px; 
      background: white; 
      border-radius: 12px; 
      box-shadow: 0 20px 40px rgba(0,0,0,0.1); 
      overflow: hidden;
    }
    .poster { 
      width: 100%; 
      height: 300px; 
      object-fit: cover; 
    }
    .content { 
      padding: 30px; 
    }
    .title { 
      color: #1a1a1a; 
      margin: 0 0 15px 0; 
      font-size: 24px; 
      font-weight: 700; 
      line-height: 1.3;
    }
    .details { 
      color: #666; 
      line-height: 1.6; 
      font-size: 16px; 
      margin-bottom: 20px;
    }
    .detail-item {
      margin-bottom: 8px;
      display: flex;
      align-items: center;
    }
    .detail-icon {
      margin-right: 8px;
      font-size: 18px;
    }
    .price { 
      font-size: 20px; 
      font-weight: 700; 
      color: #10b981; 
      margin: 15px 0; 
    }
    .cta-button { 
      display: inline-block; 
      background: linear-gradient(45deg, #667eea, #764ba2); 
      color: white; 
      padding: 14px 28px; 
      text-decoration: none; 
      border-radius: 8px; 
      font-weight: 600; 
      font-size: 16px;
      transition: transform 0.2s;
    }
    .cta-button:hover {
      transform: translateY(-2px);
    }
  </style>
</head>
<body>
  <div class="container">
    ${image ? `<img src="${image}" alt="${event.title.replace(/"/g, '&quot;')}" class="poster">` : ''}
    <div class="content">
      <h1 class="title">${event.title}</h1>
      <div class="details">
        <div class="detail-item">
          <span class="detail-icon">📅</span>
          <span><strong>Date:</strong> ${new Date(event.date_and_time).toLocaleDateString('en-US', { 
            year: 'numeric', 
            month: 'long', 
            day: 'numeric',
            hour: 'numeric',
            minute: '2-digit'
          })}</span>
        </div>
        <div class="detail-item">
          <span class="detail-icon">📍</span>
          <span><strong>Venue:</strong> ${event.venue}</span>
        </div>
        ${event.description ? `
        <div class="detail-item" style="align-items: flex-start; margin-top: 15px;">
          <span class="detail-icon">📝</span>
          <div><strong>About:</strong><br>${event.description}</div>
        </div>` : ''}
      </div>
      <div class="price">🎫 ${priceDisplay.displayText}</div>
      <a href="${frontendUrl}" class="cta-button">🎟️ Get Your Tickets Now</a>
    </div>
  </div>
</body>
</html>`;

    res.setHeader('Content-Type', 'text/html');
    res.send(seoHTML);

  } catch (error) {
    console.error('Generate SEO page error:', error);
    res.status(500).send('Internal server error');
  }
};

// ─── Audience user like endpoints ─────────────────────────────────────────────

export const toggleEventLike = async (req: Request, res: Response) => {
  try {
    const audienceUser = (req as any).audienceUser as AudienceUser;
    const eventId = parseInt(req.params['eventId'] as string, 10);

    if (isNaN(eventId)) {
      return res.status(400).json({ error: 'Invalid event ID' });
    }

    const event = await Event.findOne({ where: { id: eventId, status: 'published' } });
    if (!event) {
      return res.status(404).json({ error: 'Event not found' });
    }

    const existing = await EventLike.findOne({
      where: { audience_user_id: audienceUser.id, event_id: eventId }
    });

    if (existing) {
      await existing.destroy();
    } else {
      await EventLike.create({ audience_user_id: audienceUser.id, event_id: eventId });
    }

    const likeCount = await EventLike.count({ where: { event_id: eventId } });
    return res.json({ liked: !existing, like_count: likeCount });
  } catch (error) {
    console.error('Toggle event like error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

export const getLikedEvents = async (req: Request, res: Response) => {
  try {
    const audienceUser = (req as any).audienceUser as AudienceUser;

    const likes = await EventLike.findAll({
      where: { audience_user_id: audienceUser.id },
      attributes: ['event_id'],
      raw: true
    });

    return res.json({ liked_event_ids: likes.map((l: any) => l.event_id) });
  } catch (error) {
    console.error('Get liked events error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

// ─── Audience user ticket endpoints ───────────────────────────────────────────

export const getAudienceTickets = async (req: Request, res: Response) => {
  try {
    const audienceUser = (req as any).audienceUser as AudienceUser;

    const tickets = await Ticket.findAll({
      where: { audience_user_id: audienceUser.id, status: 'Ticket sent.' },
      include: [
        {
          model: Event,
          as: 'event',
          where: { listed_on_ticketing: true, status: 'published' },
          required: true,
          include: [
            { model: Brand, as: 'brand', attributes: ['id', 'brand_name', 'brand_color', 'logo_url'], where: { is_active: true }, required: true }
          ],
        },
        { model: TicketType, as: 'ticketType', attributes: ['id', 'name'] },
      ],
      order: [['id', 'DESC']],
    });

    return res.json({ tickets });
  } catch (error) {
    console.error('getAudienceTickets error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

export const claimAudienceTickets = async (req: Request, res: Response) => {
  try {
    const audienceUser = (req as any).audienceUser as AudienceUser;
    const claimed_tickets_count = await claimTicketsByEmailInternal(audienceUser.id, audienceUser.email_address);
    return res.json({ claimed_tickets_count });
  } catch (error) {
    console.error('claimAudienceTickets error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
};
// Get brand information by domain
export const getBrandByDomain = async (req: Request, res: Response) => {
  try {
    const { domain } = req.params;

    if (!domain) {
      return res.status(400).json({ error: 'Domain is required' });
    }

    // Find domain and include brand information
    const domainRecord = await Domain.findOne({
      where: { 
        domain_name: domain
      },
      include: [{
        model: Brand,
        as: 'brand',
        attributes: [
          'id', 'brand_name', 'logo_url', 'brand_color', 'brand_website',
          'favicon_url', 'release_submission_url', 'catalog_prefix',
          'feature_music_workspace', 'feature_campaigns_workspace', 'feature_merch_workspace', 'feature_sublabels',
          'feature_artist_profiles', 'feature_music_releases', 'artist_custom_fields'
        ]
      }]
    });

    if (!domainRecord || !domainRecord.brand) {
      return res.status(404).json({ error: 'Brand not found for this domain' });
    }

    const brand = domainRecord.brand;
    res.json({
      domain: domainRecord.domain_name,
      brand: {
        id: brand.id,
        name: brand.brand_name,
        logo_url: brand.logo_url,
        brand_color: brand.brand_color,
        brand_website: brand.brand_website,
        favicon_url: brand.favicon_url,
        release_submission_url: brand.release_submission_url,
        catalog_prefix: brand.catalog_prefix,
        feature_music_workspace: brand.feature_music_workspace == null ? true : Boolean(brand.feature_music_workspace),
        feature_campaigns_workspace: brand.feature_campaigns_workspace == null ? true : Boolean(brand.feature_campaigns_workspace),
        feature_merch_workspace: Boolean(brand.feature_merch_workspace),
        feature_sublabels: brand.feature_sublabels == null ? true : Boolean(brand.feature_sublabels),
        feature_artist_profiles: brand.feature_artist_profiles == null ? true : Boolean(brand.feature_artist_profiles),
        feature_music_releases: brand.feature_music_releases == null ? true : Boolean(brand.feature_music_releases),
        is_ticketing_parent: process.env.TICKETING_PARENT_BRAND_ID ? brand.id === parseInt(process.env.TICKETING_PARENT_BRAND_ID) : false,
        artist_custom_fields: brand.artist_custom_fields || []
      }
    });
  } catch (error) {
    console.error('Get brand by domain error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Get all events for a domain (brand and its sublabels)
export const getAllEventsForDomain = async (req: Request, res: Response) => {
  try {
    const { domain } = req.params;

    // Find the brand by domain
    const domainRecord = await Domain.findOne({
      where: { domain_name: domain },
      include: [
        {
          model: Brand,
          as: 'brand',
          required: true
        }
      ]
    });

    if (!domainRecord || !domainRecord.brand) {
      return res.status(404).json({ error: 'Domain not found' });
    }

    const mainBrand = domainRecord.brand;

    if (!mainBrand.is_active) {
      return res.status(404).json({ error: 'Domain not found' });
    }

    // Get all descendant brands (sublabels) recursively
    const visitedBrandIds = new Set<number>([mainBrand.id]);
    const allBrands = [mainBrand];
    const queue = [mainBrand.id];
    while (queue.length > 0) {
      const parentIds = queue.splice(0, queue.length);
      const children = await Brand.findAll({
        where: { parent_brand: parentIds, is_active: true }
      });
      for (const child of children) {
        if (!visitedBrandIds.has(child.id)) {
          visitedBrandIds.add(child.id);
          allBrands.push(child);
          queue.push(child.id);
        }
      }
    }

    const brandIds = allBrands.map(brand => brand.id);

    // Get all events for these brands
    const events = await Event.findAll({
      where: {
        brand_id: { [Op.in]: brandIds },
        date_and_time: { [Op.gte]: new Date() }, // Only future events
        status: 'published', // Only published events
        listed_on_ticketing: true // Only events listed on the ticketing platform
      },
      include: [
        {
          model: Brand,
          as: 'brand',
          attributes: ['id', 'brand_name', 'brand_color', 'logo_url']
        },
        {
          model: TicketType,
          as: 'ticketTypes',
          attributes: ['id', 'name', 'price'],
          where: { disabled: false },
          required: false
        },
        {
          model: EventTag,
          as: 'tags',
          through: { attributes: [] },
          attributes: ['id', 'name', 'is_custom'],
          required: false
        },
        {
          model: EventDay,
          as: 'days',
          attributes: ['date_and_time'],
          required: false
        }
      ],
      order: [['date_and_time', 'ASC']]
    });

    // Get ticket counts for all events in one query
    const eventIds = events.map(e => e.id);
    const ticketCounts: Record<number, number> = {};
    if (eventIds.length > 0) {
      const countRows = await Ticket.findAll({
        attributes: [
          'event_id',
          [sequelize.fn('SUM', sequelize.col('number_of_entries')), 'total']
        ],
        where: {
          event_id: { [Op.in]: eventIds },
          status: { [Op.in]: ['Payment Confirmed', 'Ticket sent.'] }
        },
        group: ['event_id'],
        raw: true
      }) as any[];
      for (const row of countRows) {
        ticketCounts[row.event_id] = parseInt(row.total, 10) || 0;
      }
    }

    // Get like counts for all events in one query
    const likeCounts: Record<number, number> = {};
    if (eventIds.length > 0) {
      const likeCountRows = await EventLike.findAll({
        attributes: [
          'event_id',
          [sequelize.fn('COUNT', sequelize.col('id')), 'total']
        ],
        where: { event_id: { [Op.in]: eventIds } },
        group: ['event_id'],
        raw: true
      }) as any[];
      for (const row of likeCountRows) {
        likeCounts[row.event_id] = parseInt(row.total, 10) || 0;
      }
    }

    // Group events by brand
    const brandEvents = allBrands.map(brand => {
      const brandEventsFiltered = events
        .filter(event => event.brand_id === brand.id)
        .map(event => {
          const priceDisplay = getEventDisplayPriceSync(event);
          return {
            id: event.id,
            title: event.title,
            date_and_time: event.date_and_time,
            venue: event.venue,
            poster_url: event.poster_url,
            ticket_price: priceDisplay.amount,
            ticket_price_display: priceDisplay.displayText,
            ticket_naming: event.ticket_naming,
            buy_shortlink: event.buy_shortlink,
            is_closed: new Date() > resolveEventCloseTime(event),
            tickets_sold: event.show_attendee_count !== false ? (ticketCounts[event.id] || 0) : undefined,
            event_type: event.event_type || null,
            tags: (event as any).tags || [],
            ticketing_enabled: event.ticketing_enabled !== false,
            external_ticket_link: event.external_ticket_link || null,
            like_count: likeCounts[event.id] || 0
          };
        });

      return {
        id: brand.id,
        name: brand.brand_name,
        color: brand.brand_color,
        logo_url: brand.logo_url,
        events: brandEventsFiltered
      };
    }).filter(brand => brand.events.length > 0); // Only include brands with events

    res.json({
      brands: brandEvents
    });

  } catch (error) {
    console.error('Get all events for domain error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const getTicketingEvents = async (req: Request, res: Response) => {
  try {
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const events = await Event.findAll({
      where: {
        status: 'published',
        listed_on_ticketing: true,
        [Op.and]: sequelize.literal(
          `("Event"."date_and_time" >= ${sequelize.escape(startOfToday)} OR EXISTS (SELECT 1 FROM event_day ed WHERE ed.event_id = "Event"."id" AND ed.date_and_time >= ${sequelize.escape(startOfToday)}))`
        ),
      },
      include: [
        {
          model: Brand,
          as: 'brand',
          attributes: ['id', 'brand_name', 'brand_color', 'logo_url'],
          where: { is_active: true },
          required: true,
        },
        {
          model: TicketType,
          as: 'ticketTypes',
          attributes: ['id', 'name', 'price'],
          where: { disabled: false },
          required: false,
        },
        {
          model: EventTag,
          as: 'tags',
          through: { attributes: [] },
          attributes: ['id', 'name', 'is_custom'],
          required: false,
        },
        {
          model: EventDay,
          as: 'days',
          attributes: ['id', 'date_and_time', 'label'],
          required: false,
        },
      ],
      order: [['date_and_time', 'ASC']],
    });

    const eventIds = events.map(e => e.id);
    const ticketCounts: Record<number, number> = {};
    if (eventIds.length > 0) {
      const countRows = await Ticket.findAll({
        attributes: [
          'event_id',
          [sequelize.fn('SUM', sequelize.col('number_of_entries')), 'total'],
        ],
        where: {
          event_id: { [Op.in]: eventIds },
          status: { [Op.in]: ['Payment Confirmed', 'Ticket sent.'] },
        },
        group: ['event_id'],
        raw: true,
      }) as any[];
      for (const row of countRows) {
        ticketCounts[row.event_id] = parseInt(row.total, 10) || 0;
      }
    }

    const likeCounts: Record<number, number> = {};
    if (eventIds.length > 0) {
      const likeCountRows = await EventLike.findAll({
        attributes: [
          'event_id',
          [sequelize.fn('COUNT', sequelize.col('id')), 'total'],
        ],
        where: { event_id: { [Op.in]: eventIds } },
        group: ['event_id'],
        raw: true,
      }) as any[];
      for (const row of likeCountRows) {
        likeCounts[row.event_id] = parseInt(row.total, 10) || 0;
      }
    }

    // Batch-fetch accepted brand collaborators for all events
    const collabsByEvent: Record<number, string[]> = {};
    if (eventIds.length > 0) {
      const collabRows = await EventBrandCollaboration.findAll({
        where: { event_id: { [Op.in]: eventIds }, status: 'Accepted' },
        include: [{ model: Brand, as: 'brand', attributes: ['id', 'brand_name'] }],
      });
      for (const row of collabRows) {
        const brand = (row as any).brand;
        if (!brand) continue;
        if (!collabsByEvent[row.event_id]) collabsByEvent[row.event_id] = [];
        collabsByEvent[row.event_id].push(brand.brand_name);
      }
    }

    const result = events.map(event => {
      const priceDisplay = getEventDisplayPriceSync(event);
      const brand = (event as any).brand;
      return {
        id: event.id,
        title: event.title,
        date_and_time: event.date_and_time,
        venue: event.venue,
        poster_url: event.poster_url,
        ticket_price: priceDisplay.amount,
        ticket_price_display: priceDisplay.displayText,
        ticket_naming: event.ticket_naming,
        buy_shortlink: event.buy_shortlink,
        is_closed: new Date() > resolveEventCloseTime(event),
        tickets_sold: event.show_attendee_count !== false ? (ticketCounts[event.id] || 0) : undefined,
        event_type: event.event_type || null,
        tags: (event as any).tags || [],
        ticketing_enabled: event.ticketing_enabled !== false,
        external_ticket_link: event.external_ticket_link || null,
        like_count: likeCounts[event.id] || 0,
        brand_name: brand?.brand_name || null,
        brand_id: brand?.id || null,
        co_organizer_names: collabsByEvent[event.id] || [],
        days: ((event as any).days || [])
          .sort((a: any, b: any) => new Date(a.date_and_time).getTime() - new Date(b.date_and_time).getTime())
          .map((d: any) => ({ id: d.id, date_and_time: d.date_and_time, label: d.label || null })),
      };
    });

    return res.json({ events: result });
  } catch (error) {
    console.error('getTicketingEvents error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

const toTagSlug = (name: string) =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export const getEventsByTag = async (req: Request, res: Response) => {
  try {
    const { tagSlugOrId } = req.params;
    const parsedId = parseInt(tagSlugOrId as string, 10);
    const pastPage = Math.max(1, parseInt(req.query.past_page as string, 10) || 1);
    const pastPerPage = Math.min(50, Math.max(1, parseInt(req.query.past_per_page as string, 10) || 12));

    // Find the tag by id or by name slug
    let tag: EventTag | null = null;
    if (!isNaN(parsedId)) {
      tag = await EventTag.findByPk(parsedId);
    }
    if (!tag) {
      const allTags = await EventTag.findAll();
      tag = allTags.find(t => toTagSlug(t.name) === tagSlugOrId) || null;
    }
    if (!tag) {
      return res.status(404).json({ error: 'Tag not found' });
    }

    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    const baseInclude = [
      {
        model: Brand,
        as: 'brand',
        attributes: ['id', 'brand_name', 'brand_color', 'logo_url'],
        where: { is_active: true },
        required: true,
      },
      {
        model: TicketType,
        as: 'ticketTypes',
        attributes: ['id', 'name', 'price'],
        where: { disabled: false },
        required: false,
      },
      {
        model: EventTag,
        as: 'tags',
        through: { attributes: [] },
        attributes: ['id', 'name', 'is_custom'],
        required: false,
      },
      {
        model: EventDay,
        as: 'days',
        attributes: ['id', 'date_and_time', 'label'],
        required: false,
      },
    ];

    const tagId = tag.id;

    const upcomingEvents = await Event.findAll({
      where: {
        status: 'published',
        listed_on_ticketing: true,
        [Op.and]: sequelize.literal(
          `EXISTS (SELECT 1 FROM event_tag_mapping etm WHERE etm.event_id = "Event"."id" AND etm.tag_id = ${tagId})` +
          ` AND ("Event"."date_and_time" >= ${sequelize.escape(startOfToday)} OR EXISTS (SELECT 1 FROM event_day ed WHERE ed.event_id = "Event"."id" AND ed.date_and_time >= ${sequelize.escape(startOfToday)}))`
        ),
      },
      include: baseInclude,
      order: [['date_and_time', 'ASC']],
    });

    const { count: pastTotal, rows: pastEvents } = await Event.findAndCountAll({
      where: {
        status: 'published',
        listed_on_ticketing: true,
        [Op.and]: sequelize.literal(
          `EXISTS (SELECT 1 FROM event_tag_mapping etm WHERE etm.event_id = "Event"."id" AND etm.tag_id = ${tagId})` +
          ` AND "Event"."date_and_time" < ${sequelize.escape(startOfToday)}` +
          ` AND NOT EXISTS (SELECT 1 FROM event_day ed WHERE ed.event_id = "Event"."id" AND ed.date_and_time >= ${sequelize.escape(startOfToday)})`
        ),
      },
      include: baseInclude,
      order: [['date_and_time', 'DESC']],
      limit: pastPerPage,
      offset: (pastPage - 1) * pastPerPage,
      distinct: true,
    });

    const allEvents = [...upcomingEvents, ...pastEvents];
    const eventIds = allEvents.map(e => e.id);

    const ticketCounts: Record<number, number> = {};
    if (eventIds.length > 0) {
      const countRows = await Ticket.findAll({
        attributes: ['event_id', [sequelize.fn('SUM', sequelize.col('number_of_entries')), 'total']],
        where: { event_id: { [Op.in]: eventIds }, status: { [Op.in]: ['Payment Confirmed', 'Ticket sent.'] } },
        group: ['event_id'],
        raw: true,
      }) as any[];
      for (const row of countRows) {
        ticketCounts[row.event_id] = parseInt(row.total, 10) || 0;
      }
    }

    const likeCounts: Record<number, number> = {};
    if (eventIds.length > 0) {
      const likeRows = await EventLike.findAll({
        attributes: ['event_id', [sequelize.fn('COUNT', sequelize.col('id')), 'total']],
        where: { event_id: { [Op.in]: eventIds } },
        group: ['event_id'],
        raw: true,
      }) as any[];
      for (const row of likeRows) {
        likeCounts[row.event_id] = parseInt(row.total, 10) || 0;
      }
    }

    const mapEvent = (event: Event) => {
      const priceDisplay = getEventDisplayPriceSync(event);
      const brand = (event as any).brand;
      return {
        id: event.id,
        title: event.title,
        date_and_time: event.date_and_time,
        venue: event.venue,
        poster_url: event.poster_url,
        ticket_price: priceDisplay.amount,
        ticket_price_display: priceDisplay.displayText,
        ticket_naming: event.ticket_naming,
        buy_shortlink: event.buy_shortlink,
        is_closed: new Date() > resolveEventCloseTime(event),
        tickets_sold: event.show_attendee_count !== false ? (ticketCounts[event.id] || 0) : undefined,
        event_type: event.event_type || null,
        tags: (event as any).tags || [],
        ticketing_enabled: event.ticketing_enabled !== false,
        external_ticket_link: event.external_ticket_link || null,
        like_count: likeCounts[event.id] || 0,
        brand_name: brand?.brand_name || null,
        brand_id: brand?.id || null,
        days: ((event as any).days || [])
          .sort((a: any, b: any) => new Date(a.date_and_time).getTime() - new Date(b.date_and_time).getTime())
          .map((d: any) => ({ id: d.id, date_and_time: d.date_and_time, label: d.label || null })),
      };
    };

    return res.json({
      tag: { id: tag.id, name: tag.name, slug: toTagSlug(tag.name) },
      upcoming: upcomingEvents.map(mapEvent),
      past: pastEvents.map(mapEvent),
      past_total: pastTotal,
      past_page: pastPage,
      past_per_page: pastPerPage,
    });
  } catch (error) {
    console.error('getEventsByTag error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

// Get event recommendations for a given event (same city, ≥2 matching tags)
export const getEventRecommendations = async (req: Request, res: Response) => {
  try {
    const eventId = parseInt(req.params.id as string, 10);
    if (!eventId || isNaN(eventId)) return res.status(400).json({ error: 'Invalid event id' });

    const limitParam = req.query.limit ? parseInt(req.query.limit as string, 10) : 2;
    const limit = isNaN(limitParam) || limitParam < 1 ? 2 : Math.min(limitParam, 20);
    const recommendations = await getRecommendedEventsForEvent(eventId, limit);
    const data = recommendations.map(event => ({
      id: event.id,
      title: event.title,
      date_and_time: event.date_and_time,
      venue: event.venue,
      venue_city: event.venue_city,
      poster_url: event.poster_url || null,
      buy_shortlink: event.buy_shortlink || null,
      external_ticket_link: event.external_ticket_link || null,
      tags: ((event as any).tags || []).map((t: any) => ({ id: t.id, name: t.name })),
      brand: { id: (event as any).brand?.id, name: (event as any).brand?.brand_name }
    }));

    res.json({ recommendations: data });
  } catch (error) {
    console.error('getEventRecommendations error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Generate SEO page for public events listing
export const generateEventsListSEOPage = async (req: Request, res: Response) => {
  try {
    const { domain } = req.params;
    
    // Find the brand by domain
    const domainRecord = await Domain.findOne({
      where: { domain_name: domain },
      include: [
        {
          model: Brand,
          as: 'brand',
          required: true
        }
      ]
    });

    if (!domainRecord || !domainRecord.brand) {
      return res.status(404).send('Domain not found');
    }

    const mainBrand = domainRecord.brand;

    // Get all descendant brands (sublabels) recursively
    const visitedBrandIds2 = new Set<number>([mainBrand.id]);
    const allBrands = [mainBrand];
    const queue = [mainBrand.id];
    while (queue.length > 0) {
      const parentIds = queue.splice(0, queue.length);
      const children = await Brand.findAll({
        where: { parent_brand: parentIds }
      });
      for (const child of children) {
        if (!visitedBrandIds2.has(child.id)) {
          visitedBrandIds2.add(child.id);
          allBrands.push(child);
          queue.push(child.id);
        }
      }
    }

    const brandIds = allBrands.map(brand => brand.id);

    // Get latest events for SEO
    const events = await Event.findAll({
      where: {
        brand_id: { [Op.in]: brandIds },
        date_and_time: { [Op.gte]: new Date() }, // Only future events
        status: 'published' // Only published events
      },
      include: [
        {
          model: Brand,
          as: 'brand',
          attributes: ['id', 'brand_name', 'brand_color', 'logo_url']
        },
        {
          model: TicketType,
          as: 'ticketTypes',
          attributes: ['id', 'name', 'price'],
          where: { disabled: false }
        }
      ],
      order: [['date_and_time', 'ASC']],
      limit: 10 // Limit for SEO purposes
    });

    // Find the latest event with a poster for og:image
    let latestEventPoster = '';
    for (const event of events) {
      const isTimeClosed = new Date() > new Date(event.close_time || event.date_and_time);
      
      // Check if sold out (if max_tickets is set)
      let isSoldOut = false;
      if (event.max_tickets && event.max_tickets > 0) {
        const ticketsSold = await getTotalTicketsSold(event.id);
        isSoldOut = ticketsSold >= event.max_tickets;
      }
      
      const isClosed = isTimeClosed || isSoldOut;
      
      if (event.poster_url && !isClosed) {
        latestEventPoster = event.poster_url;
        break;
      }
    }

    // Generate meta tags for social sharing
    const title = `Live Music Directory by ${mainBrand.brand_name}`;
    const description = `Check out upcoming events from ${mainBrand.brand_name} and affiliated labels. Get your tickets now!`;
    const siteName = mainBrand.brand_name;
    const frontendUrl = `https://${domain}/public/events`;

    // Generate structured data for events listing
    const structuredData = {
      "@context": "https://schema.org",
      "@type": "ItemList",
      "name": title,
      "description": description,
      "numberOfItems": events.length,
      "itemListElement": events.slice(0, 5).map((event, index) => {
        const priceDisplay = getEventDisplayPriceSync(event);
        return {
          "@type": "Event",
          "position": index + 1,
          "name": event.title,
          "startDate": event.date_and_time,
          "location": {
            "@type": "Place",
            "name": event.venue
          },
          "image": event.poster_url,
          "offers": {
            "@type": "Offer",
            "price": priceDisplay.amount,
            "priceCurrency": "PHP",
            "availability": "https://schema.org/InStock",
            "url": `https://${domain}/public/tickets/buy/${event.id}`
          },
          "organizer": {
            "@type": "Organization",
            "name": event.brand?.brand_name || siteName
          }
        };
      })
    };

    // Generate SEO-optimized HTML
    const seoHTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>${title.replace(/"/g, '&quot;')}</title>
  <base href="/">
  <meta content='width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=0' name='viewport' />
  
  <!-- SEO Meta Tags for ${mainBrand.brand_name} Events -->
  <meta name="description" content="${description.replace(/"/g, '&quot;')}">
  
  <!-- Open Graph Meta Tags -->
  <meta property="og:title" content="${title.replace(/"/g, '&quot;')}">
  <meta property="og:description" content="${description.replace(/"/g, '&quot;')}">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="${siteName}">
  <meta property="og:url" content="${frontendUrl}">
  ${latestEventPoster ? `<meta property="og:image" content="${latestEventPoster}">` : ''}
  ${latestEventPoster ? `<meta property="og:image:width" content="1200">` : ''}
  ${latestEventPoster ? `<meta property="og:image:height" content="630">` : ''}
  
  <!-- Twitter Card Meta Tags -->
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${title.replace(/"/g, '&quot;')}">
  <meta name="twitter:description" content="${description.replace(/"/g, '&quot;')}">
  ${latestEventPoster ? `<meta name="twitter:image" content="${latestEventPoster}">` : ''}
  
  <!-- Canonical URL -->
  <link rel="canonical" href="${frontendUrl}">

  <!-- Structured Data -->
  <script type="application/ld+json">
${JSON.stringify(structuredData, null, 4)}
  </script>

  <!-- Auto-redirect for regular users (crawlers don't execute JS) -->
  <script>
    (function() {
      const userAgent = navigator.userAgent.toLowerCase();
      const isCrawler = /facebookexternalhit|twitterbot|linkedinbot|whatsapp|telegrambot|slackbot|discordbot|applebot|googlebot|bingbot|linktreebot|linktree/i.test(userAgent);

      if (!isCrawler) {
        window.location.replace('${frontendUrl}');
      }
    })();
  </script>
  
  <!-- Styles for crawler display -->
  <style>
    body { 
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; 
      margin: 0; 
      padding: 20px; 
      background: linear-gradient(to bottom, #6c757d 0%, #ffffff 100%);
      min-height: 100vh;
    }
    .container { 
      max-width: 800px; 
      margin: 0 auto;
      background: white; 
      border-radius: 12px; 
      box-shadow: 0 20px 40px rgba(0,0,0,0.1); 
      overflow: hidden;
      padding: 2rem;
    }
    .header {
      text-align: center;
      margin-bottom: 2rem;
      color: #495057;
    }
    .events-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(250px, 1fr));
      gap: 1.5rem;
    }
    .event-card {
      border: 1px solid #dee2e6;
      border-radius: 8px;
      overflow: hidden;
      background: #f8f9fa;
    }
    .event-poster {
      width: 100%;
      height: 200px;
      object-fit: cover;
    }
    .event-details {
      padding: 1rem;
    }
    .event-title {
      font-weight: 600;
      margin-bottom: 0.5rem;
      color: #2c3e50;
    }
    .event-info {
      font-size: 0.9rem;
      color: #6c757d;
      margin-bottom: 0.25rem;
    }
    .event-price {
      font-weight: 600;
      color: #28a745;
    }
    .cta {
      text-align: center;
      margin-top: 2rem;
      padding: 2rem;
      background: #f8f9fa;
      border-radius: 8px;
    }
    .cta a {
      display: inline-block;
      padding: 1rem 2rem;
      background: #007bff;
      color: white;
      text-decoration: none;
      border-radius: 6px;
      font-weight: 600;
    }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <h1>${title}</h1>
      <p>${description}</p>
    </div>
    
    <div class="events-grid">
      ${events.slice(0, 6).map(event => {
        const priceDisplay = getEventDisplayPriceSync(event);
        return `
        <div class="event-card">
          ${event.poster_url ? `<img src="${event.poster_url}" alt="${event.title}" class="event-poster">` : ''}
          <div class="event-details">
            <div class="event-title">${event.title}</div>
            <div class="event-info">${new Date(event.date_and_time).toLocaleDateString('en-US', {
              weekday: 'short',
              year: 'numeric',
              month: 'short',
              day: 'numeric'
            })}</div>
            <div class="event-info">${event.venue}</div>
            <div class="event-price">${priceDisplay.displayText}</div>
          </div>
        </div>
      `;
      }).join('')}
    </div>
    
    <div class="cta">
      <p>View all events and get your tickets!</p>
      <a href="${frontendUrl}">Browse All Events</a>
    </div>
  </div>
</body>
</html>`;

    res.setHeader('Content-Type', 'text/html');
    res.send(seoHTML);

  } catch (error) {
    console.error('Generate events list SEO page error:', error);
    res.status(500).send('Internal server error');
  }
};

// Get public release player data
export const getReleasePlayer = async (req: Request, res: Response) => {
  try {
    const { artistId, releaseId } = req.params;
    const artistIdNum = parseInt(artistId as string, 10);
    const releaseIdNum = parseInt(releaseId as string, 10);

    if (isNaN(artistIdNum) || isNaN(releaseIdNum)) {
      return res.status(400).json({ error: 'Invalid parameters' });
    }

    const requestDomain = getRequestDomain(req);

    // Get artist with brand/domain info for validation
    const artist = await Artist.findOne({
      where: { id: artistIdNum },
      include: [
        {
          model: Brand,
          as: 'brand',
          attributes: ['id', 'brand_name', 'brand_color', 'logo_url'],
          include: [
            {
              model: Domain,
              as: 'domains',
              attributes: ['domain_name']
            }
          ]
        }
      ],
      attributes: ['id', 'name', 'brand_id', 'epk_template']
    });

    if (!artist) {
      return res.status(404).json({ error: 'Not found' });
    }

    // Validate domain against artist's brand
    if (artist.brand && artist.brand.domains && requestDomain) {
      const brandDomains = artist.brand.domains.map((d: any) => d.domain_name);
      if (!brandDomains.includes(requestDomain)) {
        return res.status(404).json({ error: 'Not found' });
      }
    } else {
      return res.status(404).json({ error: 'Not found' });
    }

    // Get release, verifying it belongs to the same brand and is associated with this artist
    const release = await Release.findOne({
      where: {
        id: releaseIdNum,
        brand_id: artist.brand_id
      },
      include: [
        {
          model: Artist,
          as: 'artists',
          where: { id: artistIdNum },
          attributes: [],
          through: { attributes: [] }
        },
        {
          model: Song,
          as: 'songs',
          attributes: ['id', 'title', 'audio_file', 'duration'],
          through: { attributes: ['track_number'] }
        }
      ],
      attributes: ['id', 'title', 'cover_art', 'release_date', 'description', 'status']
    });

    if (!release) {
      return res.status(404).json({ error: 'Not found' });
    }

    const songs = ((release as any).songs || [])
      .map((song: any) => ({
        ...song.toJSON ? song.toJSON() : song,
        track_number: song.release_song?.track_number ?? song.track_number
      }))
      .sort((a: any, b: any) => (a.track_number || 0) - (b.track_number || 0))
      .map((song: any) => ({
      id: song.id,
      title: song.title,
      track_number: song.track_number,
      has_audio: !!song.audio_file,
      duration: song.duration
    }));

    res.json({
      release: {
        id: release.id,
        title: release.title,
        cover_art_url: release.cover_art,
        release_date: release.release_date,
        description: release.description,
        status: release.status
      },
      songs,
      artist: {
        id: artist.id,
        name: artist.name,
        has_epk: !!(artist as any).epk_template && (artist as any).epk_template !== 0
      },
      brand: {
        id: artist.brand.id,
        name: artist.brand.brand_name,
        color: artist.brand.brand_color,
        logo_url: artist.brand.logo_url
      }
    });
  } catch (error) {
    console.error('Get release player error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Get public EPK (Electronic Press Kit) for an artist
export const getArtistEPK = async (req: Request, res: Response) => {
  try {
    const { artist_id } = req.params;
    const artistId = parseInt(artist_id as string, 10);

    if (isNaN(artistId)) {
      return res.status(400).json({ error: 'Invalid artist ID' });
    }

    // Extract domain from request for multibrand validation
    const requestDomain = getRequestDomain(req);

    // Get artist with brand and domain information for validation
    const artist = await Artist.findOne({
      where: { id: artistId },
      include: [
        {
          model: Brand,
          as: 'brand',
          attributes: ['id', 'brand_name', 'brand_color', 'logo_url'],
          include: [
            {
              model: Domain,
              as: 'domains',
              attributes: ['domain_name']
            }
          ]
        }
      ],
      attributes: [
        'id',
        'name',
        'bio',
        'profile_photo',
        'instagram_handle',
        'facebook_handle',
        'twitter_handle',
        'tiktok_handle',
        'youtube_channel',
        'website_page_url',
        'epk_template',
        'band_members',
        'status',
        'brand_id'
      ]
    });

    if (!artist) {
      return res.status(404).json({ error: 'Artist not found' });
    }

    // Validate that the artist belongs to the brand associated with the current domain
    if (artist.brand && artist.brand.domains && requestDomain) {
      const artistBrandDomains = artist.brand.domains.map((d: any) => d.domain_name);
      const isDomainValid = artistBrandDomains.includes(requestDomain);
      
      if (!isDomainValid) {
        return res.status(404).json({ error: 'Artist not found' });
      }
    } else {
      // Fail securely: if we cannot validate brand/domain, deny access
      return res.status(404).json({ error: 'Artist not found' });
    }

    const lockedIds = await getLockedArtistIds((artist as any).brand_id);
    if (
      artist.epk_template === 0 ||
      (artist as any).status === 'Inactive' ||
      lockedIds.has(artistId)
    ) {
      return res.status(404).json({ error: 'EPK is not available for this artist' });
    }

    // Get artist's media gallery using ArtistImage model
    // Exclude images marked as exclude_from_epk
    const gallery = await ArtistImage.findAll({
      where: {
        artist_id: artistId,
        exclude_from_epk: false
      },
      attributes: ['id', 'path', 'credits', 'date_uploaded'],
      order: [['display_order', 'ASC'], ['date_uploaded', 'DESC']]
    });

    // Get artist's releases using the proper many-to-many relationship
    // Exclude releases marked as exclude_from_epk
    // Only show Live and Pending releases publicly
    const releases = await Release.findAll({
      where: {
        exclude_from_epk: false,
        status: ['Live', 'Pending']
      },
      include: [
        {
          model: Artist,
          as: 'artists',
          where: { id: artistId },
          attributes: [],
          through: { attributes: [] } // Don't include junction table data
        },
        {
          model: Song,
          as: 'songs',
          attributes: ['id', 'title', 'audio_file'],
          through: { attributes: ['track_number'] },
          required: false // LEFT JOIN - include releases even without songs
        }
      ],
      attributes: [
        'id',
        'title',
        'description',
        'cover_art',
        'release_date',
        'status',
        'spotify_link',
        'apple_music_link',
        'youtube_link'
      ],
      order: [
        ['release_date', 'DESC']
      ]
    });

    // Format the response
    const epkData = {
      artist: {
        id: artist.id,
        name: artist.name,
        bio: artist.bio,
        profile_photo: artist.profile_photo,
        epk_template: artist.epk_template || 1,
        band_members: artist.band_members,
        social_media: {
          instagram: artist.instagram_handle,
          facebook: artist.facebook_handle,
          twitter: artist.twitter_handle,
          youtube: artist.youtube_channel,
          tiktok: artist.tiktok_handle,
          website: artist.website_page_url
        }
      },
      brand: artist.brand ? {
        id: artist.brand.id,
        name: artist.brand.brand_name,
        color: artist.brand.brand_color,
        logo_url: artist.brand.logo_url
      } : null,
      gallery: gallery.map(item => ({
        id: item.id,
        image_url: item.path,
        caption: item.credits
      })),
      releases: releases.map(release => ({
        id: release.id,
        title: release.title,
        description: release.description,
        cover_art_url: release.cover_art,
        release_date: release.release_date,
        status: release.status,
        release_type: 'Release', // Default since not in model
        streaming_links: {
          spotify: release.spotify_link,
          apple_music: release.apple_music_link,
          youtube: release.youtube_link,
          soundcloud: null,
          bandcamp: null
        },
        songs: ((release as any).songs || [])
          .map((song: any) => ({
            id: song.id,
            title: song.title,
            track_number: song.release_song?.track_number ?? song.track_number,
            has_audio: !!song.audio_file
          }))
          .sort((a: any, b: any) => (a.track_number || 0) - (b.track_number || 0))
      }))
    };

    res.json(epkData);

  } catch (error) {
    console.error('Get artist EPK error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Generate SEO page on-demand for social media crawlers (Artist EPK)
export const generateArtistEPKSEOPage = async (req: Request, res: Response) => {
  try {
    const artistId = parseInt(req.params.id as string, 10);
    
    if (isNaN(artistId)) {
      return res.status(404).send('Artist not found');
    }

    // Get artist details with brand information (no domain validation for SEO pages)
    const artist = await Artist.findOne({
      where: { id: artistId },
      include: [
        {
          model: Brand,
          as: 'brand',
          include: [{
            model: Domain,
            as: 'domains',
            attributes: ['domain_name']
          }]
        }
      ]
    });

    if (!artist) {
      return res.status(404).send('Artist not found');
    }

    // SEO page is not available for inactive or locked artists
    if ((artist as any).status === 'Inactive') {
      return res.status(404).send('Artist not found');
    }
    const lockedIdsForSEO = await getLockedArtistIds((artist as any).brand_id);
    if (lockedIdsForSEO.has(artistId)) {
      return res.status(404).send('Artist not found');
    }

    // Generate meta tags for social sharing
    const title = `${artist.name} - Electronic Press Kit`;
    const description = artist.bio 
      ? artist.bio.replace(/<[^>]*>/g, '').substring(0, 160) + '...'
      : `Check out ${artist.name}'s music, bio, and latest releases.`;
    const image = artist.profile_photo 
      ? (artist.profile_photo.startsWith('http') ? artist.profile_photo : getS3PublicUrl(process.env.S3_BUCKET || 'melt-records-assets', artist.profile_photo))
      : '';
    const siteName = artist.brand?.brand_name || 'Melt Records';
    
    // Use the brand's primary domain for the frontend URL
    const brandDomain = artist.brand?.domains?.[0]?.domain_name;
    if (!brandDomain) {
      return res.status(500).json({ error: 'No domain configured for this brand' });
    }
    const frontendUrl = `https://${brandDomain}/public/epk/${artist.id}`;

    // Generate structured data for Artist/MusicGroup
    const structuredData = {
      "@context": "https://schema.org",
      "@type": "MusicGroup",
      "name": artist.name,
      "description": description,
      "image": image,
      "url": frontendUrl,
      "sameAs": [
        artist.website_page_url,
        artist.instagram_handle ? `https://instagram.com/${artist.instagram_handle.replace('@', '')}` : null,
        artist.facebook_handle ? `https://facebook.com/${artist.facebook_handle}` : null,
        artist.twitter_handle ? `https://twitter.com/${artist.twitter_handle.replace('@', '')}` : null,
        artist.tiktok_handle ? `https://tiktok.com/@${artist.tiktok_handle.replace('@', '')}` : null,
        artist.youtube_channel
      ].filter(Boolean),
      "recordLabel": {
        "@type": "Organization",
        "name": siteName
      }
    };

    // Generate SEO-optimized HTML
    const seoHTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>${title.replace(/"/g, '&quot;')}</title>
  <base href="/">
  <meta content='width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=0' name='viewport' />
  
  <!-- SEO Meta Tags for ${artist.name.replace(/"/g, '&quot;')} -->
  <meta name="description" content="${description.replace(/"/g, '&quot;')}">
  
  <!-- Open Graph Meta Tags -->
  <meta property="og:title" content="${title.replace(/"/g, '&quot;')}">
  <meta property="og:description" content="${description.replace(/"/g, '&quot;')}">
  <meta property="og:type" content="profile">
  <meta property="og:site_name" content="${siteName}">
  <meta property="og:url" content="${frontendUrl}">
  ${image ? `<meta property="og:image" content="${image}">` : ''}
  ${image ? `<meta property="og:image:width" content="1200">` : ''}
  ${image ? `<meta property="og:image:height" content="630">` : ''}
  
  <!-- Twitter Card Meta Tags -->
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${title.replace(/"/g, '&quot;')}">
  <meta name="twitter:description" content="${description.replace(/"/g, '&quot;')}">
  ${image ? `<meta name="twitter:image" content="${image}">` : ''}
  
  <!-- Canonical URL -->
  <link rel="canonical" href="${frontendUrl}">

  <!-- Structured Data -->
  <script type="application/ld+json">
${JSON.stringify(structuredData, null, 4)}
  </script>

  <link rel="icon" type="image/x-icon" href="${artist.brand?.favicon_url || '/favicon.ico'}">
</head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; margin: 0; padding: 20px; background: linear-gradient(to bottom, ${artist.brand?.brand_color || '#667eea'} 0%, #ffffff 100%); min-height: 100vh;">
  <div style="max-width: 800px; margin: 0 auto; background: white; border-radius: 12px; box-shadow: 0 20px 40px rgba(0,0,0,0.1); overflow: hidden; padding: 2rem;">
    <div style="text-align: center; margin-bottom: 2rem;">
      ${image ? `<img src="${image}" alt="${artist.name}" style="width: 200px; height: 200px; border-radius: 50%; object-fit: cover; margin-bottom: 1rem; border: 4px solid white; box-shadow: 0 8px 25px rgba(0,0,0,0.15);">` : ''}
      <h1 style="color: #2c3e50; margin: 1rem 0;">${artist.name}</h1>
      ${artist.brand ? `<span style="display: inline-block; padding: 0.5rem 1rem; border-radius: 20px; background: ${artist.brand.brand_color || '#667eea'}; color: white; font-weight: 600; font-size: 0.9rem; text-transform: uppercase;">${siteName}</span>` : ''}
    </div>
    
    ${artist.bio ? `
    <div style="margin-bottom: 2rem;">
      <h2 style="color: #2c3e50; border-bottom: 2px solid ${artist.brand?.brand_color || '#667eea'}; padding-bottom: 0.5rem;">About</h2>
      <div style="line-height: 1.7; color: #495057;">${artist.bio}</div>
    </div>
    ` : ''}
    
    <div style="text-align: center; margin-top: 2rem;">
      <p style="color: #6c757d;">This is a preview for social media crawlers.</p>
      <p><a href="${frontendUrl}" style="color: ${artist.brand?.brand_color || '#667eea'}; text-decoration: none; font-weight: 600;">View Full EPK →</a></p>
    </div>
    
    <div style="text-align: center; margin-top: 3rem; padding-top: 2rem; border-top: 1px solid #dee2e6;">
      <p style="font-size: 12px; color: #6c757d;">Powered by <a href="https://spindly.app" target="_blank" rel="noopener" style="color: inherit; text-decoration: underline;">Spindly</a></p>
    </div>
  </div>
  
  <script>
    // Redirect non-crawlers immediately
    if (!/bot|crawler|spider|crawling/i.test(navigator.userAgent)) {
      window.location.href = '${frontendUrl}';
    }
  </script>
</body>
</html>`;

    res.set('Content-Type', 'text/html');
    res.send(seoHTML);
    
  } catch (error) {
    console.error('Generate artist EPK SEO page error:', error);
    res.status(500).send('Internal server error');
  }
};

// Stream audio for public EPK (no authentication required, but validated against artist/brand)
export const streamPublicAudio = async (req: Request, res: Response) => {
  try {
    const songId = parseInt(req.params.songId as string, 10);
    const artistId = parseInt(req.params.artistId as string, 10);

    if (isNaN(songId) || isNaN(artistId)) {
      return res.status(400).json({ error: 'Invalid parameters' });
    }

    // Extract domain from request for multibrand validation
    const requestDomain = getRequestDomain(req);

    // Find song and verify it belongs to a release associated with the specified artist
    // Also get the artist's brand and domains for CORS validation
    const song = await Song.findOne({
      where: { id: songId },
      include: [
        {
          model: Release,
          as: 'releases',
          through: { attributes: [] },
          required: true,
          attributes: ['id', 'title', 'brand_id'], // Include brand_id for validation
          include: [
            {
              model: Artist,
              as: 'artists',
              where: { id: artistId },
              attributes: ['id', 'name', 'brand_id'], // Include brand_id for validation
              through: { attributes: [] },
              include: [
                {
                  model: Brand,
                  as: 'brand',
                  attributes: ['id'],
                  include: [
                    {
                      model: Domain,
                      as: 'domains',
                      attributes: ['domain_name']
                    }
                  ]
                }
              ]
            }
          ]
        }
      ]
    });

    if (!song) {
      return res.status(404).json({ error: 'Song not found or does not belong to this artist' });
    }

    if (!song.audio_file) {
      return res.status(404).json({ error: 'No audio file available for this song' });
    }

    // SECURITY: Verify the release belongs to the same brand as the artist
    const release = (song as any).releases?.[0];
    const artist = release?.artists?.[0];
    
    if (!artist || !release) {
      return res.status(404).json({ error: 'Song not found or does not belong to this artist' });
    }
    
    if (artist.brand_id !== release.brand_id) {
      return res.status(403).json({ error: 'Access denied - brand mismatch' });
    }

    // Validate request domain against artist's brand domains
    const artistBrandDomains = artist.brand.domains?.map((d: any) => d.domain_name) || [];
    
    if (!requestDomain || !artistBrandDomains.includes(requestDomain)) {
      // Fail securely: if we cannot validate brand/domain, deny access
      return res.status(403).json({ error: 'Access denied from this domain' });
    }

    // Get audio file from S3
    // Validate S3 configuration before attempting to stream
    if (!process.env.S3_BUCKET_MASTERS || !process.env.S3_ACCESS_KEY || !process.env.S3_SECRET_KEY || !process.env.S3_REGION) {
      console.error('S3 configuration missing - check environment variables');
      return res.status(500).json({ error: 'Audio streaming service unavailable' });
    }

    // Prefer MP3 version if available, fallback to WAV
    const audioKey = song.audio_file_mp3 || song.audio_file;

    const params = {
      Bucket: process.env.S3_BUCKET_MASTERS,
      Key: audioKey
    };

    // Get file metadata first (this validates the file exists before we commit to streaming)
    let headData;
    try {
      headData = await headS3Object(params);
    } catch (s3Error: any) {
      console.error('S3 headObject error:', s3Error);
      // Check for common S3 errors
      if (s3Error.name === 'NoSuchKey' || s3Error.name === 'NotFound') {
        return res.status(404).json({ error: 'Audio file not found' });
      } else if (s3Error.name === 'Forbidden' || s3Error.name === 'AccessDenied') {
        console.error('S3 access denied - check AWS credentials and permissions');
        return res.status(500).json({ error: 'Audio streaming service unavailable' });
      }
      // Other S3 errors
      return res.status(500).json({ error: 'Failed to access audio file' });
    }

    const fileSize = headData.ContentLength || 0;
    const contentType = song.audio_file_mp3 ? 'audio/mpeg' : (headData.ContentType || 'audio/wav');

    // SECURITY: Use the already-validated requestDomain for CORS
    // requestDomain was validated against artistBrandDomains earlier
    // Construct proper origin URL for CORS header (browsers expect full origin, not just hostname)
    const origin = req.get('origin') || `https://${requestDomain}`;

    // Set base response headers for streaming (but don't expose filename to prevent easy downloads)
    res.set({
      'Content-Type': contentType,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store, must-revalidate',
      'Pragma': 'no-cache',
      'Expires': '0',
      // Set CORS headers using validated domain
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET',
      'Access-Control-Allow-Headers': 'Content-Type, Range'
    });

    // Handle range requests for seeking and resuming interrupted downloads
    const range = req.headers.range;
    if (range) {
      const parts = range.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0], 10);
      const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;

      // SECURITY: Validate range values to prevent invalid requests
      if (isNaN(start) || isNaN(end) || start < 0 || end >= fileSize || start > end) {
        return res.status(416).set('Content-Range', `bytes */${fileSize}`).end();
      }

      const chunkSize = (end - start) + 1;

      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${fileSize}`);
      res.setHeader('Content-Length', chunkSize);

      const streamResult = await getS3ObjectStream({
        ...params,
        Range: `bytes=${start}-${end}`
      });

      streamResult.Body.on('error', (error: any) => {
        console.error('S3 streaming error:', error);
        if (!res.headersSent) {
          res.status(500).end();
        } else {
          res.end();
        }
      });

      streamResult.Body.pipe(res);
    } else {
      // Stream entire file
      res.setHeader('Content-Length', fileSize.toString());

      const streamResult = await getS3ObjectStream(params);

      streamResult.Body.on('error', (error: any) => {
        console.error('S3 streaming error:', error);
        if (!res.headersSent) {
          res.status(500).end();
        } else {
          res.end();
        }
      });

      streamResult.Body.pipe(res);
    }
  } catch (error) {
    console.error('Stream public audio error:', error);
    // Only send JSON error if headers haven't been sent yet
    if (!res.headersSent) {
      res.status(500).json({ error: 'Internal server error' });
    } else {
      // Headers already sent, just end the response
      res.end();
    }
  }
};

// Get fundraiser for public donation page
export const getFundraiserForPublic = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const fundraiserId = parseInt(id as string, 10);
    const requestDomain = getRequestDomain(req);

    if (isNaN(fundraiserId)) {
      return res.status(400).json({ error: 'Invalid fundraiser ID' });
    }

    // Fetch published or closed fundraisers (not draft)
    const fundraiser = await Fundraiser.findOne({
      where: {
        id: fundraiserId,
        status: { [Op.in]: ['published', 'closed'] }
      },
      include: [
        {
          model: Brand,
          as: 'brand',
          attributes: ['id', 'brand_name', 'brand_color', 'logo_url'],
          include: [{
            model: Domain,
            as: 'domains',
            attributes: ['domain_name']
          }]
        }
      ]
    });

    if (!fundraiser) {
      return res.status(404).json({ error: 'Fundraiser not found' });
    }

    // Validate domain matches brand
    if (fundraiser.brand && fundraiser.brand.domains && requestDomain) {
      const brandDomains = fundraiser.brand.domains.map((d: any) => d.domain_name);
      const isDomainValid = brandDomains.includes(requestDomain);

      if (!isDomainValid) {
        return res.status(403).json({ error: 'Invalid domain' });
      }
    } else {
      return res.status(403).json({ error: 'Cannot validate domain: ' + requestDomain });
    }

    res.json({
      fundraiser: {
        id: fundraiser.id,
        title: fundraiser.title,
        description: fundraiser.description,
        poster_url: fundraiser.poster_url,
        status: fundraiser.status,
        brand: fundraiser.brand ? {
          id: fundraiser.brand.id,
          name: fundraiser.brand.brand_name,
          color: fundraiser.brand.brand_color,
          logo_url: fundraiser.brand.logo_url
        } : null
      }
    });
  } catch (error) {
    console.error('Get fundraiser for public error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Make a donation
export const makeDonation = async (req: Request, res: Response) => {
  try {
    const { fundraiser_id, name, email, contact_number, amount, anonymous } = req.body;

    // Validate required fields
    if (!fundraiser_id || !name || !email || !amount) {
      return res.status(400).json({ error: 'Missing required fields' });
    }

    // Validate amount (PayMongo requires minimum ₱20 for most payment methods)
    const MIN_AMOUNT = 20;
    const donationAmount = parseFloat(amount);
    if (isNaN(donationAmount) || donationAmount < MIN_AMOUNT) {
      return res.status(400).json({ error: `Minimum amount is ₱${MIN_AMOUNT}` });
    }

    // Get fundraiser with brand info
    const fundraiser = await Fundraiser.findOne({
      where: { id: fundraiser_id, status: 'published' },
      include: [{ model: Brand, as: 'brand' }]
    });

    if (!fundraiser) {
      return res.status(404).json({ error: 'Fundraiser not found or not published' });
    }

    // Create donation record with pending status
    const donation = await Donation.create({
      fundraiser_id,
      name,
      email,
      contact_number: contact_number || null,
      amount: donationAmount,
      payment_status: 'pending',
      anonymous: anonymous || false,
      order_timestamp: new Date()
    });

    // Get brand frontend URL for success/cancel redirects
    const brandUrl = await getBrandFrontendUrl(fundraiser.brand_id);
    if (!brandUrl) {
      return res.status(500).json({ error: 'Brand URL configuration missing' });
    }

    const successUrl = `${brandUrl}/public/donation/success`;
    const cancelUrl = `${brandUrl}/public/fundraiser/${fundraiser_id}`;

    // Build payment methods array - allow all available payment methods for fundraisers
    const paymentMethods = ['card', 'gcash', 'paymaya', 'grab_pay', 'dob', 'dob_ubp'];

    // Create Paymongo checkout session
    const checkoutSession = await paymentService.createCheckoutSession({
      line_items: [{
        name: `Payment: ${fundraiser.title}`,
        amount: Math.round(donationAmount * 100), // Convert to cents
        currency: 'PHP',
        quantity: 1
      }],
      payment_method_types: paymentMethods,
      success_url: successUrl,
      cancel_url: cancelUrl,
      description: `Payment for ${fundraiser.title}`,
      billing: {
        name,
        email,
        phone: contact_number || ''
      }
    });

    if (!checkoutSession) {
      return res.status(500).json({ error: 'Failed to create payment checkout' });
    }

    // Update donation with checkout key
    await donation.update({
      checkout_key: checkoutSession.attributes.client_key
    });

    res.json({
      success: true,
      donation_id: donation.id,
      checkout_url: checkoutSession.attributes.checkout_url,
      message: 'Donation initialized successfully'
    });

  } catch (error) {
    console.error('Make donation error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Download artist photos as ZIP (public, max 5 latest EPK-visible photos)
export const downloadArtistPhotos = async (req: Request, res: Response) => {
  try {
    const { artist_id } = req.params;
    const artistId = parseInt(artist_id as string, 10);

    if (isNaN(artistId)) {
      return res.status(400).json({ error: 'Invalid artist ID' });
    }

    const artist = await Artist.findOne({
      where: { id: artistId },
      attributes: ['id', 'name']
    });

    if (!artist) {
      return res.status(404).json({ error: 'Artist not found' });
    }

    // Get latest 5 EPK-visible photos
    const photos = await ArtistImage.findAll({
      where: {
        artist_id: artistId,
        exclude_from_epk: false
      },
      attributes: ['id', 'path', 'credits', 'date_uploaded'],
      order: [['display_order', 'ASC'], ['date_uploaded', 'DESC']],
      limit: 5
    });

    if (photos.length === 0) {
      return res.status(404).json({ error: 'No photos available' });
    }

    if (!process.env.S3_BUCKET) {
      console.error('Missing S3_BUCKET environment variable');
      return res.status(500).json({ error: 'Server configuration error' });
    }

    // Build filename
    const rawFileName = `${artist.name} - Photos`;
    const sanitizedFileName = rawFileName
      .replace(/[^a-zA-Z0-9\s\-_.]/g, '')
      .replace(/\s+/g, ' ')
      .trim() || `artist-${artistId}-photos`;
    const escapedFileName = (sanitizedFileName + '.zip').replace(/"/g, '\\"');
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

    for (let i = 0; i < photos.length; i++) {
      const photo = photos[i];
      if (!photo.path) continue;

      try {
        let s3Key: string;
        if (photo.path.startsWith('https://')) {
          const photoUrl = new URL(photo.path);
          s3Key = photoUrl.pathname.substring(1);
        } else {
          s3Key = photo.path;
        }

        const extension = path.extname(s3Key) || '.jpg';
        const photoFileName = `${artist.name} - Photo ${i + 1}${extension}`
          .replace(/[^a-zA-Z0-9\s\-_.]/g, '')
          .replace(/\s+/g, ' ')
          .trim();

        await headS3Object({
          Bucket: process.env.S3_BUCKET!,
          Key: s3Key
        });

        const result = await getS3ObjectStream({
          Bucket: process.env.S3_BUCKET!,
          Key: s3Key
        });

        archive.append(result.Body, { name: photoFileName });
      } catch (error) {
        console.error(`Error adding photo ${photo.id} to zip:`, error);
      }
    }

    await archive.finalize();

  } catch (error) {
    console.error('Download artist photos error:', error);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Internal server error' });
    }
  }
};

// Download release masters (cover art + audio) as ZIP via UPC (public endpoint)
export const downloadReleaseMastersByUPC = async (req: Request, res: Response) => {
  try {
    const upc = req.params.upc as string;

    if (!upc || upc.trim().length === 0) {
      return res.status(400).json({ error: 'Invalid UPC' });
    }

    if (!process.env.S3_BUCKET || !process.env.S3_BUCKET_MASTERS) {
      console.error('Missing required S3 environment variables');
      return res.status(500).json({ error: 'Server configuration error' });
    }

    const release = await Release.findOne({
      where: { UPC: upc }
    });

    if (!release) {
      return res.status(404).json({ error: 'Release not found' });
    }

    // Get songs via join table, filtered to those with audio files
    const releaseSongsData = await ReleaseSong.findAll({
      where: { release_id: release.id },
      include: [{
        model: Song,
        as: 'song',
        where: { audio_file: { [Op.ne]: null } },
        required: true
      }],
      order: [['track_number', 'ASC']]
    });

    const songs = releaseSongsData.map((rs: any) => ({
      ...rs.song.toJSON(),
      track_number: rs.track_number
    }));

    if (songs.length === 0 && !release.cover_art) {
      return res.status(404).json({ error: 'No masters available for this release' });
    }

    const releaseWithArtist = await Release.findOne({
      where: { id: release.id },
      include: [{ model: Artist, as: 'artists', attributes: ['name'] }]
    });
    const artists = (releaseWithArtist as any)?.artists || [];
    const artistName = artists.length > 0 ? artists[0].name : 'Unknown Artist';
    const rawFileName = `${artistName} - ${release.title}`;
    let sanitizedFileName = rawFileName
      .replace(/[^a-zA-Z0-9\s\-_.]/g, '')
      .replace(/\s+/g, ' ')
      .trim() || `release-${upc}`;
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

    // Add audio files (prefer MP3 version, fallback to WAV)
    for (const song of songs) {
      const audioKey = song.audio_file_mp3 || song.audio_file;
      if (audioKey) {
        try {
          const audioExtension = song.audio_file_mp3 ? '.mp3' : (path.extname(song.audio_file) || '.wav');
          const trackNumberPadded = String(song.track_number).padStart(2, '0');
          const audioFileName = `${artistName} - ${release.title} - ${trackNumberPadded} - ${song.title}${audioExtension}`
            .replace(/[^a-zA-Z0-9\s\-_.]/g, '')
            .replace(/\s+/g, ' ')
            .trim();

          await headS3Object({ Bucket: process.env.S3_BUCKET_MASTERS!, Key: audioKey });
          const audioResult = await getS3ObjectStream({ Bucket: process.env.S3_BUCKET_MASTERS!, Key: audioKey });
          archive.append(audioResult.Body, { name: audioFileName });
        } catch (error) {
          console.error(`Error adding song ${song.id} to zip:`, error);
        }
      }
    }

    await archive.finalize();

  } catch (error) {
    console.error('Download release masters by UPC error:', error);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Internal server error' });
    }
  }
};

// Submit a lead inquiry (label partnership / organizer interest form)
export const submitLeadInquiry = async (req: Request, res: Response) => {
  try {
    const { name, contact_number, email, label_name, about } = req.body;

    if (!name || typeof name !== 'string' || name.trim().length === 0) {
      return res.status(400).json({ error: 'Name is required' });
    }
    if (!email || typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      return res.status(400).json({ error: 'A valid email address is required' });
    }
    if (!about || typeof about !== 'string' || about.trim().length === 0) {
      return res.status(400).json({ error: 'Please tell us about your label' });
    }

    const spindlyBrandId = parseInt(process.env.SPINDLY_BRAND_ID || '0', 10);
    if (!spindlyBrandId) {
      console.error('SPINDLY_BRAND_ID not configured — lead inquiry cannot be delivered');
      return res.status(500).json({ error: 'Internal server error' });
    }

    const adminUsers = await User.findAll({
      where: { brand_id: spindlyBrandId, is_admin: true },
      attributes: ['email_address']
    });

    const adminEmails = adminUsers.map((u: any) => u.email_address).filter(Boolean);
    if (adminEmails.length === 0) {
      console.error(`No admin users found for SPINDLY_BRAND_ID=${spindlyBrandId}`);
      return res.status(500).json({ error: 'Internal server error' });
    }

    const htmlBody = `
      <div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:24px;background:#111;color:#fff;border:1px solid #333;">
        <h2 style="margin:0 0 20px;font-size:20px;letter-spacing:2px;text-transform:uppercase;color:#facc15;">New Lead Inquiry</h2>
        <table style="width:100%;border-collapse:collapse;">
          <tr>
            <td style="padding:10px 0;border-bottom:1px solid #333;color:#aaa;font-size:12px;text-transform:uppercase;letter-spacing:1px;width:140px;">Name</td>
            <td style="padding:10px 0;border-bottom:1px solid #333;font-size:15px;">${name.trim()}</td>
          </tr>
          <tr>
            <td style="padding:10px 0;border-bottom:1px solid #333;color:#aaa;font-size:12px;text-transform:uppercase;letter-spacing:1px;">Contact #</td>
            <td style="padding:10px 0;border-bottom:1px solid #333;font-size:15px;">${contact_number.trim()}</td>
          </tr>
          <tr>
            <td style="padding:10px 0;border-bottom:1px solid #333;color:#aaa;font-size:12px;text-transform:uppercase;letter-spacing:1px;">Email</td>
            <td style="padding:10px 0;border-bottom:1px solid #333;font-size:15px;">${email.trim()}</td>
          </tr>
          ${label_name && label_name.trim() ? `
          <tr>
            <td style="padding:10px 0;border-bottom:1px solid #333;color:#aaa;font-size:12px;text-transform:uppercase;letter-spacing:1px;">Label Name</td>
            <td style="padding:10px 0;border-bottom:1px solid #333;font-size:15px;">${label_name.trim()}</td>
          </tr>` : ''}
          <tr>
            <td style="padding:10px 0;color:#aaa;font-size:12px;text-transform:uppercase;letter-spacing:1px;vertical-align:top;">About</td>
            <td style="padding:10px 0;font-size:15px;white-space:pre-wrap;">${about.trim()}</td>
          </tr>
        </table>
      </div>
    `;

    const textBody = `New Lead Inquiry\n\nName: ${name.trim()}\nContact #: ${contact_number.trim()}\nEmail: ${email.trim()}${label_name && label_name.trim() ? `\nLabel Name: ${label_name.trim()}` : ''}\n\nAbout:\n${about.trim()}`;

    await sendEmail(adminEmails, 'New Lead Inquiry', htmlBody, spindlyBrandId, textBody);

    res.json({ success: true });
  } catch (error) {
    console.error('Submit lead inquiry error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Helper: resolve brand from request domain
const getBrandFromRequestDomain = async (req: Request): Promise<{ brand: any; domain: string } | null> => {
  const requestDomain = getRequestDomain(req);
  if (!requestDomain) return null;

  const domainRecord = await Domain.findOne({
    where: { domain_name: requestDomain },
    include: [{
      model: Brand,
      as: 'brand',
      attributes: ['id', 'brand_name', 'logo_url', 'brand_color', 'favicon_url', 'artist_custom_fields']
    }]
  });

  if (!domainRecord || !(domainRecord as any).brand) return null;
  return { brand: (domainRecord as any).brand, domain: requestDomain };
};

// Public artist registration info (brand + custom fields config)
export const getArtistRegistrationInfo = async (req: Request, res: Response) => {
  try {
    const result = await getBrandFromRequestDomain(req);
    if (!result) {
      return res.status(404).json({ error: 'Brand not found for this domain' });
    }

    const { brand } = result;
    return res.json({
      brand: {
        id: brand.id,
        name: brand.brand_name,
        logo_url: brand.logo_url,
        brand_color: brand.brand_color,
        artist_custom_fields: brand.artist_custom_fields || []
      }
    });
  } catch (error) {
    console.error('getArtistRegistrationInfo error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

// Public artist directory (Active artists for the brand on the current domain)
export const getArtistDirectory = async (req: Request, res: Response) => {
  try {
    const result = await getBrandFromRequestDomain(req);
    if (!result) {
      return res.status(404).json({ error: 'Brand not found for this domain' });
    }

    const { brand } = result;

    const artists = await Artist.findAll({
      where: { brand_id: brand.id, status: 'Active' },
      attributes: ['id', 'name', 'bio', 'profile_photo', 'facebook_handle', 'instagram_handle',
        'twitter_handle', 'tiktok_handle', 'youtube_channel', 'website_page_url', 'band_members', 'custom_data'],
      include: [{ model: ArtistImage, as: 'profilePhotoImage', attributes: ['id', 'path'] }],
      order: [['name', 'ASC']]
    });

    return res.json({
      brand: {
        id: brand.id,
        name: brand.brand_name,
        logo_url: brand.logo_url,
        brand_color: brand.brand_color,
        artist_custom_fields: brand.artist_custom_fields || []
      },
      artists
    });
  } catch (error) {
    console.error('getArtistDirectory error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

// Public artist registration (creates artist with Inactive status)
export const registerArtist = async (req: Request, res: Response) => {
  try {
    const result = await getBrandFromRequestDomain(req);
    if (!result) {
      return res.status(404).json({ error: 'Brand not found for this domain' });
    }

    const { brand } = result;

    const {
      name,
      submitter_email,
      bio,
      website_page_url,
      facebook_handle,
      instagram_handle,
      twitter_handle,
      tiktok_handle,
      youtube_channel,
      band_members,
      custom_data
    } = req.body;

    if (!name || !name.trim()) {
      return res.status(400).json({ error: 'Artist name is required' });
    }

    if (!submitter_email || !submitter_email.trim()) {
      return res.status(400).json({ error: 'Your email address is required' });
    }

    // Validate required custom fields
    const customFields: any[] = Array.isArray(brand.artist_custom_fields) ? brand.artist_custom_fields : [];
    let submittedCustomData: Record<string, any> = {};
    if (custom_data) {
      try {
        submittedCustomData = typeof custom_data === 'string' ? JSON.parse(custom_data) : custom_data;
      } catch {
        return res.status(400).json({ error: 'Invalid custom_data format' });
      }
    }

    for (const field of customFields) {
      if (field.required) {
        const val = submittedCustomData[field.key];
        const isEmpty = val === undefined || val === null || val === '' ||
          (Array.isArray(val) && val.length === 0);
        if (isEmpty) {
          return res.status(400).json({ error: `Field "${field.label}" is required` });
        }
      }
    }

    // Handle profile photo upload if provided
    let profilePhotoUrl: string | null = null;
    if (req.file) {
      const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
      const fileExt = path.extname(req.file.originalname);
      const fileName = `artist-profile-reg-${uniqueSuffix}${fileExt}`;
      try {
        const { uploadToS3 } = await import('../utils/s3Service');
        const s3Result = await uploadToS3({
          Bucket: process.env.S3_BUCKET!,
          Key: fileName,
          Body: req.file.buffer,
          ContentType: req.file.mimetype
        });
        profilePhotoUrl = s3Result.Location;
      } catch (uploadError) {
        console.error('Error uploading registration photo:', uploadError);
        // Continue without photo
      }
    }

    const artist = await Artist.create({
      name: name.trim(),
      bio,
      website_page_url,
      facebook_handle,
      instagram_handle,
      twitter_handle,
      tiktok_handle,
      youtube_channel,
      band_members,
      brand_id: brand.id,
      status: 'Inactive',
      custom_data: Object.keys(submittedCustomData).length > 0 ? submittedCustomData : undefined,
      profile_photo: profilePhotoUrl || undefined,
      payout_point: 1000
    } as any);

    // If a profile photo was uploaded, create an ArtistImage record so S3 cleanup doesn't delete it
    if (profilePhotoUrl) {
      try {
        const artistImage = await ArtistImage.create({
          path: profilePhotoUrl,
          credits: 'Profile photo',
          artist_id: artist.id,
          date_uploaded: new Date()
        });
        await artist.update({ profile_photo_id: artistImage.id });
      } catch (galleryError) {
        console.error('Error creating gallery entry for registration profile photo:', galleryError);
      }
    }

    // Create a pending team invite for the submitter (email will be sent when artist is activated)
    try {
      let submitterUser = await User.findOne({ where: { email_address: submitter_email.trim(), brand_id: brand.id } });
      if (!submitterUser) {
        submitterUser = await User.create({
          email_address: submitter_email.trim(),
          brand_id: brand.id,
          is_admin: false
        });
      }

      const inviteHash = generateSecureToken();
      await ArtistAccess.create({
        artist_id: artist.id,
        user_id: submitterUser.id,
        status: 'Pending',
        invite_hash: inviteHash
      });
    } catch (inviteError) {
      // Non-fatal: log but don't fail the registration
      console.error('Failed to create pending invite for artist registrant:', inviteError);
    }

    // Notify brand admins via email and in-app notification
    try {
      await sendArtistRegistrationNotification(artist.name, submitter_email.trim(), brand.id, artist.id);
    } catch (emailError) {
      console.error('Failed to send artist registration email to admins:', emailError);
    }

    try {
      const adminUserIds = await getBrandAdminUserIds(brand.id);
      if (adminUserIds.length > 0) {
        await createNotificationsForUsers(
          adminUserIds,
          brand.id,
          'artist_registration',
          `New artist registration: ${artist.name}`,
          `${submitter_email.trim()} submitted a registration for "${artist.name}". Review and activate their profile.`,
          `/artist?select=${artist.id}`
        );
      }
    } catch (notifError) {
      console.error('Failed to create artist registration notifications for admins:', notifError);
    }

    return res.status(201).json({
      message: 'Registration submitted successfully. Your profile is pending review.',
      artist_id: artist.id
    });
  } catch (error) {
    console.error('registerArtist error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

export const getOrganizerProfile = async (req: Request, res: Response) => {
  try {
    const brandId = parseInt(req.params.brandId as string);
    if (isNaN(brandId)) return res.status(400).json({ error: 'Invalid brand ID' });

    const brand = await Brand.findByPk(brandId);
    if (!brand) return res.status(404).json({ error: 'Organizer not found' });

    const followerCount = await AudienceFollow.count({ where: { brand_id: brandId } });

    // Include events this brand owns AND events it collaborates on
    const collabRows = await EventBrandCollaboration.findAll({
      where: { brand_id: brandId, status: 'Accepted' },
      attributes: ['event_id'],
    });
    const collabEventIds = collabRows.map((c: any) => c.event_id);

    const upcomingEvents = await Event.findAll({
      where: {
        [Op.or]: [
          { brand_id: brandId },
          ...(collabEventIds.length > 0 ? [{ id: { [Op.in]: collabEventIds } }] : []),
        ],
        status: 'published',
        listed_on_ticketing: true,
        date_and_time: { [Op.gte]: new Date() },
      },
      attributes: ['id', 'title', 'date_and_time', 'venue', 'event_type', 'poster_url'],
      order: [['date_and_time', 'ASC']],
      limit: 10,
    });

    return res.json({
      id: brand.id,
      name: brand.brand_name,
      logo_url: brand.logo_url || null,
      brand_color: brand.brand_color || '#000000',
      brand_website: brand.brand_website || null,
      about_us: brand.about_us || null,
      follower_count: followerCount,
      upcoming_events: upcomingEvents,
    });
  } catch (error) {
    console.error('getOrganizerProfile error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

export const getOrganizerPastEvents = async (req: Request, res: Response) => {
  try {
    const brandId = parseInt(req.params.brandId as string, 10);
    if (isNaN(brandId)) return res.status(400).json({ error: 'Invalid brand ID' });

    const pageNum = Math.max(1, parseInt(req.query.page as string || '1', 10));
    const perPage = Math.min(50, Math.max(1, parseInt(req.query.per_page as string || '12', 10)));
    const offset = (pageNum - 1) * perPage;

    const brand = await Brand.findByPk(brandId, { attributes: ['id'] });
    if (!brand) return res.status(404).json({ error: 'Organizer not found' });

    const collabRows = await EventBrandCollaboration.findAll({
      where: { brand_id: brandId, status: 'Accepted' },
      attributes: ['event_id'],
    });
    const collabEventIds = collabRows.map((c: any) => c.event_id);

    const { count, rows: pastEvents } = await Event.findAndCountAll({
      where: {
        [Op.or]: [
          { brand_id: brandId },
          ...(collabEventIds.length > 0 ? [{ id: { [Op.in]: collabEventIds } }] : []),
        ],
        status: 'published',
        listed_on_ticketing: true,
        date_and_time: { [Op.lt]: new Date() },
      },
      attributes: ['id', 'title', 'date_and_time', 'venue', 'event_type', 'poster_url'],
      order: [['date_and_time', 'DESC']],
      limit: perPage,
      offset,
    });

    return res.json({ past_events: pastEvents, total: count, page: pageNum, per_page: perPage });
  } catch (error) {
    console.error('getOrganizerPastEvents error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

export const toggleOrganizerFollow = async (req: Request, res: Response) => {
  try {
    const audienceUser = (req as any).audienceUser;
    if (!audienceUser) return res.status(401).json({ error: 'Unauthorized' });

    const brandId = parseInt(req.params.brandId as string);
    if (isNaN(brandId)) return res.status(400).json({ error: 'Invalid brand ID' });

    const brand = await Brand.findByPk(brandId);
    if (!brand) return res.status(404).json({ error: 'Organizer not found' });

    const existing = await AudienceFollow.findOne({
      where: { audience_user_id: audienceUser.id, brand_id: brandId },
    });

    if (existing) {
      await existing.destroy();
    } else {
      await AudienceFollow.create({ audience_user_id: audienceUser.id, brand_id: brandId });
    }

    const followerCount = await AudienceFollow.count({ where: { brand_id: brandId } });

    return res.json({ following: !existing, follower_count: followerCount });
  } catch (error) {
    console.error('toggleOrganizerFollow error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

export const getFollowedOrganizers = async (req: Request, res: Response) => {
  try {
    const audienceUser = (req as any).audienceUser;
    if (!audienceUser) return res.status(401).json({ error: 'Unauthorized' });

    const follows = await AudienceFollow.findAll({
      where: { audience_user_id: audienceUser.id },
      include: [{ model: Brand, as: 'brand', attributes: ['id', 'brand_name', 'logo_url', 'about_us', 'brand_color'] }],
      order: [['created_at', 'DESC']],
    });

    return res.json({
      followed_brand_ids: follows.map((f: any) => f.brand_id),
      followed_organizers: follows.map((f: any) => ({
        id: f.brand.id,
        name: f.brand.brand_name,
        logo_url: f.brand.logo_url || null,
        about_us: f.brand.about_us || null,
        brand_color: f.brand.brand_color || '#000000',
      })),
    });
  } catch (error) {
    console.error('getFollowedOrganizers error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

export const getTicketingSitemap = async (req: Request, res: Response) => {
  try {
    const frontendUrl = (process.env.TICKETING_FRONTEND_URL || '').replace(/\/$/, '');

    if (!frontendUrl) {
      return res.status(503).send('Sitemap not configured');
    }

    const events = await Event.findAll({
      where: {
        status: 'published',
        listed_on_ticketing: true,
      },
      attributes: ['id', 'title', 'date_and_time'],
      order: [['date_and_time', 'DESC']],
    });

    const urls: string[] = [
      `  <url><loc>${frontendUrl}/</loc><changefreq>daily</changefreq><priority>1.0</priority></url>`,
      ...events.map(ev => {
        return `  <url><loc>${frontendUrl}/events/${ev.id}</loc><changefreq>weekly</changefreq><priority>0.8</priority></url>`;
      }),
    ];

    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>`;

    res.setHeader('Content-Type', 'application/xml');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    return res.send(xml);
  } catch (error) {
    console.error('getTicketingSitemap error:', error);
    return res.status(500).send('Internal server error');
  }
};

// ─── Event share tracking ─────────────────────────────────────────────────────

export const trackEventShare = async (req: Request, res: Response) => {
  try {
    const audienceUser = (req as any).audienceUser;
    const eventId = parseInt(req.params['eventId'] as string);

    if (!audienceUser || !audienceUser.id || isNaN(eventId)) {
      return res.json({ success: true });
    }

    // Award points silently — don't reveal whether points were given
    awardSharePoints(audienceUser.id, eventId).catch(err =>
      console.error('Failed to award share points:', err)
    );

    return res.json({ success: true });
  } catch (error) {
    console.error('trackEventShare error:', error);
    return res.json({ success: true });
  }
};

// ─── Public audience user profile ────────────────────────────────────────────

export const getPublicAudienceUserProfile = async (req: Request, res: Response) => {
  try {
    const userId = parseInt(req.params.id as string, 10);
    if (isNaN(userId)) return res.status(400).json({ error: 'Invalid user ID' });

    const user = await AudienceUser.findByPk(userId, {
      attributes: ['id', 'first_name', 'last_name', 'profile_photo_url', 'city', 'music_genres', 'points_total', 'is_public', 'social_discoverable'],
    });
    if (!user || !user.social_discoverable) return res.status(404).json({ error: 'User not found.' });

    const level = (user.points_total ?? 0) >= 700 ? 'Platinum' : (user.points_total ?? 0) >= 300 ? 'Gold' : 'Silver';
    const showFullName = user.is_public || user.social_discoverable;

    // Shows attended: distinct events from paid/sent tickets
    // Get distinct event IDs from paid tickets first, then fetch those events
    const ticketRows = await Ticket.findAll({
      where: {
        audience_user_id: userId,
        status: { [Op.in]: ['Payment Confirmed', 'Ticket sent.'] },
      },
      attributes: [[sequelize.fn('DISTINCT', sequelize.col('event_id')), 'event_id']],
      raw: true,
    });
    const attendedEventIds = (ticketRows as any[]).map(r => r.event_id);

    const attendedEventRows = attendedEventIds.length === 0 ? [] : await Event.findAll({
      where: { id: { [Op.in]: attendedEventIds }, listed_on_ticketing: true, status: 'published' },
      attributes: ['id', 'title', 'date_and_time', 'poster_url'],
      include: [{ model: Brand, as: 'brand', attributes: [], where: { is_active: true }, required: true }],
      order: [['date_and_time', 'DESC']],
      limit: 9,
    });

    const attendedShows = attendedEventRows.map((e: any) => ({
      id: e.id,
      title: e.title,
      date_and_time: e.date_and_time,
      poster_url: e.poster_url ?? null,
    }));

    // Connections: COUNT for total, separate small query for public previews
    const connectionCount = await AudienceConnection.count({
      where: {
        status: 'accepted',
        [Op.or]: [{ requester_id: userId }, { addressee_id: userId }],
      },
    });

    const previewRows = await AudienceConnection.findAll({
      where: {
        status: 'accepted',
        [Op.or]: [{ requester_id: userId }, { addressee_id: userId }],
      },
      include: [
        { model: AudienceUser, as: 'requester', attributes: ['id', 'first_name', 'profile_photo_url', 'is_public'], where: { is_public: true }, required: false },
        { model: AudienceUser, as: 'addressee', attributes: ['id', 'first_name', 'profile_photo_url', 'is_public'], where: { is_public: true }, required: false },
      ],
      limit: 10,
    });

    const connectionPreviews = previewRows
      .map((c: any) => c.requester_id === userId ? c.addressee : c.requester)
      .filter((u: any) => u && u.is_public)
      .slice(0, 3)
      .map((u: any) => ({
        id: u.id,
        first_name: u.first_name,
        profile_photo_url: u.profile_photo_url ?? null,
      }));

    // Following organizers
    const followRows = await AudienceFollow.findAll({
      where: { audience_user_id: userId },
      include: [{ model: Brand, as: 'brand', attributes: ['id', 'brand_name', 'logo_url'] }],
    });
    const following = followRows
      .filter((f: any) => f.brand)
      .map((f: any) => ({
        id: f.brand.id,
        name: f.brand.brand_name,
        logo_url: f.brand.logo_url ?? null,
      }));

    return res.json({
      user: {
        id: user.id,
        first_name: user.first_name,
        last_name: showFullName ? (user.last_name ?? null) : null,
        last_name_initial: !showFullName && user.last_name ? user.last_name.charAt(0) + '.' : null,
        profile_photo_url: user.profile_photo_url ?? null,
        membership_tier: level,
        city: user.city ?? null,
        music_genres: user.music_genres ?? [],
        connection_count: connectionCount,
        connection_previews: connectionPreviews,
      },
      attended_shows: attendedShows,
      following,
    });
  } catch (error) {
    console.error('getPublicAudienceUserProfile error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

// ─── Global search ────────────────────────────────────────────────────────────

export const searchTicketing = async (req: Request, res: Response) => {
  try {
    const q = ((req.query.q as string) || '').trim();
    if (!q || q.length < 2) return res.json({ events: [], organizers: [], people: [], totals: { events: 0, organizers: 0, people: 0 } });

    const limit = 3;
    const like = { [Op.iLike]: `%${q}%` };

    // Events: published, listed on ticketing (all time)
    const [events, eventsTotal] = await Promise.all([
      Event.findAll({
        where: { status: 'published', listed_on_ticketing: true, title: like },
        attributes: ['id', 'title', 'date_and_time', 'venue', 'poster_url'],
        include: [{ model: Brand, as: 'brand', attributes: ['id', 'brand_name'], where: { is_active: true }, required: true }],
        limit,
        order: [['date_and_time', 'DESC']],
      }),
      Event.count({
        where: { status: 'published', listed_on_ticketing: true, title: like },
        include: [{ model: Brand, as: 'brand', where: { is_active: true }, required: true }],
      }),
    ]);

    // Organizers: sub-brands of ticketing parent
    const [organizers, organizersTotal] = await Promise.all([
      Brand.findAll({
        where: { brand_name: like },
        attributes: ['id', 'brand_name', 'logo_url'],
        limit,
        order: [['brand_name', 'ASC']],
      }),
      Brand.count({ where: { brand_name: like } }),
    ]);

    // People: audience users who are publicly discoverable
    const [people, peopleTotal] = await Promise.all([
      AudienceUser.findAll({
        where: {
          social_discoverable: true,
          [Op.or]: [
            { first_name: like },
            { last_name: like },
            sequelize.where(
              sequelize.fn('concat', sequelize.col('first_name'), ' ', sequelize.col('last_name')),
              { [Op.iLike]: `%${q}%` }
            ),
          ],
        },
        attributes: ['id', 'first_name', 'last_name', 'profile_photo_url', 'city'],
        limit,
        order: [['first_name', 'ASC']],
      }),
      AudienceUser.count({
        where: {
          social_discoverable: true,
          [Op.or]: [
            { first_name: like },
            { last_name: like },
            sequelize.where(
              sequelize.fn('concat', sequelize.col('first_name'), ' ', sequelize.col('last_name')),
              { [Op.iLike]: `%${q}%` }
            ),
          ],
        },
      }),
    ]);

    return res.json({
      events: events.map((e: any) => ({
        id: e.id,
        title: e.title,
        date_and_time: e.date_and_time,
        venue: e.venue,
        poster_url: e.poster_url || null,
        brand_name: e.brand?.brand_name || null,
      })),
      organizers: organizers.map((b: any) => ({
        id: b.id,
        brand_name: b.brand_name,
        logo_url: b.logo_url || null,
      })),
      people: people.map((u: any) => ({
        id: u.id,
        first_name: u.first_name,
        last_name: u.last_name,
        profile_photo_url: u.profile_photo_url || null,
        city: u.city || null,
      })),
      totals: { events: eventsTotal, organizers: organizersTotal, people: peopleTotal },
    });
  } catch (error) {
    console.error('searchTicketing error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

