import crypto from 'crypto';

// ─── One-time OAuth exchange code store ──────────────────────────────────────
// Tokens are never placed in redirect URLs (logs, browser history, Referer leakage).
// Instead the callback issues a short-lived opaque code; the frontend POSTs it to
// an exchange endpoint (/auth/ticketing/google/exchange or /auth/dashboard/google/exchange)
// to receive the actual JWT over a normal JSON response body. Codes are single-use.

export interface ExchangeEntry {
  userId: number;
  brandId: number;
  profileIncomplete: boolean;
  needsTerms: boolean;
  needsBrandName: boolean;
  /** Recorded in login_attempt. Defaults to google. */
  authMethod?: 'google' | 'email_link';
  expiresAt: number;
}

const oauthExchangeCodes = new Map<string, ExchangeEntry>();

setInterval(() => {
  const now = Date.now();
  for (const [code, entry] of oauthExchangeCodes) {
    if (entry.expiresAt < now) oauthExchangeCodes.delete(code);
  }
}, 60_000).unref();

export function createExchangeCode(entry: Omit<ExchangeEntry, 'expiresAt'>, ttlMs = 5 * 60 * 1000): string {
  const code = crypto.randomBytes(32).toString('hex');
  oauthExchangeCodes.set(code, { ...entry, expiresAt: Date.now() + ttlMs });
  return code;
}

/** Returns the entry and invalidates the code, or null if it is unknown or expired. */
export function consumeExchangeCode(code: string): ExchangeEntry | null {
  const entry = oauthExchangeCodes.get(code);
  oauthExchangeCodes.delete(code);
  return entry && entry.expiresAt >= Date.now() ? entry : null;
}
