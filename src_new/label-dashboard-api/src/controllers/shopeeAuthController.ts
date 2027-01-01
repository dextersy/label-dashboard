/**
 * shopeeAuthController.ts
 *
 * Handles Shopee OAuth2 flow: initiate, callback, and disconnect.
 */

import { Request, Response } from 'express';
import https from 'https';
import { URL } from 'url';
import crypto from 'crypto';
import Brand from '../models/Brand';

interface AuthRequest extends Request {
  user: { id: number; brand_id: number; is_admin: boolean };
}

const SHOPEE_OAUTH_BASE = 'https://partner.shopeemobile.com';

function buildShopeeAuthSign(
  partnerId: number,
  apiPath: string,
  timestamp: number,
  partnerKey: string,
): string {
  const baseString = `${partnerId}${apiPath}${timestamp}`;
  return crypto.createHmac('sha256', partnerKey).update(baseString).digest('hex');
}

function shopeePost(apiPath: string, body: object, queryParams: Record<string, string>): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const qs = new URLSearchParams(queryParams);
    const bodyStr = JSON.stringify(body);
    const req = https.request({
      hostname: 'partner.shopeemobile.com',
      port: 443,
      path: `${apiPath}?${qs.toString()}`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(bodyStr),
      },
      timeout: 15000,
    }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        let parsed: any = {};
        try { parsed = JSON.parse(data); } catch { parsed = {}; }
        resolve({ status: res.statusCode ?? 0, body: parsed });
      });
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('Shopee auth request timed out')); });
    req.on('error', reject);
    req.write(bodyStr);
    req.end();
  });
}

/**
 * GET /api/shopee-auth/initiate
 * Returns the Shopee OAuth URL for the brand to redirect the user to.
 */
export const initiateShopeeAuth = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const brand = await Brand.findByPk(brandId);
    if (!brand) return res.status(404).json({ error: 'Brand not found' });

    const partnerId = (brand as any).shopee_partner_id as number | null;
    const partnerKey = (brand as any).shopee_partner_key as string | null;

    if (!partnerId || !partnerKey) {
      return res.status(400).json({ error: 'Shopee Partner ID and Partner Key must be configured before connecting.' });
    }

    const apiPath = '/api/v2/shop/auth_partner';
    const timestamp = Math.floor(Date.now() / 1000);
    const sign = buildShopeeAuthSign(partnerId, apiPath, timestamp, partnerKey);

    const callbackUrl = `${process.env.API_BASE_URL || 'https://localhost:3001'}/api/shopee-auth/callback`;

    const authUrl = `${SHOPEE_OAUTH_BASE}${apiPath}?partner_id=${partnerId}&redirect=${encodeURIComponent(callbackUrl)}&sign=${sign}&timestamp=${timestamp}`;

    return res.json({ auth_url: authUrl });
  } catch (err: any) {
    console.error('[shopeeAuth] initiateShopeeAuth error:', err);
    return res.status(500).json({ error: err?.message || 'Internal server error' });
  }
};

/**
 * GET /api/shopee-auth/callback
 * Shopee redirects here after OAuth. Exchanges code for tokens.
 * We need to identify which brand this callback belongs to.
 * We use a state param approach: the brand_id is embedded in the callback URL as a query param
 * OR we find the brand by matching the partner_id from the callback.
 */
export const handleShopeeCallback = async (req: Request, res: Response) => {
  try {
    const { code, shop_id, main_account_id } = req.query;

    if (!code || !shop_id) {
      return res.status(400).send('Missing code or shop_id from Shopee callback.');
    }

    const shopIdNum = parseInt(shop_id as string, 10);

    // Find brand by shop_id (if already stored) or find the brand that has shopee credentials
    // and doesn't yet have a shop_id (first time connecting)
    let brand = await Brand.findOne({ where: { shopee_shop_id: shopIdNum } } as any);
    if (!brand) {
      // Find brands that have partner credentials but no shop_id yet
      // (most recent one with partner credentials configured)
      brand = await Brand.findOne({
        where: {
          shopee_partner_id: { $ne: null } as any,
          shopee_shop_id: null,
        } as any,
        order: [['id', 'DESC']],
      });
    }

    if (!brand) {
      return res.status(400).send('No brand found awaiting Shopee connection. Please configure Partner ID and Key first.');
    }

    const partnerId = (brand as any).shopee_partner_id as number;
    const partnerKey = (brand as any).shopee_partner_key as string;

    if (!partnerId || !partnerKey) {
      return res.status(400).send('Brand is missing Shopee credentials.');
    }

    // Exchange code for tokens
    const apiPath = '/api/v2/auth/token/get';
    const timestamp = Math.floor(Date.now() / 1000);
    const sign = buildShopeeAuthSign(partnerId, apiPath, timestamp, partnerKey);

    const result = await shopeePost(
      apiPath,
      { code: String(code), shop_id: shopIdNum, partner_id: partnerId },
      {
        partner_id: String(partnerId),
        timestamp: String(timestamp),
        sign,
      },
    );

    if (result.status !== 200 || !result.body.access_token) {
      console.error('[shopeeAuth] token exchange failed:', result.body);
      return res.status(400).send(`Shopee token exchange failed: ${result.body.message || result.body.error || 'Unknown error'}`);
    }

    const accessTokenExpiresAt = result.body.expire_in
      ? Math.floor(Date.now() / 1000) + result.body.expire_in
      : null;
    const refreshTokenExpiresAt = result.body.refresh_token_expire_in
      ? Math.floor(Date.now() / 1000) + result.body.refresh_token_expire_in
      : null;

    await (brand as any).update({
      shopee_shop_id: shopIdNum,
      shopee_access_token: result.body.access_token,
      shopee_refresh_token: result.body.refresh_token || null,
      shopee_access_token_expires_at: accessTokenExpiresAt,
      shopee_refresh_token_expires_at: refreshTokenExpiresAt,
      shopee_enabled: true,
    });

    // Redirect to the merch integrations page on the frontend
    const frontendBase = process.env.FRONTEND_URL || 'http://localhost:4200';
    return res.redirect(`${frontendBase}/merch/integrations?shopee_connected=1`);
  } catch (err: any) {
    console.error('[shopeeAuth] handleShopeeCallback error:', err);
    return res.status(500).send('Internal server error during Shopee OAuth callback.');
  }
};

/**
 * POST /api/shopee-auth/disconnect
 * Clears Shopee tokens and disables Shopee for the brand.
 */
export const disconnectShopee = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const brand = await Brand.findByPk(brandId);
    if (!brand) return res.status(404).json({ error: 'Brand not found' });

    await (brand as any).update({
      shopee_enabled: false,
      shopee_shop_id: null,
      shopee_access_token: null,
      shopee_refresh_token: null,
      shopee_access_token_expires_at: null,
      shopee_refresh_token_expires_at: null,
    });

    return res.json({ message: 'Shopee disconnected successfully.' });
  } catch (err: any) {
    console.error('[shopeeAuth] disconnectShopee error:', err);
    return res.status(500).json({ error: err?.message || 'Internal server error' });
  }
};
