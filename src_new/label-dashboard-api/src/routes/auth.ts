import { Router } from 'express';
import { login, logout, checkAuth, forgotPassword, resetPassword, validateResetHash, completeProfile, organizerSignup, organizerLogin, organizerGoogleRedirect, organizerGoogleCallback, organizerGoogleExchange, ticketingForgotPassword, ticketingValidateResetHash, dashboardGoogleRedirect, dashboardGoogleCallback, dashboardGoogleExchange, generateAdminAccessCode, exchangeAdminAccessCode } from '../controllers/authController';
import { audienceSignup, audienceLogin, audienceGetMe, audienceForgotPassword, audienceResetPassword, audienceValidateResetHash, audienceVerifyEmail, audienceResendVerification, audienceResendVerificationByEmail, audienceGoogleRedirect, audienceGoogleCallback, audienceGoogleExchange, audienceFacebookRedirect, audienceFacebookCallback, audienceOAuthExchange, audienceUpdateProfile, audienceUploadProfilePhoto, profilePhotoUpload, audienceAcceptTerms, audienceGetEmailPreferences, audienceUpdateEmailPreferences, audienceGetPushNotifPreferences, audienceUpdatePushNotifPreferences, audienceUpdatePrivacy } from '../controllers/audienceAuthController';
import { authenticateToken, authenticateAudienceToken, requireAdmin } from '../middleware/auth';
import { authRateLimit, findDashboardRateLimit, spindlySignInRateLimit } from '../middleware/rateLimiting';
import { findDashboard, previewEmailLink, spindlyGoogleAccounts, spindlyGoogleRedirect, spindlyGoogleSelect, useEmailLink } from '../controllers/spindlyAuthController';

const router = Router();

router.post('/admin-access-code', authenticateToken, requireAdmin, generateAdminAccessCode);
router.post('/exchange-admin-access-code', authRateLimit, exchangeAdminAccessCode);
router.post('/login', authRateLimit, login);
router.post('/logout', logout);
router.get('/me', authenticateToken, checkAuth);
router.post('/forgot-password', authRateLimit, forgotPassword);
router.post('/reset-password', authRateLimit, resetPassword);
router.post('/complete-profile', authRateLimit, completeProfile);
router.get('/validate-reset-hash/:hash', validateResetHash);

// Ticketing portal auth
const ticketingRouter = Router();
ticketingRouter.post('/signup', authRateLimit, organizerSignup);
ticketingRouter.post('/login', authRateLimit, organizerLogin);
ticketingRouter.post('/forgot-password', authRateLimit, ticketingForgotPassword);
ticketingRouter.get('/validate-reset-hash/:hash', ticketingValidateResetHash);
ticketingRouter.get('/google', authRateLimit, organizerGoogleRedirect);
ticketingRouter.get('/google/callback', organizerGoogleCallback);
ticketingRouter.post('/google/exchange', authRateLimit, organizerGoogleExchange);
router.use('/ticketing', ticketingRouter);

// Audience auth
const audienceRouter = Router();
audienceRouter.post('/signup', authRateLimit, audienceSignup);
audienceRouter.post('/login', authRateLimit, audienceLogin);
audienceRouter.get('/me', authenticateAudienceToken, audienceGetMe);
audienceRouter.patch('/me', authenticateAudienceToken, audienceUpdateProfile);
audienceRouter.post('/me/photo', authenticateAudienceToken, profilePhotoUpload.single('photo'), audienceUploadProfilePhoto);
audienceRouter.post('/forgot-password', authRateLimit, audienceForgotPassword);
audienceRouter.post('/reset-password', authRateLimit, audienceResetPassword);
audienceRouter.get('/validate-reset-hash/:hash', audienceValidateResetHash);
audienceRouter.get('/verify-email', audienceVerifyEmail);
audienceRouter.post('/resend-verification', authRateLimit, authenticateAudienceToken, audienceResendVerification);
audienceRouter.post('/resend-verification-by-email', authRateLimit, audienceResendVerificationByEmail);
audienceRouter.get('/google', authRateLimit, audienceGoogleRedirect);
audienceRouter.get('/google/callback', audienceGoogleCallback);
audienceRouter.post('/google/exchange', authRateLimit, audienceGoogleExchange);
audienceRouter.get('/facebook', authRateLimit, audienceFacebookRedirect);
audienceRouter.get('/facebook/callback', audienceFacebookCallback);
audienceRouter.post('/facebook/exchange', authRateLimit, audienceOAuthExchange);
audienceRouter.post('/accept-terms', authenticateAudienceToken, audienceAcceptTerms);
audienceRouter.get('/me/email-preferences', authenticateAudienceToken, audienceGetEmailPreferences);
audienceRouter.patch('/me/email-preferences', authenticateAudienceToken, audienceUpdateEmailPreferences);
audienceRouter.get('/me/push-notif-preferences', authenticateAudienceToken, audienceGetPushNotifPreferences);
audienceRouter.patch('/me/push-notif-preferences', authenticateAudienceToken, audienceUpdatePushNotifPreferences);
audienceRouter.patch('/me/privacy', authenticateAudienceToken, audienceUpdatePrivacy);
router.use('/audience', audienceRouter);

// Dashboard portal Google auth
const dashboardRouter = Router();
dashboardRouter.get('/google', authRateLimit, dashboardGoogleRedirect);
dashboardRouter.get('/google/callback', dashboardGoogleCallback);
dashboardRouter.post('/google/exchange', authRateLimit, dashboardGoogleExchange);
router.use('/dashboard', dashboardRouter);

// Spindly.app sign-in: finds a person's dashboards, then hands over to the dashboard itself.
// Google returns to /dashboard/google/callback above, so no extra redirect URI is needed.
const spindlyRouter = Router();
spindlyRouter.post('/find-dashboard', findDashboardRateLimit, findDashboard);
spindlyRouter.post('/email-link/preview', spindlySignInRateLimit, previewEmailLink);
spindlyRouter.post('/email-link/use', spindlySignInRateLimit, useEmailLink);
spindlyRouter.get('/google', spindlySignInRateLimit, spindlyGoogleRedirect);
spindlyRouter.post('/google/accounts', spindlySignInRateLimit, spindlyGoogleAccounts);
spindlyRouter.post('/google/select', spindlySignInRateLimit, spindlyGoogleSelect);
router.use('/spindly', spindlyRouter);

export default router;