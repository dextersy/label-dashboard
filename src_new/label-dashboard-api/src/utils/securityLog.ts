import { NextFunction, Request, Response } from 'express';
import { Op, QueryTypes } from 'sequelize';
import { sequelize } from '../config/database';
import { LoginAttempt, SecurityLog, User } from '../models';
import type { SecurityLogCategory } from '../models/SecurityLog';
import { maskAccountNumber, sendSecurityAlertEmail } from './emailService';
import { createNotification, createNotificationsForUsers, getArtistTeamAndAdminUserIds, getBrandAdminUserIds } from './notificationService';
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
  rule('export', 'security_log', 'GET', /^\/security-log\/export$/),

  rule('view', 'payout_accounts', 'GET', /^\/(artists|brands)\/[^/]+\/payment-methods$/),
  rule('view', 'payouts', 'GET', /^\/(financial\/payments(\/[^/]+)?|financial\/artists\/[^/]+\/payments|brands\/[^/]+\/payments(\/[^/]+)?)$/),
  rule('view', 'earnings', 'GET', /^\/(financial\/(royalties|earnings(\/[^/]+)?|artists\/[^/]+\/earnings)|releases\/[^/]+\/earnings)$/),
  rule('view', 'ticket_buyers', 'GET', /^\/events\/tickets$/),
  rule('view', 'audience_users', 'GET', /^\/users\/audience$/),
  rule('view', 'donors', 'GET', /^\/fundraisers\/donations$/),
  rule('view', 'sent_email', 'GET', /^\/email\/[^/]+$/),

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
  rule('change', 'label_features', 'PUT', /^\/brands\/[^/]+\/feature-toggles$/),
  rule('change', 'sublabel_added', 'POST', /^\/brands\/[^/]+\/sublabels$/),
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
  if (status === 403 || (status === 404 && /\/\d+(\/|$)/.test(path))) {
    return { category: 'denied', action: method === 'GET' ? 'open_record' : 'change_record' };
  }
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
      await alertOnNewAdmin(req, user, entry.action);
      await alertOnVolume(user, entry.category);
    })().catch(error => console.error('Security alert failed:', error.message));
  });
  next();
};

const nameOf = (user: any): string =>
  [user.first_name, user.last_name].filter(Boolean).join(' ') || user.username || user.email_address || `User ${user.id}`;

/** In-app and by email. Each person gets their own email, so they can't see each other's addresses. */
async function notifyUsers(
  userIds: number[], brandId: number, type: string, link: string | undefined,
  alert: { title: string; message: string; details?: Record<string, string>; advice: string }
): Promise<void> {
  const users = await User.findAll({ where: { id: { [Op.in]: userIds } }, attributes: ['id', 'email_address'] });
  await createNotificationsForUsers(users.map(user => user.id), brandId, type, alert.title, alert.message, link);
  await sendSecurityAlertEmail(users.map(user => user.email_address), brandId, { ...alert, link });
}

/**
 * The only notice about payout account changes, for artists (their team and the label's admins) and for
 * labels (their admins). Doesn't need to be awaited.
 */
export async function notifyPayoutAccountChange(
  user: any,
  change: 'added' | 'updated' | 'default',
  account: { type: string; account_name: string; account_number_or_email: string },
  artist?: { id: number; name: string }
): Promise<void> {
  try {
    const owner = artist?.name || 'your label';
    await notifyUsers(
      artist ? await getArtistTeamAndAdminUserIds(artist.id, user.brand_id) : await getBrandAdminUserIds(user.brand_id),
      user.brand_id, 'payment_method_updated', artist ? `/artist?select=${artist.id}&redirect=/financial` : '/labels/earnings',
      {
        title: change === 'default' ? `Default payout account changed for ${owner}` : `Payout account ${change} for ${owner}`,
        message: `Changed by ${nameOf(user)}.`,
        details: { Account: `${account.type} - ${account.account_name}`, Number: maskAccountNumber(account.account_number_or_email) },
        advice: 'If you did not expect this, check the payout accounts in the dashboard and tell your administrator right away.',
      }
    );
  } catch (error: any) {
    console.error('Payout account notice failed:', error.message);
  }
}

/** Tells a label's other admins when someone is given admin access. */
async function alertOnNewAdmin(req: Request, user: any, action: string): Promise<void> {
  if (action !== 'admin_toggled' && action !== 'admin_invited') return;
  const brandId = Number(req.body.target_brand_id) || user.brand_id;
  const newAdmin = await User.findOne({
    where: { brand_id: brandId, is_admin: true, ...(action === 'admin_toggled' ? { id: req.body.user_id } : { email_address: req.body.email_address }) },
  });
  if (!newAdmin) return; // admin access was removed, not given

  const adminIds = (await getBrandAdminUserIds(brandId)).filter(id => id !== newAdmin.id);
  await notifyUsers(adminIds, brandId, 'security_alert', '/admin/users', {
    title: action === 'admin_toggled' ? `${nameOf(newAdmin)} was made an admin` : `${newAdmin.email_address} was invited as an admin`,
    message: `Done by ${nameOf(user)} from IP ${req.ip}.`,
    advice: 'If you did not expect this, remove their admin access and ask the person who gave it to change their password.',
  });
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
    await sendSecurityAlertEmail([process.env.ADMIN_EMAIL], 1, {
      title: `Security alert: ${title}`, message, advice: 'Open the Security Log to see what was accessed.', link: '/admin/tools/security-log',
    });
  }
}

/**
 * The part of an IP address that stays the same for most of a user's connections. Mobile and home
 * addresses change often within it, and an alert each time would soon be ignored. Null if the address
 * isn't a public one, which means that the real address didn't reach the API.
 */
export function networkOf(ip: string | null | undefined): string | null {
  const address = (ip || '').replace(/^::ffff:/i, '').toLowerCase();
  if (/^\d+\.\d+\.\d+\.\d+$/.test(address)) {
    if (/^(0|10|127|169\.254|192\.168|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./.test(address)) return null;
    return address.split('.').slice(0, 2).join('.');
  }
  return /^[23][0-9a-f]{3}:/.test(address) ? address.split(':').slice(0, 2).join(':') : null;
}

/** The only sign-in email: sent when the network is new, or can't be told. */
async function checkLogin(attempt: LoginAttempt): Promise<void> {
  if (attempt.status !== 'Successful' || !attempt.user_id) return;
  const network = networkOf(attempt.remote_ip);

  const earlier = await LoginAttempt.findAll({
    // Only earlier ones: two quick sign-ins from a new network must not hide each other
    where: { user_id: attempt.user_id, status: 'Successful', id: { [Op.lt]: attempt.id } },
    attributes: ['remote_ip'],
    group: ['remote_ip'],
    raw: true,
  });
  if (!earlier.length || (network && earlier.some(login => networkOf(login.remote_ip) === network))) return;

  const user = await User.findByPk(attempt.user_id);
  if (!user?.brand_id) return;
  if (network) {
    await SecurityLog.create({ user_id: user.id, brand_id: attempt.brand_id, category: 'login', action: 'new_network', ip: attempt.remote_ip });
  }

  await notifyUsers([user.id], user.brand_id, 'security_alert', undefined, {
    title: 'New sign-in to your account',
    message: network ? 'Your account was signed in to from a network you haven\'t used before.' : 'Your account was just signed in to.',
    details: { 'IP address': attempt.remote_ip || 'unknown' },
    advice: 'If this was you, you can ignore this. If not, change your password and tell your administrator.',
  });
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
