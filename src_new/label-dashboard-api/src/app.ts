import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import cookieParser from 'cookie-parser';
import dotenv from 'dotenv';
import path from 'path';
import * as fs from 'fs';
import { initializeDatabase } from './models';
import * as https from 'https';
import * as http from 'http';
import { globalRateLimit } from './middleware/rateLimiting';
import { warnIfNoSuperadmins } from './utils/superadmin';
import {
  getAllowedOrigins,
  getAllowedOriginsSync,
  preWarmCache,
  startBackgroundRefresh,
  csrfProtection,
  requireJsonContentType
} from './middleware/csrf';
import { prewarmAudioModels } from './utils/audioFeatures';
import { clearUploadTemp } from './utils/uploadTemp';
import { securityLogMiddleware, startSecurityMonitoring } from './utils/securityLog';
import { registerMissedStockHooks, startMissedStockRetry } from './utils/missedStock';
import { rehydrateEventCloseSchedules, startPeriodicRehydration } from './schedules/eventClosePayouts';

dotenv.config();

const app = express();

registerMissedStockHooks();
const HTTP_PORT = process.env.HTTP_PORT || 3000;
const HTTPS_PORT = process.env.HTTPS_PORT || 3001;

// SECURITY: Configure CORS with dynamic allowed origins from database
// This prevents unauthorized origins from making authenticated requests (CSRF protection)
// PERFORMANCE: Uses synchronous cache access (pre-warmed on startup, refreshed in background)
const configureCors = () => {
  return cors({
    origin: async (origin, callback) => {
      // Allow requests with no origin (like mobile apps, Postman, or server-to-server)
      if (!origin) {
        return callback(null, true);
      }

      // PERFORMANCE: Try synchronous cache access first (avoids async overhead on preflight requests)
      let allowedOrigins = getAllowedOriginsSync();

      // Fallback to async fetch if cache is not available (should never happen after pre-warming)
      if (!allowedOrigins) {
        console.warn('⚠️  CORS: Cache not available, falling back to async fetch');
        allowedOrigins = await getAllowedOrigins();
      }

      // In non-production, allow any localhost/127.0.0.1 origin regardless of port
      if (process.env.NODE_ENV !== 'production' && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
        return callback(null, true);
      }

      // Normalize to lowercase for case-insensitive comparison (DNS is case-insensitive)
      if (allowedOrigins.has(origin.toLowerCase())) {
        callback(null, true);
      } else {
        console.warn(`⚠️  CORS: Blocked request from unauthorized origin: ${origin}`);
        callback(new Error('Not allowed by CORS'));
      }
    },
    credentials: true, // Allow cookies if needed in the future
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'ngrok-skip-browser-warning'],
    exposedHeaders: ['Content-Length', 'X-Request-Id', 'Content-Disposition', 'X-Session-Id'],
    maxAge: 600 // Cache preflight requests for 10 minutes
  });
};

// Trust the Apache reverse proxy sitting in front of this server.
// This allows express-rate-limit (and other middleware) to correctly identify
// client IPs from the X-Forwarded-For header set by Apache.
app.set('trust proxy', 1);

// Middleware
app.use(helmet());
app.use(morgan('combined'));

// NOTE: Global rate limiting is applied AFTER CORS middleware inside startServer()
// This ensures 429 responses include CORS headers so browsers can read them

// Initialize database and start server
const startServer = async () => {
  try {
    warnIfNoSuperadmins();

    // Initialize database connection and sync models
    const isConnected = await initializeDatabase();

    if (!isConnected) {
      console.error('❌ Failed to initialize database. Exiting...');
      process.exit(1);
    }

    // PERFORMANCE: Pre-warm origins cache on startup to prevent blocking preflight requests
    await preWarmCache();

    await clearUploadTemp().catch(err =>
      console.warn('⚠ Upload temp cleanup failed (non-fatal):', err?.message ?? err)
    );

    // Pre-download Essentia audio models to disk (no-op if already cached ~26 MB total)
    if (process.env.AUDIO_MOOD_ANALYSIS !== 'off') {
      prewarmAudioModels().catch(err =>
        console.warn('⚠ Audio model pre-warm failed (non-fatal):', err?.message ?? err)
      );
    }

    // Rehydrate event-close payout schedules from database, then keep re-checking
    // every 24h so events beyond the ~24-day setTimeout limit get scheduled
    // without requiring a server restart.
    rehydrateEventCloseSchedules().catch(err =>
      console.warn('⚠ Event-close payout rehydration failed (non-fatal):', err?.message ?? err)
    );
    startPeriodicRehydration();
    startMissedStockRetry();
    startSecurityMonitoring();

    // PERFORMANCE: Start background refresh to keep cache warm (prevents cache misses)
    startBackgroundRefresh();

    // SECURITY: Configure CORS with dynamic allowed origins from database
    // Origins are checked synchronously using pre-warmed cache (no DB queries on preflight)
    const corsMiddleware = configureCors();
    app.use(corsMiddleware);
    console.log('🔒 CORS: Configured with pre-warmed cache and background refresh');

    // SECURITY: Apply global rate limiting AFTER CORS so 429 responses include CORS headers
    // This allows the browser to properly read rate limit errors instead of treating them as network errors
    app.use(globalRateLimit);
    console.log('🔒 Rate limiting: Applied after CORS middleware');

    // SECURITY: Apply CSRF protection to all state-changing operations
    app.use(csrfProtection);

    // SECURITY: Require JSON content-type for POST/PUT/PATCH requests
    app.use(requireJsonContentType);

    // SECURITY: Static file serving after CORS - only accessible from whitelisted origins
    // Legacy local uploads (being migrated to S3)
    app.use('/api/uploads/artist-photos', express.static(path.join(__dirname, '../uploads/artist-photos')));

    // SECURITY: Body parsers applied AFTER CORS/CSRF to prevent resource exhaustion attacks
    // Malicious requests are rejected before parsing large payloads (up to 50mb)
    //
    // Preserve raw body for the PayMongo webhook route so signature verification
    // uses the exact bytes received, not a re-serialized version.
    app.use('/api/subscription/webhook', express.json({
      limit: '1mb',
      verify: (req: any, _res, buf) => {
        req.rawBody = buf.toString('utf8');
      },
    }));

    // Preserve raw body for WooCommerce order webhooks (HMAC-SHA256 verification)
    app.use('/api/public/webhook/woocommerce', express.json({
      limit: '1mb',
      verify: (req: any, _res, buf) => {
        req.rawBody = buf.toString('utf8');
      },
    }));

    // Preserve raw body for Loyverse webhooks (HMAC-SHA1 verification)
    app.use('/api/public/webhook/loyverse', express.json({
      limit: '1mb',
      verify: (req: any, _res, buf) => {
        req.rawBody = buf.toString('utf8');
      },
    }));

    // Preserve raw body for Shopee webhooks (HMAC-SHA256 verification)
    app.use('/api/public/webhook/shopee', express.json({
      limit: '1mb',
      verify: (req: any, _res, buf) => {
        req.rawBody = buf.toString('utf8');
      },
    }));

    app.use(express.json({ limit: '50mb' }));
    app.use(express.urlencoded({ extended: true, limit: '50mb' }));
    app.use(cookieParser());
    console.log('🔒 Body parsers: Configured after security middleware');

    // SECURITY: Records who opens, exports or changes sensitive data
    app.use(securityLogMiddleware);

    // DEV ONLY: artificial response delay to test loading spinners locally
    // Set API_DELAY_MS in your .env to enable (e.g. API_DELAY_MS=1500)
    if (process.env.NODE_ENV !== 'production' && process.env.API_DELAY_MS) {
      const delayMs = parseInt(process.env.API_DELAY_MS, 10);
      app.use((_req, _res, next) => setTimeout(next, delayMs));
      console.log(`🐢 DEV: Artificial API delay enabled — ${delayMs}ms per request`);
    }

    // Import and register routes (must be done after CORS and CSRF middleware)
    console.log('📦 Loading route modules...');

    const routeModules = [
      { name: 'auth', path: './routes/auth' },
      { name: 'users', path: './routes/users' },
      { name: 'artists', path: './routes/artists' },
      { name: 'releases', path: './routes/releases' },
      { name: 'events', path: './routes/events' },
      { name: 'fundraisers', path: './routes/fundraisers' },
      { name: 'financial', path: './routes/financial' },
      { name: 'public', path: './routes/public' },
      { name: 'brand', path: './routes/brand' },
      { name: 'dashboard', path: './routes/dashboard' },
      { name: 'profile', path: './routes/profile' },
      { name: 'invite', path: './routes/invite' },
      { name: 'email', path: './routes/email' },
      { name: 'system', path: './routes/system' },
      { name: 'songs', path: './routes/songs' },
      { name: 'songwriters', path: './routes/songwriters' },
      { name: 'syncLicensing', path: './routes/syncLicensing' },
      { name: 'scanner', path: './routes/scanner' },
      { name: 'notifications', path: './routes/notifications' },
      { name: 'pressCampaign', path: './routes/pressCampaign' },
      { name: 'aiChat', path: './routes/aiChat' },
      { name: 'securityLog', path: './routes/securityLog' },
      { name: 'deliveryAddresses', path: './routes/deliveryAddresses' },
      { name: 'subscription', path: './routes/subscription' },
      { name: 'releaseTaskTemplates', path: './routes/releaseTaskTemplates' },
      { name: 'eventAccess', path: './routes/eventAccess' },
      { name: 'eventBrandCollab', path: './routes/eventBrandCollab' },
      { name: 'pressCampaignAccess', path: './routes/pressCampaignAccess' },
      { name: 'pressCampaignBrandCollab', path: './routes/pressCampaignBrandCollab' },
      { name: 'fundraiserAccess', path: './routes/fundraiserAccess' },
      { name: 'fundraiserBrandCollab', path: './routes/fundraiserBrandCollab' },
      { name: 'publicWristband', path: './routes/publicWristband' },
      { name: 'products', path: './routes/product' },
      { name: 'productCategories', path: './routes/productCategory' },
      { name: 'productAttributes', path: './routes/productAttribute' },
      { name: 'locations', path: './routes/location' },
      { name: 'woocommerceSync', path: './routes/woocommerceSync' },
      { name: 'woocommerceWebhook', path: './routes/woocommerceWebhook' },
      { name: 'loyverseSync', path: './routes/loyverseSync' },
      { name: 'loyverseWebhook', path: './routes/loyverseWebhook' },
      { name: 'shopeeSync', path: './routes/shopeeSync' },
      { name: 'shopeeAuth', path: './routes/shopeeAuth' },
      { name: 'shopeeWebhook', path: './routes/shopeeWebhook' },
    ];

    // Load all route modules in parallel with detailed error reporting
    const routeResults = await Promise.allSettled(
      routeModules.map(async (module) => {
        try {
          const imported = await import(module.path);
          return { name: module.name, router: imported.default };
        } catch (error) {
          console.error(`❌ Failed to load route module '${module.name}' from '${module.path}':`, error);
          throw new Error(`Route module '${module.name}' failed to load: ${error instanceof Error ? error.message : 'Unknown error'}`);
        }
      })
    );

    // Check for any failed imports
    const failedImports = routeResults.filter(result => result.status === 'rejected');
    if (failedImports.length > 0) {
      console.error(`❌ Failed to load ${failedImports.length} route module(s):`);
      failedImports.forEach((result, index) => {
        if (result.status === 'rejected') {
          console.error(`   - ${routeModules[routeResults.indexOf(result)].name}: ${result.reason}`);
        }
      });
      throw new Error(`Failed to load ${failedImports.length} route module(s). Check logs above for details.`);
    }

    // Extract successfully loaded routes
    const routes = routeResults
      .filter((result): result is PromiseFulfilledResult<{ name: string; router: any }> => result.status === 'fulfilled')
      .reduce((acc, result) => {
        acc[result.value.name] = result.value.router;
        return acc;
      }, {} as Record<string, any>);

    const authRoutes = routes.auth;
    const userRoutes = routes.users;
    const artistRoutes = routes.artists;
    const releaseRoutes = routes.releases;
    const eventRoutes = routes.events;
    const fundraiserRoutes = routes.fundraisers;
    const financialRoutes = routes.financial;
    const publicRoutes = routes.public;
    const brandRoutes = routes.brand;
    const dashboardRoutes = routes.dashboard;
    const profileRoutes = routes.profile;
    const inviteRoutes = routes.invite;
    const emailRoutes = routes.email;
    const systemRoutes = routes.system;
    const songRoutes = routes.songs;
    const songwriterRoutes = routes.songwriters;
    const syncLicensingRoutes = routes.syncLicensing;
    const scannerRoutes = routes.scanner;
    const notificationRoutes = routes.notifications;
    const pressCampaignRoutes = routes.pressCampaign;
    const aiChatRoutes = routes.aiChat;
    const deliveryAddressRoutes = routes.deliveryAddresses;
    const subscriptionRoutes = routes.subscription;
    const releaseTaskTemplateRoutes = routes.releaseTaskTemplates;
    const eventAccessRoutes = routes.eventAccess;
    const eventBrandCollabRoutes = routes.eventBrandCollab;
    const pressCampaignAccessRoutes = routes.pressCampaignAccess;
    const pressCampaignBrandCollabRoutes = routes.pressCampaignBrandCollab;
    const fundraiserAccessRoutes = routes.fundraiserAccess;
    const fundraiserBrandCollabRoutes = routes.fundraiserBrandCollab;
    const publicWristbandRoutes = routes.publicWristband;
    const productRoutes = routes.products;
    const productCategoryRoutes = routes.productCategories;
    const productAttributeRoutes = routes.productAttributes;
    const locationRoutes = routes.locations;
    const woocommerceSyncRoutes = routes.woocommerceSync;
    const woocommerceWebhookRoutes = routes.woocommerceWebhook;
    const loyverseSyncRoutes = routes.loyverseSync;
    const loyverseWebhookRoutes = routes.loyverseWebhook;
    const shopeeSyncRoutes = routes.shopeeSync;
    const shopeeAuthRoutes = routes.shopeeAuth;

    console.log(`✅ Successfully loaded ${routeResults.length} route modules`);

    // API Routes (protected)
    app.use('/api/auth', authRoutes);
    app.use('/api/users', userRoutes);
    app.use('/api/artists', artistRoutes);
    app.use('/api/releases', releaseRoutes);
    app.use('/api/events', eventRoutes);
    app.use('/api/fundraisers', fundraiserRoutes);
    app.use('/api/financial', financialRoutes);
    app.use('/api/brands', brandRoutes);
    app.use('/api/dashboard', dashboardRoutes);
    app.use('/api/profile', profileRoutes);
    app.use('/api/invite', inviteRoutes);
    app.use('/api/email', emailRoutes);
    app.use('/api/songs', songRoutes);
    app.use('/api/songwriters', songwriterRoutes);
    app.use('/api/sync-licensing', syncLicensingRoutes);
    app.use('/api/press-campaigns', pressCampaignRoutes);
    app.use('/api/ai-chat', aiChatRoutes);
    app.use('/api/security-log', routes.securityLog);
    app.use('/api/delivery-addresses', deliveryAddressRoutes);
    app.use('/api/subscription', subscriptionRoutes);
    app.use('/api/release-task-templates', releaseTaskTemplateRoutes);
    app.use('/api/event-access', eventAccessRoutes);
    app.use('/api/event-brand-collab', eventBrandCollabRoutes);
    app.use('/api/press-campaign-access', pressCampaignAccessRoutes);
    app.use('/api/press-campaign-brand-collab', pressCampaignBrandCollabRoutes);
    app.use('/api/fundraiser-access', fundraiserAccessRoutes);
    app.use('/api/fundraiser-brand-collab', fundraiserBrandCollabRoutes);
    app.use('/api/products', productRoutes);
    app.use('/api/product-categories', productCategoryRoutes);
    app.use('/api/product-attributes', productAttributeRoutes);
    app.use('/api/locations', locationRoutes);
    app.use('/api/woocommerce-sync', woocommerceSyncRoutes);
    app.use('/api/loyverse-sync', loyverseSyncRoutes);
    app.use('/api/shopee-sync', shopeeSyncRoutes);
    app.use('/api/shopee-auth', shopeeAuthRoutes);

    // WooCommerce webhook receiver (public — no auth, verified by HMAC signature)
    app.use('/api/public/webhook/woocommerce', woocommerceWebhookRoutes);

    // Loyverse webhook receiver (public — no auth, verified by HMAC signature)
    app.use('/api/public/webhook/loyverse', loyverseWebhookRoutes);

    // Shopee push webhook receiver (public — no auth, verified by HMAC-SHA256 Authorization header)
    const shopeeWebhookRoutes = routes.shopeeWebhook;
    app.use('/api/public/webhook/shopee', shopeeWebhookRoutes);

    // Public API Routes (no authentication required)
    app.use('/api/public', publicRoutes);
    app.use('/api/public', publicWristbandRoutes);

    // Scanner API Routes (login is public, other routes use scanner JWT middleware)
    app.use('/api/scanner', scannerRoutes);

    // Notification API Routes
    app.use('/api/notifications', notificationRoutes);

    // System API Routes (system user authentication required)
    app.use('/api/system', systemRoutes);

    // Health check and test routes (registered after CORS)
    app.get('/api/health', (req, res) => {
      res.json({ status: 'OK', message: 'Label Dashboard API is running' });
    });

    app.get('/api/db-test', async (req, res) => {
      try {
        const isConnected = await initializeDatabase();
        if (isConnected) {
          res.json({ status: 'OK', message: 'Database connection and models synchronized successfully' });
        } else {
          res.status(500).json({ status: 'ERROR', message: 'Database connection failed' });
        }
      } catch (error: any) {
        res.status(500).json({ status: 'ERROR', message: 'Database connection failed', error: error.message });
      }
    });

    // Create server
    var server, port;
    if (process.env.HTTPS_KEY_FILE && process.env.HTTPS_CERT_FILE) {
      console.log("🔒 Key & certificate found. Using HTTPS..");
      const httpsOptions = {
          key: fs.readFileSync(process.env.HTTPS_KEY_FILE),
          cert: fs.readFileSync(process.env.HTTPS_CERT_FILE)
      }
      server = https.createServer(httpsOptions, app);
      port = HTTPS_PORT;

      // ai-chat-service looks things up over localhost, which the certificate isn't valid for,
      // so also accept plain HTTP from this server only
      http.createServer(app)
        .on('error', err => console.error(`❌ Local HTTP on port ${HTTP_PORT} failed, so AI features will not work:`, err.message))
        .listen(Number(HTTP_PORT), '127.0.0.1', () => console.log(`🏠 Also on http://127.0.0.1:${HTTP_PORT} for this server only`));
    } else {
      console.log("🔓 No key & certificate. Using HTTP..");
      server = http.createServer(app);
      port = HTTP_PORT;
    }

    // Start server
    server.listen(port, () => {
      console.log(`🚀 Server is running on port ${port}`);
      console.log(`📖 API Endpoints:`);
      console.log(`   Health Check: GET http://localhost:${port}/api/health`);
      console.log(`   DB Test: GET http://localhost:${port}/api/db-test`);
      console.log(`\n🔐 Authentication:`);
      console.log(`   Login: POST http://localhost:${port}/api/auth/login`);
      console.log(`   Logout: POST http://localhost:${port}/api/auth/logout`);
      console.log(`   Current User: GET http://localhost:${port}/api/auth/me`);
      console.log(`\n👥 User Management:`);
      console.log(`   Check Username: POST http://localhost:${port}/api/users/check-username`);
      console.log(`   Send Reset Link: POST http://localhost:${port}/api/users/send-reset-link`);
      console.log(`\n🎤 Artist Management:`);
      console.log(`   Get Artists: GET http://localhost:${port}/api/artists`);
      console.log(`   Create Artist: POST http://localhost:${port}/api/artists`);
      console.log(`   Update Artist: PUT http://localhost:${port}/api/artists/:id`);
      console.log(`\n💿 Release Management:`);
      console.log(`   Get Releases: GET http://localhost:${port}/api/releases`);
      console.log(`   Create Release: POST http://localhost:${port}/api/releases`);
      console.log(`\n🎫 Event & Tickets:`);
      console.log(`   Get Events: GET http://localhost:${port}/api/events`);
      console.log(`   Create Event: POST http://localhost:${port}/api/events`);
      console.log(`   Add Ticket: POST http://localhost:${port}/api/events/tickets`);
      console.log(`\n💰 Financial:`);
      console.log(`   Add Earning: POST http://localhost:${port}/api/financial/earnings`);
      console.log(`   Add Payment: POST http://localhost:${port}/api/financial/payments`);
      console.log(`   Financial Summary: GET http://localhost:${port}/api/financial/summary`);
      console.log(`\n🏢 Brand Settings:`);
      console.log(`   Get Brand by Domain: GET http://localhost:${port}/api/brands/by-domain`);
      console.log(`   Get Brand Settings: GET http://localhost:${port}/api/brands/:brandId`);
      console.log(`\n🌐 Public API:`);
      console.log(`   Buy Ticket: POST http://localhost:${port}/api/public/tickets/buy`);
      console.log(`   Verify Ticket: POST http://localhost:${port}/api/public/tickets/verify`);
      console.log(`   Payment Webhook: POST http://localhost:${port}/api/public/webhook/payment`);
      console.log(`\n🔧 System API (System Users Only - Cross-Brand Access):`);
      console.log(`   System Login: POST http://localhost:${port}/api/system/auth/login`);
      console.log(`   System Auth Check: GET http://localhost:${port}/api/system/auth/me`);
      console.log(`   Artists Due Payment (All Brands): GET http://localhost:${port}/api/system/artists-due-payment`);
    });
  } catch (error) {
    console.error('❌ Failed to start server:', error);
    process.exit(1);
  }
};

startServer();

export default app;