import crypto from 'crypto';
import { Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { User } from '../models';
import { DashboardAccount, findDashboardAccounts } from '../utils/dashboardDirectory';
import {
  buildDashboardGoogleUrl,
  fetchDashboardGoogleProfile,
  getDashboardGoogleConfig,
} from '../utils/dashboardGoogleOAuth';
import { sendDashboardLinksEmail } from '../utils/emailService';
import { createExchangeCode } from '../utils/oauthExchangeCodes';

const loginPageUrl = (params: Record<string, string> = {}): string => {
  const appUrl = process.env.SPINDLY_APP_URL ||
    (process.env.NODE_ENV === 'production' ? 'https://spindly.app' : 'http://localhost:1234');
  const query = new URLSearchParams(params).toString();
  return `${appUrl.replace(/\/$/, '')}/login${query ? `?${query}` : ''}`;
};

/** Records the login and returns the dashboard URL carrying its one-time code. */
const handOverToDashboard = async (user: User, account: DashboardAccount, authMethod: 'google' | 'email_link') => {
  await user.update({ last_logged_in: new Date() });
  const exchangeCode = createExchangeCode({
    userId: user.id,
    brandId: account.brandId,
    profileIncomplete: !user.username,
    needsTerms: false,
    needsBrandName: false,
    authMethod,
  }, 60 * 1000);
  return `${account.googleCallbackUrl}?code=${exchangeCode}`;
};

// ─── Find your dashboard ──────────────────────────────────────────────────────
// Emails one single-use sign-in link per dashboard. The link opens the spindly.app login page,
// which asks for a click before using it: mail scanners open links, and would use it up otherwise.
// The token sits after the # so it never reaches server logs.

const EMAIL_LINK_TTL_MS = 15 * 60 * 1000;

interface EmailLink {
  email: string;
  brandId: number;
  brandName: string;
  expiresAt: number;
}
const emailLinks = new Map<string, EmailLink>();

const getEmailLink = (token: unknown): EmailLink | null => {
  const link = typeof token === 'string' ? emailLinks.get(token) : undefined;
  return link && link.expiresAt >= Date.now() ? link : null;
};

const createEmailLink = (email: string, account: DashboardAccount): string => {
  const token = crypto.randomBytes(32).toString('hex');
  emailLinks.set(token, {
    email,
    brandId: account.brandId,
    brandName: account.brandName,
    expiresAt: Date.now() + EMAIL_LINK_TTL_MS,
  });
  return `${loginPageUrl()}#link=${token}`;
};

const EMAIL_COOLDOWN_MS = 2 * 60 * 1000;
const recentlyEmailed = new Map<string, number>(); // email → cooldown end

const emailDashboardLinks = async (email: string): Promise<void> => {
  const now = Date.now();
  for (const [key, until] of recentlyEmailed) {
    if (until <= now) recentlyEmailed.delete(key);
  }
  if (recentlyEmailed.has(email)) return;

  const accounts = await findDashboardAccounts(email);
  // Checked again because a parallel request may have sent the email during the lookup
  if (accounts.length === 0 || recentlyEmailed.has(email)) return;

  recentlyEmailed.set(email, Date.now() + EMAIL_COOLDOWN_MS);
  const sent = await sendDashboardLinksEmail(
    email,
    accounts.map(account => ({ ...account, signInUrl: createEmailLink(email, account) }))
  );
  if (!sent) recentlyEmailed.delete(email);
};

/**
 * Emails a person sign-in links for the dashboards they have accounts on. Responds before looking anything
 * up, so neither the response nor its timing reveals whether an account exists.
 */
export const findDashboard = async (req: Request, res: Response) => {
  const { email } = req.body;
  if (typeof email !== 'string' || email.length > 255 || !/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(email.trim())) {
    return res.status(400).json({ error: 'Please enter a valid email address' });
  }

  res.json({ message: 'If you have an account, we have emailed your sign-in links.' });

  emailDashboardLinks(email.trim().toLowerCase()).catch(error =>
    console.error('Find dashboard error:', error)
  );
};

const EXPIRED_LINK = 'This link has expired or was already used. Enter your email to get a new one.';

/** Tells the page which account a link is for, without using it up. */
export const previewEmailLink = async (req: Request, res: Response) => {
  const link = getEmailLink(req.body.token);
  if (!link) return res.status(400).json({ error: EXPIRED_LINK });
  return res.json({ brand_name: link.brandName, email: link.email });
};

export const useEmailLink = async (req: Request, res: Response) => {
  try {
    const link = getEmailLink(req.body.token);
    if (!link) return res.status(400).json({ error: EXPIRED_LINK });

    // Single use. Deleted before any await so parallel requests can't both succeed.
    emailLinks.delete(req.body.token);

    // Looked up again in case the account, brand or domain changed since the email was sent
    const account = (await findDashboardAccounts(link.email)).find(a => a.brandId === link.brandId);
    const user = account && await User.findByPk(account.userId);
    if (!account || !user) return res.status(400).json({ error: 'This account is no longer available.' });

    return res.json({ redirect_url: await handOverToDashboard(user, account, 'email_link') });
  } catch (error) {
    console.error('Email link sign-in error:', error);
    return res.status(500).json({ error: 'Something went wrong. Please request a new link.' });
  }
};

// ─── Google sign-in ───────────────────────────────────────────────────────────
// 1. The page keeps a random verifier and sends its SHA-256 hash (challenge) with the redirect.
// 2. Google returns to the shared dashboard callback, which hands over to
//    completeSpindlyGoogleCallback. The browser goes back to the login page with a sign-in code.
// 3. The page uses code + verifier to list its dashboards, then to pick one. Without the verifier
//    the code is useless, so nobody can sign another person in through a crafted link.
// 4. The pick returns a one-time code for that dashboard's own google-callback page.

interface PendingSignIn {
  accounts: DashboardAccount[];
  challenge: string;
  expiresAt: number;
}
const pendingSignIns = new Map<string, PendingSignIn>();

setInterval(() => {
  const now = Date.now();
  for (const [code, entry] of pendingSignIns) {
    if (entry.expiresAt < now) pendingSignIns.delete(code);
  }
  for (const [token, link] of emailLinks) {
    if (link.expiresAt < now) emailLinks.delete(token);
  }
}, 60_000).unref();

const getPendingSignIn = (code: unknown, verifier: unknown): PendingSignIn | null => {
  if (typeof code !== 'string' || typeof verifier !== 'string') return null;
  const entry = pendingSignIns.get(code);
  if (!entry || entry.expiresAt < Date.now()) return null;
  const actual = crypto.createHash('sha256').update(verifier).digest();
  const expected = Buffer.from(entry.challenge, 'base64url');
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected) ? entry : null;
};

export const spindlyGoogleRedirect = async (req: Request, res: Response) => {
  const config = getDashboardGoogleConfig();
  if (!config || !process.env.JWT_SECRET) {
    console.error('Spindly Google sign-in is not configured');
    return res.redirect(loginPageUrl({ error: 'google_auth_failed' }));
  }

  const challenge = req.query.challenge;
  if (typeof challenge !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) {
    return res.redirect(loginPageUrl({ error: 'google_auth_failed' }));
  }

  const state = jwt.sign({ flow: 'spindly', challenge }, process.env.JWT_SECRET, { expiresIn: '10m' });
  return res.redirect(buildDashboardGoogleUrl(config.clientId, config.redirectUri, state));
};

/** Called by dashboardGoogleCallback, which has already verified the signed state. */
export const completeSpindlyGoogleCallback = async (req: Request, res: Response, challenge: string) => {
  const { code, error: googleError } = req.query as Record<string, string>;
  if (googleError) return res.redirect(loginPageUrl({ error: 'google_cancelled' }));
  if (!code) return res.redirect(loginPageUrl({ error: 'google_auth_failed' }));

  try {
    const profile = await fetchDashboardGoogleProfile(code);
    if (!profile.email_verified) {
      return res.redirect(loginPageUrl({ error: 'google_unverified_email' }));
    }

    const accounts = await findDashboardAccounts(profile.email, profile.sub);
    if (accounts.length === 0) {
      return res.redirect(loginPageUrl({ error: 'google_account_not_found' }));
    }

    const signInCode = crypto.randomBytes(32).toString('hex');
    pendingSignIns.set(signInCode, { accounts, challenge, expiresAt: Date.now() + 5 * 60 * 1000 });
    return res.redirect(loginPageUrl({ code: signInCode }));
  } catch (error) {
    // Log the message only: an axios error object includes the client secret
    console.error('Spindly Google callback error:', error instanceof Error ? error.message : 'unknown');
    return res.redirect(loginPageUrl({ error: 'google_auth_failed' }));
  }
};

export const spindlyGoogleAccounts = async (req: Request, res: Response) => {
  const entry = getPendingSignIn(req.body.code, req.body.verifier);
  if (!entry) return res.status(400).json({ error: 'Your sign-in has expired. Please try again.' });

  return res.json({
    brands: entry.accounts.map(a => ({ id: a.brandId, name: a.brandName, logo_url: a.logoUrl })),
  });
};

export const spindlyGoogleSelect = async (req: Request, res: Response) => {
  try {
    const entry = getPendingSignIn(req.body.code, req.body.verifier);
    if (!entry) return res.status(400).json({ error: 'Your sign-in has expired. Please try again.' });

    const account = entry.accounts.find(a => a.brandId === req.body.brand_id);
    if (!account) return res.status(400).json({ error: 'Invalid label selection' });

    // Single use. Deleted before any await so parallel requests can't both succeed.
    pendingSignIns.delete(req.body.code);

    const user = await User.findOne({ where: { id: account.userId, brand_id: account.brandId } });
    if (!user) return res.status(400).json({ error: 'This account is no longer available.' });
    return res.json({ redirect_url: await handOverToDashboard(user, account, 'google') });
  } catch (error) {
    console.error('Spindly Google select error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
};
