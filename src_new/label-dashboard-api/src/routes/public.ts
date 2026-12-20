import { Router } from 'express';
import {
  getTicketDetails,
  downloadTicketPDF,
  buyTicket,
  verifyTicket,
  ticketPaymentWebhook,
  transferWebhook,
  getBrandByDomain,
  getEventForPublic,
  getPublicEventInfo,
  generateEventSEOPage,
  getAllEventsForDomain,
  generateEventsListSEOPage,
  getArtistEPK,
  downloadArtistPhotos,
  downloadReleaseMastersByUPC,
  generateArtistEPKSEOPage,
  getAvailableTicketTypesPublic,
  streamPublicAudio,
  getReleasePlayer,
  getFundraiserForPublic,
  makeDonation,
  submitLeadInquiry,
  getAudienceTickets,
  claimAudienceTickets,
  downloadAudienceTicketPDF,
  toggleEventLike,
  getLikedEvents,
  getArtistDirectory,
  registerArtist,
  getArtistRegistrationInfo,
  getOrganizerProfile,
  getOrganizerPastEvents,
  toggleOrganizerFollow,
  getFollowedOrganizers,
  getTicketingSitemap,
  getTicketingEvents,
  trackEventShare,
  searchTicketing,
  getPublicAudienceUserProfile,
  getEventsByTag,
  getEventRecommendations
} from '../controllers/publicController';
import { audienceInviteFriend } from '../controllers/audienceAuthController';
import {
  sendConnectionRequest,
  acceptConnectionRequest,
  declineConnectionRequest,
  removeConnection,
  blockUser,
  getMyConnections,
  getPendingRequests,
  discoverAtEvent,
  getAudienceUserProfile,
} from '../controllers/social/audienceSocialController';
import {
  getAudienceNotifications,
  getAudienceNotificationUnreadCount,
  markAudienceNotificationRead,
  markAllAudienceNotificationsRead,
  markAudienceNotificationsSeen,
} from '../controllers/social/audienceNotificationController';
import { publicRateLimit, createPaymentRateLimit, connectionActionRateLimit } from '../middleware/rateLimiting';
import { authenticateAudienceToken } from '../middleware/auth';
import { upload } from '../controllers/artistController';

const router = Router();

// Public API routes (no authentication required)
router.get('/search', publicRateLimit, searchTicketing);
router.get('/brand/domain/:domain', getBrandByDomain);
router.get('/events/domain/:domain', getAllEventsForDomain);
router.get('/events', getTicketingEvents);
router.get('/events/by-tag/:tagSlugOrId', publicRateLimit, getEventsByTag);
router.get('/events/:id/recommendations', publicRateLimit, getEventRecommendations);
router.get('/events/:id', getEventForPublic);
router.get('/events/:id/info', getPublicEventInfo);
router.get('/events/ticket-types/available', getAvailableTicketTypesPublic);
// Release player data
router.get('/player/:artistId/:releaseId', publicRateLimit, getReleasePlayer);
// Audio streaming and photo download must come before the general EPK route to avoid route conflict
router.get('/epk/:artistId/audio/:songId', publicRateLimit, streamPublicAudio);
router.get('/epk/:artist_id/photos/download', publicRateLimit, downloadArtistPhotos);
router.get('/epk/release/:upc/download', publicRateLimit, downloadReleaseMastersByUPC);
router.get('/epk/:artist_id', getArtistEPK);

// On-demand SEO page generation for social media crawlers
router.get('/seo/event-:id.html', generateEventSEOPage);
router.get('/seo/events-:domain.html', generateEventsListSEOPage);
router.get('/seo/epk-:id.html', generateArtistEPKSEOPage);

// Fundraiser routes
router.get('/fundraiser/:id', getFundraiserForPublic);
router.post('/donation/donate', createPaymentRateLimit(10, 300000), makeDonation);

// Payment rate limiter for ticket purchasing
const ticketPurchaseRateLimit = createPaymentRateLimit(10, 300000); // 10 purchases per 5 minutes

// Unified ticket details endpoint - supports both cookie and code-based authentication
router.post('/tickets/details', publicRateLimit, getTicketDetails);
router.get('/tickets/pdf', publicRateLimit, downloadTicketPDF);
router.post('/tickets/buy', ticketPurchaseRateLimit, buyTicket);
router.post('/tickets/verify', publicRateLimit, verifyTicket);
// Webhook endpoints (PayMongo) - no rate limiting for webhooks as they come from trusted sources
router.post('/webhook/payment', ticketPaymentWebhook);
router.post('/webhook/transfer', transferWebhook);

// Lead inquiry (label partnership interest form)
router.post('/lead-inquiry', publicRateLimit, submitLeadInquiry);

// Artist directory and registration (domain-scoped)
router.get('/artists/directory', publicRateLimit, getArtistDirectory);
router.get('/artists/registration-info', publicRateLimit, getArtistRegistrationInfo);
router.post('/artists/register', publicRateLimit, upload.single('profile_photo'), registerArtist);

// Sitemap
router.get('/sitemap.xml', getTicketingSitemap);

// Public audience user profile
router.get('/people/:id', publicRateLimit, getPublicAudienceUserProfile);

// Organizer profile (public)
router.get('/organizers/:brandId', publicRateLimit, getOrganizerProfile);
router.get('/organizers/:brandId/past-events', publicRateLimit, getOrganizerPastEvents);

// Audience user routes (requires audience JWT)
router.get('/audience/me/tickets', authenticateAudienceToken, getAudienceTickets);
router.get('/audience/me/liked-events', authenticateAudienceToken, getLikedEvents);
router.get('/audience/me/followed-organizers', authenticateAudienceToken, getFollowedOrganizers);
router.post('/audience/claim', authenticateAudienceToken, claimAudienceTickets);
router.get('/audience/tickets/:ticketCode/pdf', authenticateAudienceToken, downloadAudienceTicketPDF);
router.post('/audience/events/:eventId/like', authenticateAudienceToken, toggleEventLike);
router.post('/audience/events/:eventId/share', authenticateAudienceToken, trackEventShare);
router.post('/audience/organizers/:brandId/follow', authenticateAudienceToken, toggleOrganizerFollow);
router.post('/audience/invite', authenticateAudienceToken, audienceInviteFriend);

// Audience social — connections
router.get('/audience/social/connections', authenticateAudienceToken, getMyConnections);
router.get('/audience/social/connections/pending', authenticateAudienceToken, getPendingRequests);
router.post('/audience/social/connections/request', authenticateAudienceToken, connectionActionRateLimit, sendConnectionRequest);
router.post('/audience/social/connections/:id/accept', authenticateAudienceToken, connectionActionRateLimit, acceptConnectionRequest);
router.post('/audience/social/connections/:id/decline', authenticateAudienceToken, connectionActionRateLimit, declineConnectionRequest);
router.delete('/audience/social/connections/:id', authenticateAudienceToken, connectionActionRateLimit, removeConnection);
router.post('/audience/social/connections/:id/block', authenticateAudienceToken, connectionActionRateLimit, blockUser);

// Audience social — discovery & profiles
router.get('/audience/social/discover/event/:eventId', authenticateAudienceToken, discoverAtEvent);
router.get('/audience/social/users/:id', authenticateAudienceToken, getAudienceUserProfile);

// Audience notifications
router.get('/audience/notifications', authenticateAudienceToken, getAudienceNotifications);
router.get('/audience/notifications/unread-count', authenticateAudienceToken, getAudienceNotificationUnreadCount);
router.post('/audience/notifications/seen', authenticateAudienceToken, markAudienceNotificationsSeen);
router.patch('/audience/notifications/:id/read', authenticateAudienceToken, markAudienceNotificationRead);
router.post('/audience/notifications/read-all', authenticateAudienceToken, markAllAudienceNotificationsRead);

export default router;