/**
 * lazadaClient.ts
 *
 * Lazada Open Platform HTTP client: request signing, token lifecycle, pagination.
 *
 * Everything that talks to Lazada goes through here. In particular token refresh must
 * not be duplicated: a refresh replaces the stored tokens, so independent copies would
 * race each other and disconnect the shop.
 */

import axios from 'axios';
import crypto from 'crypto';
import { Brand } from '../models/index';

export const LAZADA_AUTHORIZE_URL = 'https://auth.lazada.com/oauth/authorize';
const LAZADA_AUTH_BASE = 'https://auth.lazada.com/rest';

/** Each marketplace has its own API host; the token's country decides which one to use. */
const LAZADA_API_BASES: Record<string, string> = {
  ph: 'https://api.lazada.com.ph/rest',
  sg: 'https://api.lazada.sg/rest',
  my: 'https://api.lazada.com.my/rest',
  th: 'https://api.lazada.co.th/rest',
  vn: 'https://api.lazada.vn/rest',
  id: 'https://api.lazada.co.id/rest',
};

const LAZADA_PAGE_SIZE = 50;
export const LAZADA_MAX_ITEMS = 5000;
const REFRESH_BUFFER_MS = 5 * 60 * 1000;
const RATE_LIMIT_RETRIES = 3;

export class LazadaApiError extends Error {
  constructor(public code: string, message: string) {
    super(message);
    this.name = 'LazadaApiError';
  }
}

type Params = Record<string, string>;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** HMAC-SHA256 over the API path followed by every key+value pair in key order. */
export function signLazadaRequest(apiPath: string, params: Params, appSecret: string): string {
  const base = Object.keys(params).sort().reduce((acc, key) => acc + key + params[key], apiPath);
  return crypto.createHmac('sha256', appSecret).update(base, 'utf8').digest('hex').toUpperCase();
}

/** Verify a push message: Authorization = hex(HMAC-SHA256(appSecret, appKey + rawBody)). */
export function verifyLazadaPushSignature(
  appKey: string,
  appSecret: string,
  rawBody: string,
  authorization: string | undefined,
): boolean {
  const received = authorization?.trim() ?? '';
  if (!/^[a-f0-9]{64}$/i.test(received)) return false;
  const expected = crypto.createHmac('sha256', appSecret).update(appKey + rawBody, 'utf8').digest();
  return crypto.timingSafeEqual(expected, Buffer.from(received, 'hex'));
}

function toApiError(body: any): LazadaApiError {
  const details = Array.isArray(body?.detail)
    ? body.detail.map((d: any) => [d?.field, d?.message].filter(Boolean).join(': ')).filter(Boolean)
    : [];
  const message = [body?.message || body?.msg || 'Lazada request failed', ...details].join(' — ');
  return new LazadaApiError(String(body?.code ?? 'Unknown'), message);
}

async function send(
  base: string,
  method: 'GET' | 'POST',
  apiPath: string,
  credentials: { appKey: string; appSecret: string; accessToken?: string },
  apiParams: Params,
): Promise<any> {
  for (let attempt = 0; ; attempt++) {
    const systemParams: Params = {
      app_key: credentials.appKey,
      sign_method: 'sha256',
      timestamp: String(Date.now()),
      ...(credentials.accessToken ? { access_token: credentials.accessToken } : {}),
    };
    const sign = signLazadaRequest(apiPath, { ...systemParams, ...apiParams }, credentials.appSecret);

    let body: any;
    try {
      const response = await axios.request({
        url: `${base}${apiPath}`,
        method,
        params: { ...systemParams, sign, ...(method === 'GET' ? apiParams : {}) },
        data: method === 'POST' ? new URLSearchParams(apiParams).toString() : undefined,
        headers: method === 'POST'
          ? { 'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8' }
          : undefined,
        timeout: 20000,
        validateStatus: () => true,
      });
      body = response.data;
      if (!body || typeof body !== 'object') {
        throw new LazadaApiError('BadResponse', `Lazada returned an unexpected response (HTTP ${response.status})`);
      }
    } catch (err: any) {
      if (err instanceof LazadaApiError) throw err;
      // Axios errors carry the signed URL (access token included) — never let them reach logs.
      throw new LazadaApiError('NetworkError', `Could not reach Lazada (${err?.code ?? 'network error'})`);
    }

    if (String(body.code) === '0') return body;

    // Rate-limited calls are rejected before being processed, so retrying a POST is safe.
    if (body.code === 'ApiCallLimit' && attempt < RATE_LIMIT_RETRIES) {
      await sleep(1000 * (attempt + 1));
      continue;
    }
    throw toApiError(body);
  }
}

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

function tokenFields(body: any): Record<string, any> {
  const expiry = (seconds: any) => (Number(seconds) > 0 ? new Date(Date.now() + Number(seconds) * 1000) : null);
  return {
    lazada_access_token: body.access_token,
    lazada_refresh_token: body.refresh_token || null,
    lazada_access_token_expires_at: expiry(body.expires_in),
    lazada_refresh_token_expires_at: expiry(body.refresh_expires_in),
  };
}

/** Exchange an OAuth code. Returns the brand columns to persist. */
export async function exchangeLazadaCode(appKey: string, appSecret: string, code: string): Promise<Record<string, any>> {
  const body = await send(LAZADA_AUTH_BASE, 'POST', '/auth/token/create', { appKey, appSecret }, { code });
  const accounts: any[] = body.country_user_info ?? body.country_user_info_list ?? [];
  const account = accounts.find((a) => a?.country === body.country) ?? accounts[0];
  const country = String(account?.country ?? body.country ?? '').toLowerCase();

  if (!body.access_token || !account?.seller_id || !LAZADA_API_BASES[country]) {
    throw new LazadaApiError('UnsupportedAccount', 'Lazada did not return a supported seller account');
  }
  return { ...tokenFields(body), lazada_seller_id: String(account.seller_id), lazada_country: country };
}

const refreshesInFlight = new Map<number, Promise<void>>();

/** Refresh a brand's token; concurrent callers share one request. */
function refreshToken(brandId: number): Promise<void> {
  const pending = refreshesInFlight.get(brandId);
  if (pending) return pending;

  const refresh = (async () => {
    const brand = await Brand.findByPk(brandId);
    if (!brand?.lazada_refresh_token || !brand.lazada_app_key || !brand.lazada_app_secret) {
      throw new LazadaApiError('NotConnected', 'Lazada authorization has expired. Please reconnect the shop.');
    }
    const body = await send(
      LAZADA_AUTH_BASE, 'POST', '/auth/token/refresh',
      { appKey: brand.lazada_app_key, appSecret: brand.lazada_app_secret },
      { refresh_token: brand.lazada_refresh_token },
    );
    const fields = tokenFields(body);
    await brand.update({ ...fields, lazada_refresh_token: fields.lazada_refresh_token ?? brand.lazada_refresh_token });
  })().finally(() => refreshesInFlight.delete(brandId));

  refreshesInFlight.set(brandId, refresh);
  return refresh;
}

export function isLazadaConnected(brand: any): boolean {
  return !!(brand?.lazada_enabled && brand.lazada_app_key && brand.lazada_app_secret && brand.lazada_access_token);
}

/**
 * Call a seller API for a brand. Credentials are read fresh each time so a token
 * refreshed elsewhere is always picked up. Throws LazadaApiError on any failure —
 * Lazada reports errors in the body with HTTP 200, so callers must not check status.
 */
export async function lazadaRequest(
  brandId: number,
  method: 'GET' | 'POST',
  apiPath: string,
  params: Params = {},
): Promise<any> {
  const call = async () => {
    let brand = await Brand.findByPk(brandId);
    const expiresAt = brand?.lazada_access_token_expires_at;
    if (isLazadaConnected(brand) && expiresAt && new Date(expiresAt).getTime() - REFRESH_BUFFER_MS < Date.now()) {
      await refreshToken(brandId);
      brand = await Brand.findByPk(brandId);
    }
    if (!brand || !isLazadaConnected(brand)) {
      throw new LazadaApiError('NotConnected', 'Lazada is not connected for this brand.');
    }
    const base = LAZADA_API_BASES[brand.lazada_country ?? ''];
    if (!base) throw new LazadaApiError('UnsupportedAccount', 'Lazada seller country is not supported.');
    return send(base, method, apiPath, {
      appKey: brand.lazada_app_key!,
      appSecret: brand.lazada_app_secret!,
      accessToken: brand.lazada_access_token!,
    }, params);
  };

  try {
    return await call();
  } catch (err) {
    // Token revoked or expired early: refresh once and retry.
    if (err instanceof LazadaApiError && err.code === 'IllegalAccessToken') {
      await refreshToken(brandId);
      return call();
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Products
// ---------------------------------------------------------------------------

/**
 * Fetch every non-deleted listing. Errors propagate: returning a partial list would make
 * already-listed products look unlisted and lead to duplicates being created.
 */
export async function fetchAllLazadaItems(brandId: number): Promise<{ items: any[]; truncated: boolean }> {
  const items: any[] = [];
  for (let offset = 0; offset < LAZADA_MAX_ITEMS; offset += LAZADA_PAGE_SIZE) {
    const body = await lazadaRequest(brandId, 'GET', '/products/get', {
      filter: 'all',
      offset: String(offset),
      limit: String(LAZADA_PAGE_SIZE),
    });
    const page: any[] = body.data?.products ?? [];
    items.push(...page.filter((p) => String(p.status ?? '').toLowerCase() !== 'deleted'));
    const total = Number(body.data?.total_products);
    if (page.length === 0 || (Number.isFinite(total) ? offset + page.length >= total : page.length < LAZADA_PAGE_SIZE)) {
      return { items, truncated: false };
    }
  }
  return { items, truncated: true };
}

export async function fetchLazadaItem(brandId: number, itemId: string): Promise<any> {
  const body = await lazadaRequest(brandId, 'GET', '/product/item/get', { item_id: itemId });
  if (!body.data?.item_id) throw new LazadaApiError('ItemNotFound', `Lazada item ${itemId} was not found.`);
  return body.data;
}
