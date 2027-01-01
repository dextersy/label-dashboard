/**
 * lazadaAuthController.ts
 *
 * Lazada OAuth flow. The callback is a public browser redirect, so the brand it belongs
 * to is carried in a signed, short-lived `state` rather than guessed from the request.
 */

import { Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { Brand, Product, ProductVariant } from '../models/index';
import { exchangeLazadaCode, LAZADA_AUTHORIZE_URL } from '../utils/lazadaClient';
import { getBrandFrontendUrl } from '../utils/brandUtils';

interface AuthRequest extends Request {
  user: { id: number; brand_id: number; is_admin: boolean };
}

// authenticateToken rejects any JWT whose type isn't 'user', so a state can't be used to log in.
const STATE_TYPE = 'lazada_oauth';

/** Must match the callback URL registered in the Lazada app console exactly. */
export function getLazadaOAuthCallbackUrl(): string {
  return `${process.env.SERVER_URL || `http://localhost:${process.env.PORT || 3000}`}/api/lazada-auth/callback`;
}

/** GET /api/lazada-auth/initiate */
export const initiateLazadaAuth = async (req: AuthRequest, res: Response) => {
  try {
    const brand = await Brand.findByPk(req.user.brand_id);
    if (!brand) return res.status(404).json({ error: 'Brand not found' });
    if (!brand.lazada_app_key || !brand.lazada_app_secret) {
      return res.status(400).json({ error: 'Save your Lazada App Key and App Secret before connecting.' });
    }

    const state = jwt.sign({ type: STATE_TYPE, brandId: brand.id }, process.env.JWT_SECRET!, { expiresIn: '15m' });
    const query = new URLSearchParams({
      response_type: 'code',
      force_auth: 'true',
      redirect_uri: getLazadaOAuthCallbackUrl(),
      client_id: brand.lazada_app_key,
      state,
    });
    return res.json({ auth_url: `${LAZADA_AUTHORIZE_URL}?${query.toString()}` });
  } catch (err) {
    console.error('[lazadaAuth] initiate error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

/** GET /api/lazada-auth/callback (public) */
export const handleLazadaCallback = async (req: Request, res: Response) => {
  let brandId: number;
  try {
    const state = jwt.verify(String(req.query.state ?? ''), process.env.JWT_SECRET!) as any;
    if (state.type !== STATE_TYPE) throw new Error('wrong state type');
    brandId = state.brandId;
  } catch {
    return res.status(400).send('This Lazada authorization link is invalid or has expired. Please start again from the dashboard.');
  }

  try {
    const redirect = async (result: 'connected' | 'failed') =>
      res.redirect(`${await getBrandFrontendUrl(brandId)}/admin/integrations?lazada=${result}`);

    const brand = await Brand.findByPk(brandId);
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    if (!brand?.lazada_app_key || !brand.lazada_app_secret || !code) return await redirect('failed');

    let fields: Record<string, any>;
    try {
      fields = await exchangeLazadaCode(brand.lazada_app_key, brand.lazada_app_secret, code);
    } catch (err: any) {
      console.error(`[lazadaAuth] token exchange failed for brand ${brandId}:`, err?.message);
      return await redirect('failed');
    }

    // Item IDs belong to a shop: if a different one was connected, old links would point at
    // listings this seller doesn't own.
    const sellerChanged = !!brand.lazada_seller_id
      && (brand.lazada_seller_id !== fields.lazada_seller_id || brand.lazada_country !== fields.lazada_country);
    if (sellerChanged) await clearLazadaLinks(brandId);

    await brand.update({ ...fields, lazada_enabled: true });
    return await redirect('connected');
  } catch (err: any) {
    console.error('[lazadaAuth] callback error:', err?.message);
    return res.status(500).send('Something went wrong while connecting Lazada. Please try again from the dashboard.');
  }
};

async function clearLazadaLinks(brandId: number): Promise<void> {
  const products = await Product.findAll({ where: { brand_id: brandId }, attributes: ['id'] });
  const ids = products.map((p) => p.id);
  await ProductVariant.update({ lazada_sku_id: null }, { where: { product_id: ids } });
  await Product.update(
    { lazada_id: null, lazada_sku_id: null, lazada_category_id: null, sync_to_lazada: false },
    { where: { id: ids } },
  );
}

/**
 * POST /api/lazada-auth/disconnect
 * Keeps lazada_seller_id so reconnecting the same shop preserves product links.
 */
export const disconnectLazada = async (req: AuthRequest, res: Response) => {
  try {
    const brand = await Brand.findByPk(req.user.brand_id);
    if (!brand) return res.status(404).json({ error: 'Brand not found' });
    await brand.update({
      lazada_access_token: null,
      lazada_refresh_token: null,
      lazada_access_token_expires_at: null,
      lazada_refresh_token_expires_at: null,
      lazada_webhook_last_received_at: null,
    });
    return res.json({ message: 'Lazada disconnected.' });
  } catch (err) {
    console.error('[lazadaAuth] disconnect error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
};
