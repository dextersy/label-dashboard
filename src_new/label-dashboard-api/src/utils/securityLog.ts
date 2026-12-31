import { NextFunction, Request, Response } from 'express';
import { Op, QueryTypes } from 'sequelize';
import { sequelize } from '../config/database';
import { Artist, LoginAttempt, SecurityLog, User } from '../models';
import type { SecurityLogCategory } from '../models/SecurityLog';
import { sendEmail } from './emailService';
import { escapeHtml } from './htmlUtils';
import { createNotification, createNotificationsForUsers } from './notificationService';
import { getSuperadminUserIds } from './superadmin';

const RETENTION_DAYS = 180;
const DAY_MS = 24 * 60 * 60 * 1000;

interface Rule {
  methods: string[];
  path: RegExp; // matched against the lowercase path after /api, without a trailing slash
  category: SecurityLogCategory;
  action: string;
}

const rule = (category: SecurityLogCategory, action: string, methods: string, path: RegExp): Rule =>
  ({ category, action, methods: methods.split(' '), path });

/** The first match counts. Add new routes that show, export or change sensitive data here. */
export const RULES: Rule[] = [
  rule('export', 'ticket_buyers', 'GET', /^\/events\/tickets\/(pending\/)?csv$/),
  rule('export', 'earnings', 'GET', /^\/financial\/(earnings|royalties)\/csv$/),
  rule('export', 'song_files', 'GET', /^\/songs\/[^/]+\/download-(master|mp3)$/),
  rule('export', 'song_files', 'GET', /^\/releases\/[^/]+\/download-(masters|mp3s)$/),
  rule('export', 'sync_pitch_files', 'GET', /^\/sync-licensing\/[^/]+\/download-(masters|lyrics|bsheet)$/),

  rule('view', 'payout_accounts', 'GET', /^\/(artists|brands)\/[^/]+\/payment-methods$/),
  rule('view', 'payouts', 'GET', /^\/(financial\/payments(\/[^/]+)?|financial\/artists\/[^/]+\/payments|brands\/[^/]+\/payments(\/[^/]+)?)$/),
  rule('view', 'earnings', 'GET', /^\/(financial\/(royalties|earnings(\/[^/]+)?|artists\/[^/]+\/earnings)|releases\/[^/]+\/earnings)$/),
  rule('view', 'ticket_buyers', 'GET', /^\/events\/tickets$/),
  rule('view', 'audience_users', 'GET', /^\/users\/audience$/),
  rule('view', 'donors', 'GET', /^\/fundraisers\/donations$/),
  rule('view', 'sent_email', 'GET', /^\/email\/[^/]+$/),
  rule('view', 'security_log', 'GET', /^\/security-log$/),

  rule('change', 'payout_account_removed', 'DELETE', /^\/(artists|brands)\/[^/]+\/payment-methods\/[^/]+$/),
  rule('change', 'payout_account_changed', 'POST PUT', /^\/(artists|brands)\/[^/]+\/payment-methods(\/[^/]+(\/set-default)?)?$/),
  rule('change', 'payout_settings', 'PUT', /^\/(artists|brands)\/[^/]+\/payout-settings$/),
  rule('change', 'payout_sent', 'POST', /^\/(financial\/payments|financial\/admin\/pay-all-balances|brands\/[^/]+\/payments)$/),
  rule('change', 'admin_toggled', 'POST', /^\/users\/toggle-admin$/),
  rule('change', 'admin_invited', 'POST', /^\/users\/invite-admin$/),
  rule('change', 'artist_access', 'POST DELETE', /^\/artists\/[^/]+\/team\/[^/]+$/),
  rule('change', 'artist_access', 'POST', /^\/users\/(invite|remove-team-member)$/),
  rule('change', 'collaborator_access', 'POST PATCH DELETE', /^\/(event-access|fundraiser-access|press-campaign-access)\/[^/]+\/collaborators$/),
  rule('change', 'collaborator_access', 'POST PATCH DELETE', /^\/(event|fundraiser|press-campaign)-brand-collab\/[^/]+\/brand-collaborators$/),
  rule('change', 'label_settings', 'PUT', /^\/brands\/[^/]+$/),
  rule('change', 'password', 'POST', /^\/profile\/change-password$/),
];

// Only these are saved from the query and body, and only as numbers. Anything else could be personal data.
const DETAIL_IDS = ['user_id', 'artist_id', 'event_id', 'release_id', 'fundraiser_id', 'target_brand_id'];

// Distinct records opened, or all requests, before superadmins are alerted
const LIMITS: Partial<Record<SecurityLogCategory, { minutes: number; records: number; total: number; text: string }>> = {
  export: { minutes: 60, records: 20, total: 60, text: 'downloaded or exported an unusual number of files' },
  view: { minutes: 60, records: 50, total: 300, text: 'opened an unusual number of sensitive records' },
  denied: { minutes: 10, records: 15, total: 50, text: 'was repeatedly refused access to records' },
};

const lastAlert = new Map<string, number>();

function cleanPath(req: Request): string {
  const raw = req.originalUrl.split('?')[0].replace(/^\/api(?=\/)/i, '');
  let path = raw;
  try {
    path = decodeURIComponent(raw);
  } catch { /* keep it encoded */ }
  // Long segments are invite and reset codes, not record IDs
  return path.toLowerCase().replace(/(.)\/$/, '$1').split('/')
    .map(part => (/^[\w-]{20,}$/.test(part) && !/^[a-z]+(-[a-z]+)+$/.test(part) ? '[removed]' : part)).join('/');
}

function getDetails(req: Request): string | null {
  const found = DETAIL_IDS.flatMap(name => {
    const value = req.body?.[name] ?? req.query[name];
    return /^\d{1,12}$/.test(String(value ?? '')) ? [`${name}=${value}`] : [];
  });
  return found.length ? found.join(', ').slice(0, 255) : null;
}

/** What to log about a finished request, or null for nothing. */
export function classify(method: string, path: string, status: number): { category: SecurityLogCategory; action: string } | null {
  // A guarded ID that the user can't access answers 404, the same as one that doesn't exist
  if (status === 403 || (status === 404 && /\/\d+(\/|$)/.test(path))) return { category: 'denied', action: method.toLowerCase() };
  if (status >= 400) return null;
  const match = RULES.find(r => r.methods.includes(method) && r.path.test(path));
  return match ? { category: match.category, action: match.action } : null;
}

/**
 * The AI chat looks things up over localhost with the user's token. The chat promises not to record who
 * asked what, and those lookups would show it, so they must not be logged here.
 */
function isFromAiChat(req: Request): boolean {
  const address = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  return (address === '127.0.0.1' || address === '::1') && !req.get('X-Forwarded-For') && process.env.NODE_ENV === 'production';
}

/** Saves an entry that has no rule, such as a password reset without a login. */
export async function logSecurityEvent(
  req: Request, user: { id: number; brand_id?: number | null }, category: SecurityLogCategory, action: string, status?: number
): Promise<void> {
  try {
    await SecurityLog.create({
      user_id: user.id,
      brand_id: user.brand_id ?? null,
      category,
      action,
      path: cleanPath(req).slice(0, 255),
      details: getDetails(req),
      status_code: status ?? null,
      ip: (req.ip || '').slice(0, 45) || null,
      user_agent: (req.get('User-Agent') || '').slice(0, 255) || null,
    });
  } catch (error: any) {
    console.error('Could not save to the security log:', error.message);
  }
}

/** Register before the routes. Runs after the response, so it can't slow down or break a request. */
export const securityLogMiddleware = (req: Request, res: Response, next: NextFunction) => {
  // 'close' also fires for downloads that were cut off
  res.on('close', () => {
    const user = (req as any).user; // only set once the login token was accepted
    if (!user?.id || !res.headersSent) return;
    const path = cleanPath(req);
    // The system API has its own audit log
    if (/^\/(system|ai-chat)(\/|$)/.test(path) || isFromAiChat(req)) return;
    const entry = classify(req.method, path, res.statusCode);
    if (!entry) return;
    (async () => {
      await logSecurityEvent(req, user, entry.category, entry.action, res.statusCode);
      await alertOnChange(req, user, entry.action, path);
      await alertOnVolume(user, entry.category);
    })().catch(error => console.error('Security alert failed:', error.message));
  });
  next();
};

const nameOf = (user: any): string =>
  [user.first_name, user.last_name].filter(Boolean).join(' ') || user.username || user.email_address || `User ${user.id}`;

const manilaTime = (): string => new Date().toLocaleString('en-US', { timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short' });

const emailBody = (title: string, message: string, advice: string): string => `
  <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
    <h3>${escapeHtml(title)}</h3>
    <p>${escapeHtml(message)}</p>
    <p><strong>Time:</strong> ${escapeHtml(manilaTime())} (Manila)</p>
    <p>${escapeHtml(advice)}</p>
  </div>`;

/** Tells the label's admins about changes that an intruder would make. */
async function alertOnChange(req: Request, user: any, action: string, path: string): Promise<void> {
  let brandId: number = user.brand_id;
  let title: string;
  let link: string;
  let newAdmin: any = null;

  if (action === 'payout_account_changed') {
    // These routes only change accounts of the brand the user is logged in to
    const artistId = Number(path.match(/^\/artists\/(\d+)\//)?.[1]);
    const artist = artistId ? await Artist.findByPk(artistId, { attributes: ['id', 'name'] }) : null;
    title = artist ? `Payout account changed for ${artist.name}` : 'Your label\'s payout account was changed';
    link = artist ? `/artist?select=${artist.id}&redirect=/financial` : '/labels/earnings';
  } else if (action === 'admin_toggled' || action === 'admin_invited') {
    brandId = Number(req.body.target_brand_id) || brandId;
    newAdmin = await User.findOne({
      where: { brand_id: brandId, is_admin: true, ...(action === 'admin_toggled' ? { id: req.body.user_id } : { email_address: req.body.email_address }) },
    });
    if (!newAdmin) return; // admin access was removed, not given
    title = action === 'admin_toggled' ? `${nameOf(newAdmin)} was made an admin` : `${newAdmin.email_address} was invited as an admin`;
    link = '/admin/users';
  } else {
    return;
  }

  const message = `Done by ${nameOf(user)} from IP ${req.ip}.`;
  const admins = (await User.findAll({ where: { brand_id: brandId, is_admin: true } })).filter(admin => admin.id !== newAdmin?.id);
  await createNotificationsForUsers(admins.map(admin => admin.id), brandId, 'security_alert', title, message, link);
  const emails = [...new Set(admins.map(admin => admin.email_address).filter(Boolean))];
  if (emails.length) {
    await sendEmail(emails, `Security alert: ${title}`,
      emailBody(title, message, 'If you did not expect this, undo the change in your dashboard and ask that person to change their password.'), brandId);
  }
}

/** Tells superadmins when one user opens or is refused far more than usual. At most once per period. */
async function alertOnVolume(user: any, category: SecurityLogCategory): Promise<void> {
  const limit = LIMITS[category];
  if (!limit) return;
  const key = `${user.id}:${category}`;
  const periodMs = limit.minutes * 60 * 1000;
  if (Date.now() - (lastAlert.get(key) || 0) < periodMs) return;

  const [count] = await sequelize.query<{ total: number; records: number }>(
    `SELECT COUNT(*)::int AS total, COUNT(DISTINCT path || ' ' || COALESCE(details, ''))::int AS records
     FROM security_log WHERE user_id = :userId AND category = :category AND logged_at > :since`,
    { replacements: { userId: user.id, category, since: new Date(Date.now() - periodMs) }, type: QueryTypes.SELECT }
  );
  if (count.records < limit.records && count.total < limit.total) return;
  // Checked again because other requests may have got here during the query
  if (Date.now() - (lastAlert.get(key) || 0) < periodMs) return;
  lastAlert.set(key, Date.now());

  const title = `${nameOf(user)} ${limit.text}`;
  const message = `User ID ${user.id}, brand ID ${user.brand_id}: ${count.total} requests for ${count.records} different records in ${limit.minutes} minutes.`;
  const superadmins = await User.findAll({ where: { id: { [Op.in]: getSuperadminUserIds() } }, attributes: ['id', 'brand_id'] });
  for (const admin of superadmins) {
    await createNotification(admin.id, admin.brand_id!, 'security_alert', title, message, '/admin/tools/security-log');
  }
  if (process.env.ADMIN_EMAIL) {
    await sendEmail([process.env.ADMIN_EMAIL], `Security alert: ${title}`,
      emailBody(title, message, 'Open Admin > Tools > Security Log in the dashboard to see what was accessed.'), 1);
  }
}

/**
 * The part of an IP address that stays the same for most of a user's connections. Mobile and home
 * addresses change often within it, and an alert each time would soon be ignored.
 */
export function networkOf(ip: string | null | undefined): string | null {
  const address = (ip || '').replace(/^::ffff:/i, '');
  if (/^\d+\.\d+\.\d+\.\d+$/.test(address)) return address.split('.').slice(0, 2).join('.');
  return address.includes(':') ? address.toLowerCase().split(':').slice(0, 2).join(':') : null;
}

async function checkLogin(attempt: LoginAttempt): Promise<void> {
  const network = networkOf(attempt.remote_ip);
  if (attempt.status !== 'Successful' || !attempt.user_id || !network) return;

  const earlier = await LoginAttempt.findAll({
    where: { user_id: attempt.user_id, status: 'Successful', id: { [Op.ne]: attempt.id } },
    attributes: ['remote_ip'],
    group: ['remote_ip'],
    raw: true,
  });
  if (!earlier.length || earlier.some(login => networkOf(login.remote_ip) === network)) return;

  const user = await User.findByPk(attempt.user_id);
  if (!user?.brand_id) return;
  await SecurityLog.create({ user_id: user.id, brand_id: attempt.brand_id, category: 'login', action: 'new_network', ip: attempt.remote_ip });

  const title = 'New sign-in to your account';
  const message = `Your account was signed in to from a network you haven't used before (IP ${attempt.remote_ip}).`;
  await createNotification(user.id, user.brand_id, 'security_alert', title, message);
  // Every password login already sends an email
  if (attempt.auth_method !== 'password' && user.email_address) {
    await sendEmail([user.email_address], title,
      emailBody(title, message, 'If this was you, you can ignore this. If not, change your password and tell your administrator.'), user.brand_id);
  }
}

/** Call at startup. A hook, so that every way of logging in is covered. */
export function startSecurityMonitoring(): void {
  LoginAttempt.addHook('afterCreate', 'checkLogin', (attempt: any) => {
    checkLogin(attempt).catch(error => console.error('Login check failed:', error.message));
  });

  const removeOld = () => {
    SecurityLog.destroy({ where: { logged_at: { [Op.lt]: new Date(Date.now() - RETENTION_DAYS * DAY_MS) } } })
      .catch(error => console.error('Security log cleanup failed:', error.message));
  };
  removeOld();
  setInterval(removeOld, DAY_MS);
}
