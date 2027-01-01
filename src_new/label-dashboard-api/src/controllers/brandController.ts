import { Request, Response } from 'express';
import Brand from '../models/Brand';
import Domain from '../models/Domain';
import User from '../models/User';
import { Earning, Royalty, Ticket, Event, Release, LabelPayment, Artist, Payment, Fundraiser, Donation, EventAddOnPayment, Plan, BrandPlan } from '../models';
import { LIMIT_OVERRIDE_FIELDS, LimitOverrides } from '../models/BrandPlan';
import { Op, literal, fn, col } from 'sequelize';
import multer from 'multer';
import path from 'path';
import { uploadToS3, deleteFromS3 } from '../utils/s3Service';
import pngToIco from 'png-to-ico';
import dns from 'dns';
import { promisify } from 'util';
import { createSubdomainARecord, deleteSubdomainARecord } from '../utils/dnsService';
import { addDomainToSSL, removeDomainFromSSL, triggerLegoRun, shouldAutoAddToSSL, logSSLOperation, isMeltRecordsSubdomain } from '../utils/sslManagementService';
import { clearOriginsCache } from '../middleware/csrf';
import { registerWebhookForBrand } from './woocommerceWebhookController';
import { registerWebhookForBrand as registerLoyverseWebhookForBrand } from './loyverseWebhookController';
import { cancelPayPalSubscription } from '../services/subscriptionService';
import { sendSubscriptionPlanAssignedEmail } from '../utils/emailService';

export const getBrandByDomain = async (req: Request, res: Response) => {
  try {
    const domain = req.get('host') || req.headers.origin || req.query.domain as string;
    
    if (!domain) {
      return res.status(400).json({ error: 'Domain not provided' });
    }

    // Extract domain from full URL if needed
    let cleanDomain = domain;
    if (domain.includes('://')) {
      cleanDomain = new URL(domain).hostname;
    }
    
    // Remove port if present
    cleanDomain = cleanDomain.split(':')[0];

    // Find domain record first, then get the associated brand
    const domainRecord = await Domain.findOne({
      where: { domain_name: cleanDomain },
      include: [{
        model: Brand,
        as: 'brand',
        attributes: [
          'id', 'brand_name', 'logo_url', 'brand_color', 'brand_website',
          'favicon_url', 'paymongo_wallet_id', 'payment_processing_fee_for_payouts',
          'release_submission_url', 'catalog_prefix',
          'feature_music_workspace', 'feature_campaigns_workspace', 'feature_merch_workspace', 'feature_sublabels',
          'feature_artist_profiles', 'feature_music_releases', 'artist_custom_fields'
        ]
      }]
    });

    const brand = domainRecord?.brand;

    if (!brand || brand.is_active === false) {
      return res.status(404).json({ error: 'Brand not found for this domain' });
    }

    
    const ticketingParentBrandId = process.env.TICKETING_PARENT_BRAND_ID ? parseInt(process.env.TICKETING_PARENT_BRAND_ID) : null;

    res.json({
      domain: cleanDomain,
      brand: {
        id: brand.id,
        name: brand.brand_name,
        logo_url: brand.logo_url,
        brand_color: brand.brand_color || '#667eea',
        brand_website: brand.brand_website,
        favicon_url: brand.favicon_url,
        release_submission_url: brand.release_submission_url,
        catalog_prefix: brand.catalog_prefix || 'REL',
        feature_music_workspace: brand.feature_music_workspace == null ? true : Boolean(brand.feature_music_workspace),
        feature_campaigns_workspace: brand.feature_campaigns_workspace == null ? true : Boolean(brand.feature_campaigns_workspace),
        feature_merch_workspace: Boolean(brand.feature_merch_workspace),
        feature_sublabels: brand.feature_sublabels == null ? true : Boolean(brand.feature_sublabels),
        feature_artist_profiles: brand.feature_artist_profiles == null ? true : Boolean(brand.feature_artist_profiles),
        feature_music_releases: brand.feature_music_releases == null ? true : Boolean(brand.feature_music_releases),
        is_ticketing_parent: ticketingParentBrandId !== null && brand.id === ticketingParentBrandId,
        artist_custom_fields: brand.artist_custom_fields || []
      }
    });

  } catch (error) {
    console.error('Error fetching brand by domain:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const getBrandSettings = async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const requestingUser = (req as any).user;

    if (parseInt(brandId as string, 10) !== requestingUser.brand_id) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const brand = await Brand.findByPk(brandId as string);

    if (!brand) {
      return res.status(404).json({ error: 'Brand not found' });
    }

    res.json({
      id: brand.id,
      name: brand.brand_name,
      logo_url: brand.logo_url,
      brand_color: brand.brand_color,
      brand_website: brand.brand_website,
      favicon_url: brand.favicon_url,
      release_submission_url: brand.release_submission_url,
      catalog_prefix: brand.catalog_prefix || 'REL',
      paymongo_wallet_id: brand.paymongo_wallet_id,
      payment_processing_fee_for_payouts: brand.payment_processing_fee_for_payouts || 0,
      parent_brand: brand.parent_brand ?? null,
      artist_custom_fields: brand.artist_custom_fields || [],
      about_us: brand.about_us || null,
      loyverse_enabled: brand.loyverse_enabled || false,
      loyverse_api_key: brand.loyverse_api_key,
      woocommerce_enabled: brand.woocommerce_enabled || false,
      woocommerce_url: brand.woocommerce_url,
      woocommerce_consumer_key: brand.woocommerce_consumer_key,
      woocommerce_consumer_secret: brand.woocommerce_consumer_secret,
      billing_company_name: brand.billing_company_name ?? null,
      billing_address: brand.billing_address ?? null,
      billing_tin: brand.billing_tin ?? null,
      wordpress_enabled: brand.wordpress_enabled || false,
      wordpress_url: brand.wordpress_url,
      wordpress_username: brand.wordpress_username,
      wordpress_app_password: brand.wordpress_app_password,
      lazada_enabled: brand.lazada_enabled || false,
      lazada_app_key: brand.lazada_app_key ?? null,
      lazada_app_secret: brand.lazada_app_secret ?? null,
      lazada_connected: !!brand.lazada_access_token,
      lazada_seller_id: brand.lazada_seller_id ?? null,
      lazada_country: brand.lazada_country ?? null,
    });

  } catch (error) {
    console.error('Error fetching brand settings:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const updateBrandSettings = async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const {
      name,
      brand_website,
      brand_color,
      catalog_prefix,
      release_submission_url,
      paymongo_wallet_id,
      payment_processing_fee_for_payouts,
      artist_custom_fields,
      about_us,
      loyverse_enabled,
      loyverse_api_key,
      woocommerce_enabled,
      woocommerce_url,
      woocommerce_consumer_key,
      woocommerce_consumer_secret,
      billing_company_name,
      billing_address,
      billing_tin,
      wordpress_enabled,
      wordpress_url,
      wordpress_username,
      wordpress_app_password,
      lazada_enabled,
      lazada_app_key,
      lazada_app_secret,
    } = req.body;

    const brand = await Brand.findByPk(brandId as string);

    if (!brand) {
      return res.status(404).json({ error: 'Brand not found' });
    }

    // Check brand name uniqueness
    if (name && name !== brand.brand_name) {
      const existingName = await Brand.findOne({ where: { brand_name: name } });
      if (existingName) {
        return res.status(409).json({ error: `The name "${name}" is already used by another label` });
      }
    }

    // Check catalog prefix uniqueness
    if (catalog_prefix && catalog_prefix !== brand.catalog_prefix) {
      const existingPrefix = await Brand.findOne({ where: { catalog_prefix } });
      if (existingPrefix) {
        return res.status(409).json({ error: `The catalog prefix "${catalog_prefix}" is already used by another label` });
      }
    }

    if (about_us !== undefined && about_us !== null) {
      if (typeof about_us !== 'string' || about_us.length > 5000) {
        return res.status(400).json({ error: 'About Us must be 5000 characters or fewer' });
      }
    }

    const wasWoocommerceEnabled = brand.woocommerce_enabled;
    const wasLoyverseEnabled = brand.loyverse_enabled;

    const newLazadaAppKey = lazada_app_key !== undefined ? (String(lazada_app_key ?? '').trim() || null) : brand.lazada_app_key;
    const newLazadaAppSecret = lazada_app_secret !== undefined ? (String(lazada_app_secret ?? '').trim() || null) : brand.lazada_app_secret;
    const lazadaAppChanged = (newLazadaAppKey ?? null) !== (brand.lazada_app_key ?? null)
      || (newLazadaAppSecret ?? null) !== (brand.lazada_app_secret ?? null);

    // Update brand settings
    await brand.update({
      brand_name: name,
      brand_website: brand_website || null,
      brand_color: brand_color || brand.brand_color,
      catalog_prefix: catalog_prefix || brand.catalog_prefix,
      release_submission_url: release_submission_url || null,
      paymongo_wallet_id: paymongo_wallet_id !== undefined ? (paymongo_wallet_id || null) : brand.paymongo_wallet_id,
      payment_processing_fee_for_payouts: payment_processing_fee_for_payouts || 0,
      artist_custom_fields: artist_custom_fields !== undefined ? artist_custom_fields : brand.artist_custom_fields,
      about_us: about_us !== undefined ? (about_us || null) : brand.about_us,
      loyverse_enabled: loyverse_enabled !== undefined ? loyverse_enabled : brand.loyverse_enabled,
      loyverse_api_key: loyverse_api_key !== undefined ? (loyverse_api_key || null) : brand.loyverse_api_key,
      woocommerce_enabled: woocommerce_enabled !== undefined ? woocommerce_enabled : brand.woocommerce_enabled,
      woocommerce_url: woocommerce_url !== undefined ? (woocommerce_url || null) : brand.woocommerce_url,
      woocommerce_consumer_key: woocommerce_consumer_key !== undefined ? (woocommerce_consumer_key || null) : brand.woocommerce_consumer_key,
      woocommerce_consumer_secret: woocommerce_consumer_secret !== undefined ? (woocommerce_consumer_secret || null) : brand.woocommerce_consumer_secret,
      billing_company_name: billing_company_name !== undefined ? (billing_company_name || null) : brand.billing_company_name,
      billing_address: billing_address !== undefined ? (billing_address || null) : brand.billing_address,
      billing_tin: billing_tin !== undefined ? (billing_tin || null) : brand.billing_tin,
      wordpress_enabled: wordpress_enabled !== undefined ? wordpress_enabled : brand.wordpress_enabled,
      wordpress_url: wordpress_url !== undefined ? (wordpress_url || null) : brand.wordpress_url,
      wordpress_username: wordpress_username !== undefined ? (wordpress_username || null) : brand.wordpress_username,
      wordpress_app_password: wordpress_app_password !== undefined ? (wordpress_app_password || null) : brand.wordpress_app_password,
      lazada_enabled: lazada_enabled !== undefined ? lazada_enabled : brand.lazada_enabled,
      lazada_app_key: newLazadaAppKey,
      lazada_app_secret: newLazadaAppSecret,
      // Tokens are issued to a specific app, so they stop working when the app changes.
      ...(lazadaAppChanged && {
        lazada_access_token: null,
        lazada_refresh_token: null,
        lazada_access_token_expires_at: null,
        lazada_refresh_token_expires_at: null,
      }),
    });

    // Register (or re-register) the WooCommerce webhook when WooCommerce is
    // being enabled for the first time, or when credentials change while already enabled.
    const nowWoocommerceEnabled = brand.woocommerce_enabled;
    const wooCredentialsChanged = woocommerce_url !== undefined || woocommerce_consumer_key !== undefined || woocommerce_consumer_secret !== undefined;
    if (nowWoocommerceEnabled && (wooCredentialsChanged || !wasWoocommerceEnabled)) {
      try {
        await registerWebhookForBrand(brand);
      } catch (webhookErr) {
        console.warn('[updateBrand] WooCommerce webhook registration failed:', webhookErr);
        // Non-fatal — settings saved successfully
      }
    }

    // Register (or re-register) the Loyverse webhook when Loyverse is
    // being enabled for the first time, or when the API key changes while already enabled.
    const nowLoyverseEnabled = brand.loyverse_enabled;
    const loyCredentialsChanged = loyverse_api_key !== undefined;
    if (nowLoyverseEnabled && (loyCredentialsChanged || !wasLoyverseEnabled)) {
      try {
        await registerLoyverseWebhookForBrand(brand);
      } catch (webhookErr) {
        console.warn('[updateBrand] Loyverse webhook registration failed:', webhookErr);
        // Non-fatal — settings saved successfully
      }
    }

    res.json({
      message: 'Brand settings updated successfully',
      brand: {
        id: brand.id,
        name: brand.brand_name,
        logo_url: brand.logo_url,
        brand_color: brand.brand_color,
        brand_website: brand.brand_website,
        favicon_url: brand.favicon_url,
        release_submission_url: brand.release_submission_url,
        catalog_prefix: brand.catalog_prefix,
        paymongo_wallet_id: brand.paymongo_wallet_id,
        payment_processing_fee_for_payouts: brand.payment_processing_fee_for_payouts,
        artist_custom_fields: brand.artist_custom_fields,
        about_us: brand.about_us || null,
        loyverse_enabled: brand.loyverse_enabled || false,
        loyverse_api_key: brand.loyverse_api_key,
        woocommerce_enabled: brand.woocommerce_enabled || false,
        woocommerce_url: brand.woocommerce_url,
        woocommerce_consumer_key: brand.woocommerce_consumer_key,
        woocommerce_consumer_secret: brand.woocommerce_consumer_secret,
        billing_company_name: brand.billing_company_name ?? null,
        billing_address: brand.billing_address ?? null,
        billing_tin: brand.billing_tin ?? null,
        wordpress_enabled: brand.wordpress_enabled || false,
        wordpress_url: brand.wordpress_url,
        wordpress_username: brand.wordpress_username,
        wordpress_app_password: brand.wordpress_app_password,
        lazada_enabled: brand.lazada_enabled || false,
        lazada_app_key: brand.lazada_app_key ?? null,
        lazada_app_secret: brand.lazada_app_secret ?? null,
        lazada_connected: !!brand.lazada_access_token,
        lazada_seller_id: brand.lazada_seller_id ?? null,
        lazada_country: brand.lazada_country ?? null,
      }
    });

  } catch (error) {
    console.error('Error updating brand settings:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const getFeeSettings = async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;

    const brand = await Brand.findByPk(brandId as string);

    if (!brand) {
      return res.status(404).json({ error: 'Brand not found' });
    }

    const brandPlan = await BrandPlan.findOne({
      where: { brand_id: brandId },
      include: [{ model: Plan, as: 'plan' }],
    });
    const plan = (brandPlan as any)?.plan ?? null;

    const hasMusicOverride = brand.music_transaction_fixed_fee !== null || brand.music_revenue_percentage_fee !== null;
    const hasEventOverride = brand.event_transaction_fixed_fee !== null || brand.event_revenue_percentage_fee !== null;
    const hasFundraiserOverride = brand.fundraiser_transaction_fixed_fee !== null || brand.fundraiser_revenue_percentage_fee !== null;
    const hasMerchOverride = brand.merch_transaction_fixed_fee !== null || brand.merch_revenue_percentage_fee !== null;

    res.json({
      id: brand.id,
      plan: plan ? { id: plan.id, name: plan.name, price_monthly: plan.price_monthly } : null,
      music: {
        // Effective values — brand override if set, otherwise plan default
        transaction_fixed_fee: hasMusicOverride
          ? (brand.music_transaction_fixed_fee ?? 0)
          : (plan?.default_music_transaction_fixed_fee ?? 0),
        revenue_percentage_fee: hasMusicOverride
          ? (brand.music_revenue_percentage_fee ?? 0)
          : (plan?.default_music_revenue_percentage_fee ?? 0),
        fee_revenue_type: hasMusicOverride
          ? (brand.music_fee_revenue_type ?? 'net')
          : (plan?.default_music_fee_revenue_type ?? 'net'),
        // Whether a brand-level override is active (null = following plan)
        override: hasMusicOverride ? {
          transaction_fixed_fee: brand.music_transaction_fixed_fee,
          revenue_percentage_fee: brand.music_revenue_percentage_fee,
          fee_revenue_type: brand.music_fee_revenue_type,
        } : null,
        plan_default: {
          transaction_fixed_fee: plan?.default_music_transaction_fixed_fee ?? 0,
          revenue_percentage_fee: plan?.default_music_revenue_percentage_fee ?? 0,
          fee_revenue_type: plan?.default_music_fee_revenue_type ?? 'net',
        },
      },
      event: {
        // Effective values — brand override if set, otherwise plan default
        transaction_fixed_fee: hasEventOverride
          ? (brand.event_transaction_fixed_fee ?? 0)
          : (plan?.default_event_transaction_fixed_fee ?? 0),
        revenue_percentage_fee: hasEventOverride
          ? (brand.event_revenue_percentage_fee ?? 0)
          : (plan?.default_event_revenue_percentage_fee ?? 0),
        fee_revenue_type: hasEventOverride
          ? (brand.event_fee_revenue_type ?? 'net')
          : (plan?.default_event_fee_revenue_type ?? 'net'),
        // Whether a brand-level override is active (null = following plan)
        override: hasEventOverride ? {
          transaction_fixed_fee: brand.event_transaction_fixed_fee,
          revenue_percentage_fee: brand.event_revenue_percentage_fee,
          fee_revenue_type: brand.event_fee_revenue_type,
        } : null,
        plan_default: {
          transaction_fixed_fee: plan?.default_event_transaction_fixed_fee ?? 0,
          revenue_percentage_fee: plan?.default_event_revenue_percentage_fee ?? 0,
          fee_revenue_type: plan?.default_event_fee_revenue_type ?? 'net',
        },
      },
      fundraiser: {
        transaction_fixed_fee: hasFundraiserOverride
          ? (brand.fundraiser_transaction_fixed_fee ?? 0)
          : (plan?.default_fundraiser_transaction_fixed_fee ?? 0),
        revenue_percentage_fee: hasFundraiserOverride
          ? (brand.fundraiser_revenue_percentage_fee ?? 0)
          : (plan?.default_fundraiser_revenue_percentage_fee ?? 0),
        fee_revenue_type: hasFundraiserOverride
          ? (brand.fundraiser_fee_revenue_type ?? 'net')
          : (plan?.default_fundraiser_fee_revenue_type ?? 'net'),
        override: hasFundraiserOverride ? {
          transaction_fixed_fee: brand.fundraiser_transaction_fixed_fee,
          revenue_percentage_fee: brand.fundraiser_revenue_percentage_fee,
          fee_revenue_type: brand.fundraiser_fee_revenue_type,
        } : null,
        plan_default: {
          transaction_fixed_fee: plan?.default_fundraiser_transaction_fixed_fee ?? 0,
          revenue_percentage_fee: plan?.default_fundraiser_revenue_percentage_fee ?? 0,
          fee_revenue_type: plan?.default_fundraiser_fee_revenue_type ?? 'net',
        },
      },
      merch: {
        transaction_fixed_fee: hasMerchOverride
          ? (brand.merch_transaction_fixed_fee ?? 0)
          : 0,
        revenue_percentage_fee: hasMerchOverride
          ? (brand.merch_revenue_percentage_fee ?? 0)
          : 0,
        fee_revenue_type: hasMerchOverride
          ? (brand.merch_fee_revenue_type ?? 'net')
          : 'net',
        override: hasMerchOverride ? {
          transaction_fixed_fee: brand.merch_transaction_fixed_fee,
          revenue_percentage_fee: brand.merch_revenue_percentage_fee,
          fee_revenue_type: brand.merch_fee_revenue_type,
        } : null,
        plan_default: {
          transaction_fixed_fee: plan?.default_merch_transaction_fixed_fee ?? 0,
          revenue_percentage_fee: plan?.default_merch_revenue_percentage_fee ?? 0,
          fee_revenue_type: plan?.default_merch_fee_revenue_type ?? 'net',
        },
      }
    });

  } catch (error) {
    console.error('Error fetching fee settings:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const updateFeeSettings = async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const { music, event, fundraiser, merch } = req.body;

    const brand = await Brand.findByPk(brandId as string);

    if (!brand) {
      return res.status(404).json({ error: 'Brand not found' });
    }

    // Validate music fee values
    if (music) {
      if (music.transaction_fixed_fee !== undefined && (isNaN(music.transaction_fixed_fee) || music.transaction_fixed_fee < 0)) {
        return res.status(400).json({ error: 'Music transaction fixed fee must be a non-negative number' });
      }
      if (music.revenue_percentage_fee !== undefined && (isNaN(music.revenue_percentage_fee) || music.revenue_percentage_fee < 0 || music.revenue_percentage_fee > 100)) {
        return res.status(400).json({ error: 'Music revenue percentage fee must be between 0 and 100' });
      }
      if (music.fee_revenue_type && !['net', 'gross'].includes(music.fee_revenue_type)) {
        return res.status(400).json({ error: 'Music fee revenue type must be either "net" or "gross"' });
      }
    }

    // Validate event fee values
    if (event) {
      if (event.transaction_fixed_fee !== undefined && (isNaN(event.transaction_fixed_fee) || event.transaction_fixed_fee < 0)) {
        return res.status(400).json({ error: 'Event transaction fixed fee must be a non-negative number' });
      }
      if (event.revenue_percentage_fee !== undefined && (isNaN(event.revenue_percentage_fee) || event.revenue_percentage_fee < 0 || event.revenue_percentage_fee > 100)) {
        return res.status(400).json({ error: 'Event revenue percentage fee must be between 0 and 100' });
      }
      if (event.fee_revenue_type && !['net', 'gross'].includes(event.fee_revenue_type)) {
        return res.status(400).json({ error: 'Event fee revenue type must be either "net" or "gross"' });
      }
    }

    // Validate fundraiser fee values
    if (fundraiser) {
      if (fundraiser.transaction_fixed_fee !== undefined && (isNaN(fundraiser.transaction_fixed_fee) || fundraiser.transaction_fixed_fee < 0)) {
        return res.status(400).json({ error: 'Fundraiser transaction fixed fee must be a non-negative number' });
      }
      if (fundraiser.revenue_percentage_fee !== undefined && (isNaN(fundraiser.revenue_percentage_fee) || fundraiser.revenue_percentage_fee < 0 || fundraiser.revenue_percentage_fee > 100)) {
        return res.status(400).json({ error: 'Fundraiser revenue percentage fee must be between 0 and 100' });
      }
      if (fundraiser.fee_revenue_type && !['net', 'gross'].includes(fundraiser.fee_revenue_type)) {
        return res.status(400).json({ error: 'Fundraiser fee revenue type must be either "net" or "gross"' });
      }
    }

    // Validate merch fee values
    if (merch) {
      if (merch.transaction_fixed_fee !== undefined && (isNaN(merch.transaction_fixed_fee) || merch.transaction_fixed_fee < 0)) {
        return res.status(400).json({ error: 'Merch transaction fixed fee must be a non-negative number' });
      }
      if (merch.revenue_percentage_fee !== undefined && (isNaN(merch.revenue_percentage_fee) || merch.revenue_percentage_fee < 0 || merch.revenue_percentage_fee > 100)) {
        return res.status(400).json({ error: 'Merch revenue percentage fee must be between 0 and 100' });
      }
      if (merch.fee_revenue_type && !['net', 'gross'].includes(merch.fee_revenue_type)) {
        return res.status(400).json({ error: 'Merch fee revenue type must be either "net" or "gross"' });
      }
    }

    // Update all fee settings on the brand.
    // For music/event/fundraiser, passing null explicitly clears the override (brand will follow plan defaults).
    const updateData: any = {};

    // Sending music: null clears all fields for that category (reverts to plan default)
    if (music === null) {
      updateData.music_transaction_fixed_fee = null;
      updateData.music_revenue_percentage_fee = null;
      updateData.music_fee_revenue_type = null;
    } else if (music) {
      if (music.transaction_fixed_fee !== undefined) updateData.music_transaction_fixed_fee = music.transaction_fixed_fee;
      if (music.revenue_percentage_fee !== undefined) updateData.music_revenue_percentage_fee = music.revenue_percentage_fee;
      if (music.fee_revenue_type !== undefined) updateData.music_fee_revenue_type = music.fee_revenue_type;
    }

    // Sending event: null or fundraiser: null clears all fields for that category (reverts to plan default)
    if (event === null) {
      updateData.event_transaction_fixed_fee = null;
      updateData.event_revenue_percentage_fee = null;
      updateData.event_fee_revenue_type = null;
    } else if (event) {
      if (event.transaction_fixed_fee !== undefined) updateData.event_transaction_fixed_fee = event.transaction_fixed_fee;
      if (event.revenue_percentage_fee !== undefined) updateData.event_revenue_percentage_fee = event.revenue_percentage_fee;
      if (event.fee_revenue_type !== undefined) updateData.event_fee_revenue_type = event.fee_revenue_type;
    }

    if (fundraiser === null) {
      updateData.fundraiser_transaction_fixed_fee = null;
      updateData.fundraiser_revenue_percentage_fee = null;
      updateData.fundraiser_fee_revenue_type = null;
    } else if (fundraiser) {
      if (fundraiser.transaction_fixed_fee !== undefined) updateData.fundraiser_transaction_fixed_fee = fundraiser.transaction_fixed_fee;
      if (fundraiser.revenue_percentage_fee !== undefined) updateData.fundraiser_revenue_percentage_fee = fundraiser.revenue_percentage_fee;
      if (fundraiser.fee_revenue_type !== undefined) updateData.fundraiser_fee_revenue_type = fundraiser.fee_revenue_type;
    }

    if (merch === null) {
      updateData.merch_transaction_fixed_fee = null;
      updateData.merch_revenue_percentage_fee = null;
      updateData.merch_fee_revenue_type = null;
    } else if (merch) {
      if (merch.transaction_fixed_fee !== undefined) updateData.merch_transaction_fixed_fee = merch.transaction_fixed_fee;
      if (merch.revenue_percentage_fee !== undefined) updateData.merch_revenue_percentage_fee = merch.revenue_percentage_fee;
      if (merch.fee_revenue_type !== undefined) updateData.merch_fee_revenue_type = merch.fee_revenue_type;
    }

    await brand.update(updateData);

    const brandPlan = await BrandPlan.findOne({
      where: { brand_id: brand.id },
      include: [{ model: Plan, as: 'plan' }],
    });
    const plan = (brandPlan as any)?.plan ?? null;

    const hasMusicOverride = brand.music_transaction_fixed_fee !== null || brand.music_revenue_percentage_fee !== null;
    const hasEventOverride = brand.event_transaction_fixed_fee !== null || brand.event_revenue_percentage_fee !== null;
    const hasFundraiserOverride = brand.fundraiser_transaction_fixed_fee !== null || brand.fundraiser_revenue_percentage_fee !== null;
    const hasMerchOverride = brand.merch_transaction_fixed_fee !== null || brand.merch_revenue_percentage_fee !== null;

    res.json({
      message: 'Fee settings updated successfully',
      feeSettings: {
        id: brand.id,
        music: {
          transaction_fixed_fee: hasMusicOverride
            ? (brand.music_transaction_fixed_fee ?? 0)
            : (plan?.default_music_transaction_fixed_fee ?? 0),
          revenue_percentage_fee: hasMusicOverride
            ? (brand.music_revenue_percentage_fee ?? 0)
            : (plan?.default_music_revenue_percentage_fee ?? 0),
          fee_revenue_type: hasMusicOverride
            ? (brand.music_fee_revenue_type ?? 'net')
            : (plan?.default_music_fee_revenue_type ?? 'net'),
          override: hasMusicOverride ? {
            transaction_fixed_fee: brand.music_transaction_fixed_fee,
            revenue_percentage_fee: brand.music_revenue_percentage_fee,
            fee_revenue_type: brand.music_fee_revenue_type,
          } : null,
          plan_default: {
            transaction_fixed_fee: plan?.default_music_transaction_fixed_fee ?? 0,
            revenue_percentage_fee: plan?.default_music_revenue_percentage_fee ?? 0,
            fee_revenue_type: plan?.default_music_fee_revenue_type ?? 'net',
          },
        },
        event: {
          transaction_fixed_fee: hasEventOverride
            ? (brand.event_transaction_fixed_fee ?? 0)
            : (plan?.default_event_transaction_fixed_fee ?? 0),
          revenue_percentage_fee: hasEventOverride
            ? (brand.event_revenue_percentage_fee ?? 0)
            : (plan?.default_event_revenue_percentage_fee ?? 0),
          fee_revenue_type: hasEventOverride
            ? (brand.event_fee_revenue_type ?? 'net')
            : (plan?.default_event_fee_revenue_type ?? 'net'),
          override: hasEventOverride ? {
            transaction_fixed_fee: brand.event_transaction_fixed_fee,
            revenue_percentage_fee: brand.event_revenue_percentage_fee,
            fee_revenue_type: brand.event_fee_revenue_type,
          } : null,
          plan_default: {
            transaction_fixed_fee: plan?.default_event_transaction_fixed_fee ?? 0,
            revenue_percentage_fee: plan?.default_event_revenue_percentage_fee ?? 0,
            fee_revenue_type: plan?.default_event_fee_revenue_type ?? 'net',
          },
        },
        fundraiser: {
          transaction_fixed_fee: hasFundraiserOverride
            ? (brand.fundraiser_transaction_fixed_fee ?? 0)
            : (plan?.default_fundraiser_transaction_fixed_fee ?? 0),
          revenue_percentage_fee: hasFundraiserOverride
            ? (brand.fundraiser_revenue_percentage_fee ?? 0)
            : (plan?.default_fundraiser_revenue_percentage_fee ?? 0),
          fee_revenue_type: hasFundraiserOverride
            ? (brand.fundraiser_fee_revenue_type ?? 'net')
            : (plan?.default_fundraiser_fee_revenue_type ?? 'net'),
          override: hasFundraiserOverride ? {
            transaction_fixed_fee: brand.fundraiser_transaction_fixed_fee,
            revenue_percentage_fee: brand.fundraiser_revenue_percentage_fee,
            fee_revenue_type: brand.fundraiser_fee_revenue_type,
          } : null,
          plan_default: {
            transaction_fixed_fee: plan?.default_fundraiser_transaction_fixed_fee ?? 0,
            revenue_percentage_fee: plan?.default_fundraiser_revenue_percentage_fee ?? 0,
            fee_revenue_type: plan?.default_fundraiser_fee_revenue_type ?? 'net',
          },
        },
        merch: {
          transaction_fixed_fee: hasMerchOverride
            ? (brand.merch_transaction_fixed_fee ?? 0)
            : 0,
          revenue_percentage_fee: hasMerchOverride
            ? (brand.merch_revenue_percentage_fee ?? 0)
            : 0,
          fee_revenue_type: hasMerchOverride
            ? (brand.merch_fee_revenue_type ?? 'net')
            : 'net',
          override: hasMerchOverride ? {
            transaction_fixed_fee: brand.merch_transaction_fixed_fee,
            revenue_percentage_fee: brand.merch_revenue_percentage_fee,
            fee_revenue_type: brand.merch_fee_revenue_type,
          } : null,
          plan_default: {
            transaction_fixed_fee: plan?.default_merch_transaction_fixed_fee ?? 0,
            revenue_percentage_fee: plan?.default_merch_revenue_percentage_fee ?? 0,
            fee_revenue_type: plan?.default_merch_fee_revenue_type ?? 'net',
          },
        }
      }
    });

  } catch (error) {
    console.error('Error updating fee settings:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const getFeatureToggles = async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;

    const brand = await Brand.findByPk(brandId as string);

    if (!brand) {
      return res.status(404).json({ error: 'Brand not found' });
    }

    res.json({
      feature_music_workspace: brand.feature_music_workspace == null ? true : Boolean(brand.feature_music_workspace),
      feature_campaigns_workspace: brand.feature_campaigns_workspace == null ? true : Boolean(brand.feature_campaigns_workspace),
      feature_merch_workspace: Boolean(brand.feature_merch_workspace),
      feature_sublabels: brand.feature_sublabels == null ? true : Boolean(brand.feature_sublabels),
      feature_artist_profiles: brand.feature_artist_profiles == null ? true : Boolean(brand.feature_artist_profiles),
      feature_music_releases: brand.feature_music_releases == null ? true : Boolean(brand.feature_music_releases)
    });

  } catch (error) {
    console.error('Error fetching feature toggles:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const updateFeatureToggles = async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const { feature_music_workspace, feature_campaigns_workspace, feature_merch_workspace, feature_sublabels, feature_artist_profiles, feature_music_releases } = req.body;

    const brand = await Brand.findByPk(brandId as string);

    if (!brand) {
      return res.status(404).json({ error: 'Brand not found' });
    }

    // Validate that values are booleans
    if (feature_music_workspace !== undefined && typeof feature_music_workspace !== 'boolean') {
      return res.status(400).json({ error: 'feature_music_workspace must be a boolean' });
    }
    if (feature_campaigns_workspace !== undefined && typeof feature_campaigns_workspace !== 'boolean') {
      return res.status(400).json({ error: 'feature_campaigns_workspace must be a boolean' });
    }
    if (feature_merch_workspace !== undefined && typeof feature_merch_workspace !== 'boolean') {
      return res.status(400).json({ error: 'feature_merch_workspace must be a boolean' });
    }
    if (feature_sublabels !== undefined && typeof feature_sublabels !== 'boolean') {
      return res.status(400).json({ error: 'feature_sublabels must be a boolean' });
    }
    if (feature_artist_profiles !== undefined && typeof feature_artist_profiles !== 'boolean') {
      return res.status(400).json({ error: 'feature_artist_profiles must be a boolean' });
    }
    if (feature_music_releases !== undefined && typeof feature_music_releases !== 'boolean') {
      return res.status(400).json({ error: 'feature_music_releases must be a boolean' });
    }

    await brand.update({
      feature_music_workspace: feature_music_workspace !== undefined ? feature_music_workspace : brand.feature_music_workspace,
      feature_campaigns_workspace: feature_campaigns_workspace !== undefined ? feature_campaigns_workspace : brand.feature_campaigns_workspace,
      feature_merch_workspace: feature_merch_workspace !== undefined ? feature_merch_workspace : brand.feature_merch_workspace,
      feature_sublabels: feature_sublabels !== undefined ? feature_sublabels : brand.feature_sublabels,
      feature_artist_profiles: feature_artist_profiles !== undefined ? feature_artist_profiles : brand.feature_artist_profiles,
      feature_music_releases: feature_music_releases !== undefined ? feature_music_releases : brand.feature_music_releases
    });

    await brand.reload();

    res.json({
      message: 'Feature toggles updated successfully',
      feature_music_workspace: brand.feature_music_workspace !== false,
      feature_campaigns_workspace: brand.feature_campaigns_workspace !== false,
      feature_merch_workspace: Boolean(brand.feature_merch_workspace),
      feature_sublabels: brand.feature_sublabels !== false,
      feature_artist_profiles: brand.feature_artist_profiles !== false,
      feature_music_releases: brand.feature_music_releases !== false
    });

  } catch (error) {
    console.error('Error updating feature toggles:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Configure multer for memory storage (for S3 upload)
const storage = multer.memoryStorage();

const logoFileFilter = (req: any, file: any, cb: any) => {
  if (file.mimetype === 'image/jpeg' || file.mimetype === 'image/png') {
    cb(null, true);
  } else {
    cb(new Error('Logo must be a JPG or PNG file'));
  }
};

const faviconFileFilter = (req: any, file: any, cb: any) => {
  if (file.mimetype === 'image/png') {
    cb(null, true);
  } else {
    cb(new Error('Favicon must be a PNG file'));
  }
};

const logoUpload = multer({
  storage: storage,
  fileFilter: logoFileFilter,
  limits: {
    fileSize: 5 * 1024 * 1024, // 5MB limit
  }
});

const faviconUpload = multer({
  storage: storage,
  fileFilter: faviconFileFilter,
  limits: {
    fileSize: 5 * 1024 * 1024, // 5MB limit
  }
});

export const uploadLogo = [
  logoUpload.single('logo'),
  async (req: Request, res: Response) => {
    try {
      const { brandId } = req.params;

      if (!req.file) {
        return res.status(400).json({ error: 'No file uploaded' });
      }

      const brand = await Brand.findByPk(brandId as string);
      if (!brand) {
        return res.status(404).json({ error: 'Brand not found' });
      }

      // Generate unique filename for S3
      const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
      const extension = path.extname(req.file.originalname);
      const fileName = `brand-logo-${brandId}-${uniqueSuffix}${extension}`;

      try {
        // Upload to S3
        const result = await uploadToS3({
          Bucket: process.env.S3_BUCKET!,
          Key: fileName,
          Body: req.file.buffer,
          ContentType: req.file.mimetype
        });

        // Delete old logo from S3 if it exists
        if (brand.logo_url && brand.logo_url.startsWith('https://')) {
          try {
            const oldUrl = new URL(brand.logo_url);
            const oldKey = oldUrl.pathname.substring(1);

            await deleteFromS3({
              Bucket: process.env.S3_BUCKET!,
              Key: oldKey
            });
          } catch (deleteError) {
            console.error('Error deleting old logo:', deleteError);
          }
        }

        // Update brand with new logo URL
        await brand.update({ logo_url: result.Location });

        res.json({
          message: 'Logo uploaded successfully',
          logo_url: result.Location
        });

      } catch (uploadError) {
        console.error('S3 upload error:', uploadError);
        return res.status(500).json({ error: 'Failed to upload logo to S3' });
      }

    } catch (error) {
      console.error('Error uploading logo:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  }
];

export const uploadFavicon = [
  faviconUpload.single('favicon'),
  async (req: Request, res: Response) => {
    try {
      const { brandId } = req.params;

      if (!req.file) {
        return res.status(400).json({ error: 'No file uploaded' });
      }

      const brand = await Brand.findByPk(brandId as string);
      if (!brand) {
        return res.status(404).json({ error: 'Brand not found' });
      }

      // Generate unique filename for ICO file
      const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
      const fileName = `brand-favicon-${brandId}-${uniqueSuffix}.ico`;

      try {
        // Convert PNG to ICO using png-to-ico
        const icoBuffer = await pngToIco(req.file.buffer);

        // Upload ICO to S3
        const result = await uploadToS3({
          Bucket: process.env.S3_BUCKET!,
          Key: fileName,
          Body: icoBuffer,
          ContentType: 'image/x-icon'
        });

        // Delete old favicon from S3 if it exists
        if (brand.favicon_url && brand.favicon_url.startsWith('https://')) {
          try {
            const oldUrl = new URL(brand.favicon_url);
            const oldKey = oldUrl.pathname.substring(1);

            await deleteFromS3({
              Bucket: process.env.S3_BUCKET!,
              Key: oldKey
            });
          } catch (deleteError) {
            console.error('Error deleting old favicon:', deleteError);
          }
        }

        // Update brand with new favicon URL
        await brand.update({ favicon_url: result.Location });

        res.json({
          message: 'Favicon uploaded successfully',
          favicon_url: result.Location
        });

      } catch (conversionError) {
        console.error('PNG to ICO conversion error:', conversionError);
        return res.status(500).json({ error: 'Failed to convert PNG to ICO format' });
      }

    } catch (error) {
      console.error('Error uploading favicon:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  }
];

// Domain Management Functions

export const getServerIp = async (req: Request, res: Response) => {
  const ip = process.env.FRONTEND_IP || null;
  res.json({ ip });
};

export const getDomains = async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;

    const domains = await Domain.findAll({
      where: { brand_id: brandId },
      attributes: ['domain_name', 'status', 'brand_id', 'is_primary']
    });

    res.json(domains);

  } catch (error) {
    console.error('Error fetching domains:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const setPrimaryDomain = async (req: Request, res: Response) => {
  try {
    const { brandId, domainName } = req.params;
    const decodedDomainName = decodeURIComponent(domainName as string);

    const domain = await Domain.findOne({
      where: { brand_id: brandId, domain_name: decodedDomainName }
    });

    if (!domain) {
      return res.status(404).json({ error: 'Domain not found' });
    }

    // Clear any existing primary for this brand, then set the new one
    await Domain.update(
      { is_primary: false },
      { where: { brand_id: brandId } }
    );

    await domain.update({ is_primary: true });

    res.json({ message: 'Primary domain updated successfully' });

  } catch (error) {
    console.error('Error setting primary domain:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const addDomain = async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const { domain_name } = req.body;

    if (!domain_name) {
      return res.status(400).json({ error: 'Domain name is required' });
    }

    // Validate domain name format
    const domainRegex = /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;
    if (!domainRegex.test(domain_name)) {
      return res.status(400).json({ error: 'Invalid domain name format' });
    }

    // Check if brand exists
    const brand = await Brand.findByPk(brandId as string);
    if (!brand) {
      return res.status(404).json({ error: 'Brand not found' });
    }

    // Check if domain already exists
    const existingDomain = await Domain.findOne({
      where: { domain_name }
    });

    if (existingDomain) {
      return res.status(409).json({ error: 'Domain already exists' });
    }

    // Create new domain
    const finalDomainName = domain_name.toLowerCase().trim();
    const newDomain = await Domain.create({
      brand_id: parseInt(brandId as string),
      domain_name: finalDomainName,
      status: 'Unverified'
    });

    // NOTE: Cache clearing not needed here - unverified domains don't affect CORS/CSRF
    // Cache will be cleared when domain is verified and status changes to 'Connected'

    res.status(201).json({
      message: 'Domain added successfully',
      domain: {
        domain_name: newDomain.domain_name,
        status: newDomain.status,
        brand_id: newDomain.brand_id
      }
    });

  } catch (error) {
    console.error('Error adding domain:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const deleteDomain = async (req: Request, res: Response) => {
  try {
    const { brandId, domainName } = req.params;

    // Check if brand exists
    const brand = await Brand.findByPk(brandId as string);
    if (!brand) {
      return res.status(404).json({ error: 'Brand not found' });
    }

    // Find the domain
    const domain = await Domain.findOne({
      where: {
        brand_id: brandId,
        domain_name: domainName
      }
    });

    if (!domain) {
      return res.status(404).json({ error: 'Domain not found' });
    }

    // Store status before deletion for cache clearing decision
    const wasConnected = domain.status === 'Connected';

    // Delete the domain
    // Store status before deletion for SSL removal decision
    const wasConnectedOrNoSSL = domain.status === 'Connected' || domain.status === 'No SSL';

    // IMPORTANT: Remove domain from SSL certificate BEFORE deleting from database
    // This prevents SSL renewal failures from domains that no longer exist
    if (wasConnectedOrNoSSL) {
      console.log(`[SSL] Removing domain ${domainName} from SSL certificate before database deletion`);
      try {
        const sslResult = await removeDomainFromSSL(domainName as string);
        logSSLOperation(domainName as string, sslResult);

        if (!sslResult.success) {
          console.error(`[SSL] Warning: Failed to remove domain from SSL certificate, but continuing with database deletion`);
          console.error(`[SSL] Manual cleanup may be required: ${sslResult.error}`);
          // Continue with deletion anyway to avoid database/SSL inconsistency
        }
      } catch (sslError) {
        console.error(`[SSL] Error during SSL removal:`, sslError);
        // Continue with deletion anyway to avoid database/SSL inconsistency
      }
    } else {
      console.log(`[SSL] Skipping SSL removal for domain ${domainName} - status is ${domain.status}`);
    }

    // Delete the domain from database
    await domain.destroy();

    // SECURITY: Clear CSRF/CORS origins cache only if deleted domain was 'Connected'
    // Unverified/Pending/No SSL domains don't affect the cache
    if (wasConnected) {
      await clearOriginsCache();
      console.log(`[Security] CSRF/CORS cache cleared after deleting connected domain: ${domainName}`);
    }

    res.json({
      message: 'Domain deleted successfully'
    });

  } catch (error) {
    console.error('Error deleting domain:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

const dnsResolve4 = promisify(dns.resolve4);

// Domain verification response interface
export interface DomainVerificationResponse {
  message: string;
  status?: string;
  domain_name?: string;
  estimated_completion?: string;
  domain?: {
    domain_name: string;
    status: 'Unverified' | 'Pending' | 'No SSL' | 'Connected';
    brand_id: number;
    verification_message: string;
    ssl_configured: boolean;
    ssl_message: string;
  };
}


// Async function to handle the heavy lifting of domain verification
const verifyDomainAsync = async (
  brandId: string,
  domainName: string,
  brandName: string
) => {
  try {
    console.log(`[Async] Starting domain verification for: ${domainName}`);
    
    // Find the domain
    const domain = await Domain.findOne({
      where: {
        brand_id: brandId,
        domain_name: domainName
      }
    });

    if (!domain) {
      throw new Error('Domain not found');
    }

    // Get frontend server IP from environment variable
    const frontendIP = process.env.FRONTEND_IP;
    if (!frontendIP) {
      throw new Error('FRONTEND_IP environment variable is not configured');
    }
    
    console.log(`[Async] Verifying domain ${domainName} against frontend IP ${frontendIP}`);
    
    // Resolve domain's A record
    const addresses = await dnsResolve4(domainName);
    console.log(`[Async] Domain ${domainName} resolves to:`, addresses);
    
    // Check if any of the resolved addresses match our frontend IP
    const isVerified = addresses.some(addr => addr === frontendIP);
    console.log(`[Async] Domain verification result: ${isVerified ? 'VERIFIED' : 'FAILED'}`);
    
    let finalStatus: 'Unverified' | 'No SSL' | 'Connected' = 'Unverified';
    let resultMessage = '';
    let sslConfigured = false;
    let sslMessage = '';
    
    // If domain is pointing to correct IP, try to add to SSL certificate
    if (isVerified) {
      // All verified domains should have SSL certificates added
      if (shouldAutoAddToSSL(domainName)) {
        try {
          console.log(`[Async][SSL] Attempting to add ${domainName} to SSL certificate`);
          const sslResult = await addDomainToSSL(domainName);
          logSSLOperation(domainName as string, sslResult);
          
          finalStatus = sslResult.success ? 'Connected' : 'No SSL';
          sslConfigured = sslResult.success;
          sslMessage = sslResult.message;
          
          if (sslResult.success) {
            resultMessage = 'Domain verified and SSL certificate updated successfully';
          } else {
            resultMessage = `Domain points to correct IP but SSL certificate update failed: ${sslResult.error || 'SSL certificate update failed'}`;
          }
        } catch (sslError) {
          console.error(`[Async][SSL] Error during SSL certificate update for ${domainName}:`, sslError);
          finalStatus = 'No SSL';
          resultMessage = 'Domain points to correct IP but SSL certificate update failed due to connection error';
          sslMessage = 'SSL service connection error';
        }
      } else {
        // Domain verified but SSL validation failed (invalid domain format)
        finalStatus = 'No SSL';
        resultMessage = 'Domain verified but SSL certificate could not be created (invalid domain format)';
      }
    } else {
      // Domain not pointing to correct IP
      finalStatus = 'Unverified';
      resultMessage = `Domain verification failed. Domain does not point to our frontend server. Expected IP: ${frontendIP}, Resolved IPs: ${addresses.join(', ')}`;
    }
    
    // Update domain status
    await domain.update({ status: finalStatus });

    // SECURITY: Clear CSRF/CORS origins cache since domain status changed
    // Only clear if domain was successfully verified (status changed to 'Connected')
    if (finalStatus === 'Connected') {
      await clearOriginsCache();
      console.log(`[Async][Security] CSRF/CORS cache cleared after domain verification`);
    }

    console.log(`[Async] Domain verification completed for ${domainName} with status: ${finalStatus}`);
    
    return {
      success: true,
      domain: {
        domain_name: domainName,
        status: finalStatus,
        brand_id: parseInt(brandId as string),
        verification_message: resultMessage,
        ssl_configured: sslConfigured,
        ssl_message: sslMessage
      }
    };

  } catch (error) {
    console.error(`[Async] Error verifying domain "${domainName}":`, error);
    
    // Set domain to Unverified on any error
    try {
      const domain = await Domain.findOne({
        where: {
          brand_id: brandId,
          domain_name: domainName
        }
      });
      if (domain) {
        await domain.update({ status: 'Unverified' });
      }
    } catch (updateError) {
      console.error(`[Async] Failed to update domain status to Unverified:`, updateError);
    }
    
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error occurred'
    };
  }
};

export const verifyDomain = async (req: Request, res: Response) => {
  try {
    const { brandId, domainName } = req.params;

    // Check if brand exists
    const brand = await Brand.findByPk(brandId as string);
    if (!brand) {
      return res.status(404).json({ error: 'Brand not found' });
    }

    // Find the domain
    const domain = await Domain.findOne({
      where: {
        brand_id: brandId,
        domain_name: domainName
      }
    });

    if (!domain) {
      return res.status(404).json({ error: 'Domain not found' });
    }

    // Set domain status to Pending while verification is in progress
    await domain.update({ status: 'Pending' });

    // Start async domain verification process
    setImmediate(() => {
      verifyDomainAsync(brandId as string, domainName as string, brand.brand_name);
    });

    // Return immediately with job started response
    res.status(202).json({
      message: 'Domain verification started',
      status: 'processing',
      domain_name: domainName,
      estimated_completion: 'A few minutes'
    });

  } catch (error) {
    console.error('Error starting domain verification:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Child Brands (Sublabel) Management

// Helper function to calculate sublabel status based on domains
const calculateSublabelStatus = (domains: Array<{ status: string }>): string => {
  if (domains.length === 0) {
    return 'No domains';
  }
  
  const statuses = domains.map(d => d.status);
  const connectedCount = statuses.filter(s => s === 'Connected').length;
  const unverifiedCount = statuses.filter(s => s === 'Unverified').length;
  const noSslCount = statuses.filter(s => s === 'No SSL').length;
  const pendingCount = statuses.filter(s => s === 'Pending').length;
  
  // At least one domain is pending
  if (pendingCount > 0) {
    return 'Pending';
  }
  
  // All domains are connected
  if (connectedCount === statuses.length) {
    return 'OK';
  }
  
  // All domains are unverified
  if (unverifiedCount === statuses.length) {
    return 'Unverified';
  }
  
  // Some domains are unverified or have no SSL
  if (unverifiedCount > 0 || noSslCount > 0) {
    return 'Warning';
  }
  
  // Default case - should not happen but return warning for safety
  return 'Warning';
};

interface ChildBrandData {
  brand_id: number;
  brand_name: string;
  logo_url: string | null;
  brand_color: string | null;
  music_earnings: number;
  music_gross_earnings: number;
  parent_music_gross_earnings: number;
  event_earnings: number;
  event_sales: number;
  event_processing_fees: number;
  event_estimated_tax: number;
  fundraiser_earnings: number;
  fundraiser_gross_earnings: number;
  fundraiser_processing_fees: number;
  total_royalties: number;
  artist_payments: number;
  payments: number;
  add_on_payments: number;
  wristband_payments: number;
  platform_fees: number;
  music_platform_fees: number;
  event_platform_fees: number;
  fundraiser_platform_fees: number;
  balance: number;
  status: string;
  domains: Array<{
    domain_name: string;
    status: string;
    brand_id: number;
  }>;
  plan_id: number | null;
  plan_name: string | null;
  billing_cycle: string | null;
  has_active_paypal_subscription: boolean;
  limit_overrides: LimitOverrides;
}

const getLimitOverrides = (brandPlan?: Partial<LimitOverrides>): LimitOverrides =>
  Object.fromEntries(LIMIT_OVERRIDE_FIELDS.map((field) => [field, brandPlan?.[field] ?? null])) as LimitOverrides;

export const getChildBrands = async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const { start_date, end_date } = req.query as { start_date?: string; end_date?: string };

    // Find all active child brands
    const childBrands = await Brand.findAll({
      where: { parent_brand: brandId, is_active: true },
      attributes: ['id', 'brand_name', 'logo_url', 'brand_color']
    });

    if (childBrands.length === 0) {
      return res.json([]);
    }

    const childBrandIds = childBrands.map(b => b.id);

    // Fetch current plan for each child brand
    const brandPlans = await BrandPlan.findAll({
      where: { brand_id: { [Op.in]: childBrandIds } },
      include: [{ model: Plan, as: 'plan', attributes: ['id', 'name'] }],
      attributes: ['brand_id', 'plan_id', 'billing_cycle', 'status', 'paypal_subscription_id', ...LIMIT_OVERRIDE_FIELDS]
    }) as any[];
    const planByBrand = new Map<number, { plan_id: number; plan_name: string; billing_cycle: string; has_active_paypal_subscription: boolean; limit_overrides: LimitOverrides }>();
    for (const bp of brandPlans) {
      planByBrand.set(bp.brand_id, {
        plan_id: bp.plan_id,
        plan_name: bp.plan?.name ?? 'Unknown',
        billing_cycle: bp.billing_cycle,
        has_active_paypal_subscription: !!bp.paypal_subscription_id,
        limit_overrides: getLimitOverrides(bp),
      });
    }

    // Normalize date filters once for all queries
    let startDateFilter: Date | undefined, endDateFilter: Date | undefined;
    if (start_date && end_date) {
      startDateFilter = new Date(start_date);
      endDateFilter = new Date(end_date);
      endDateFilter.setHours(23, 59, 59, 999);
    }
    const paidDateCond = startDateFilter && endDateFilter
      ? { [Op.between]: [startDateFilter, endDateFilter] as [Date, Date] }
      : undefined;

    // BATCH 1: LabelPayments grouped by brand_id
    const labelPaymentRows = await LabelPayment.findAll({
      attributes: ['brand_id', [fn('SUM', col('amount')), 'total']],
      where: {
        brand_id: { [Op.in]: childBrandIds },
        status: 'succeeded',
        ...(paidDateCond ? { date_paid: paidDateCond } : {})
      },
      group: ['brand_id'],
      raw: true
    }) as any[];
    const paymentsByBrand = new Map<number, number>(
      labelPaymentRows.map((r: any) => [r.brand_id, parseFloat(r.total) || 0])
    );

    // BATCH 2: All releases for all child brands
    const allReleases = await Release.findAll({
      where: { brand_id: { [Op.in]: childBrandIds } },
      attributes: ['id', 'brand_id'],
      raw: true
    }) as any[];
    const releaseIdToBrandId = new Map<number, number>(allReleases.map((r: any) => [r.id, r.brand_id]));
    const allReleaseIds = allReleases.map((r: any) => r.id);

    // BATCH 3: All earnings for all releases — accumulate per brand in memory
    const musicGrossByBrand = new Map<number, number>();
    const musicFeesByBrand = new Map<number, number>();
    const parentGrossByBrand = new Map<number, number>();
    const parentFeesByBrand = new Map<number, number>();
    const allEarningIdsByBrand = new Map<number, number[]>();
    const parentEarningIdsByBrand = new Map<number, number[]>();

    if (allReleaseIds.length > 0) {
      const earningDateCond = startDateFilter && endDateFilter
        ? { date_recorded: { [Op.between]: [startDateFilter, endDateFilter] as [Date, Date] } }
        : {};
      const allEarnings = await Earning.findAll({
        where: { release_id: { [Op.in]: allReleaseIds }, ...earningDateCond },
        attributes: ['id', 'amount', 'platform_fee', 'recorded_by_brand_id', 'release_id'],
        raw: true
      }) as any[];

      for (const e of allEarnings) {
        const bId = releaseIdToBrandId.get(e.release_id);
        if (!bId) continue;
        const amount = parseFloat(e.amount || 0);
        const fee = parseFloat(e.platform_fee || 0);
        musicGrossByBrand.set(bId, (musicGrossByBrand.get(bId) || 0) + amount);
        musicFeesByBrand.set(bId, (musicFeesByBrand.get(bId) || 0) + fee);
        const allIds = allEarningIdsByBrand.get(bId) || [];
        allIds.push(e.id);
        allEarningIdsByBrand.set(bId, allIds);
        if (e.recorded_by_brand_id != null) {
          parentGrossByBrand.set(bId, (parentGrossByBrand.get(bId) || 0) + amount);
          parentFeesByBrand.set(bId, (parentFeesByBrand.get(bId) || 0) + fee);
          const pIds = parentEarningIdsByBrand.get(bId) || [];
          pIds.push(e.id);
          parentEarningIdsByBrand.set(bId, pIds);
        }
      }
    }

    // BATCH 4: Royalties for all earnings — sum per earning_id, then aggregate per brand
    const royaltiesByBrand = new Map<number, number>();
    const parentRoyaltiesByBrand = new Map<number, number>();
    const flatAllEarningIds: number[] = [];
    allEarningIdsByBrand.forEach(ids => flatAllEarningIds.push(...ids));

    if (flatAllEarningIds.length > 0) {
      const royaltyRows = await Royalty.findAll({
        where: { earning_id: { [Op.in]: flatAllEarningIds } },
        attributes: ['earning_id', [fn('SUM', col('amount')), 'total']],
        group: ['earning_id'],
        raw: true
      }) as any[];
      const royaltyByEarningId = new Map<number, number>(
        royaltyRows.map((r: any) => [r.earning_id, parseFloat(r.total) || 0])
      );
      allEarningIdsByBrand.forEach((earningIds, bId) => {
        royaltiesByBrand.set(bId, earningIds.reduce((sum, eid) => sum + (royaltyByEarningId.get(eid) || 0), 0));
      });
      parentEarningIdsByBrand.forEach((earningIds, bId) => {
        parentRoyaltiesByBrand.set(bId, earningIds.reduce((sum, eid) => sum + (royaltyByEarningId.get(eid) || 0), 0));
      });
    }

    // BATCH 5: All events for all child brands
    const allEvents = await Event.findAll({
      where: { brand_id: { [Op.in]: childBrandIds } },
      attributes: ['id', 'brand_id'],
      raw: true
    }) as any[];
    const eventIdToBrandId = new Map<number, number>(allEvents.map((ev: any) => [ev.id, ev.brand_id]));
    const allEventIds = allEvents.map((ev: any) => ev.id);

    const eventSalesByBrand = new Map<number, number>();
    const eventPlatformFeesByBrand = new Map<number, number>();
    const eventProcessingFeesByBrand = new Map<number, number>();

    if (allEventIds.length > 0) {
      // Ticket sales (confirmed/sent only), grouped by event_id
      const ticketSalesRows = await Ticket.findAll({
        attributes: ['event_id', [fn('SUM', literal('price_per_ticket * number_of_entries')), 'total_sales']],
        where: {
          event_id: { [Op.in]: allEventIds },
          status: ['Payment Confirmed', 'Ticket sent.'],
          platform_fee: { [Op.not]: null },
          ...(paidDateCond ? { date_paid: paidDateCond } : {})
        },
        group: ['event_id'],
        raw: true
      }) as any[];
      for (const row of ticketSalesRows) {
        const bId = eventIdToBrandId.get(row.event_id);
        if (bId) eventSalesByBrand.set(bId, (eventSalesByBrand.get(bId) || 0) + (parseFloat(row.total_sales) || 0));
      }

      // Ticket fees (confirmed/sent/refunded), grouped by event_id
      const ticketFeeRows = await Ticket.findAll({
        attributes: [
          'event_id',
          [fn('SUM', col('platform_fee')), 'total_platform_fee'],
          [fn('SUM', col('payment_processing_fee')), 'total_processing_fee']
        ],
        where: {
          event_id: { [Op.in]: allEventIds },
          status: ['Payment Confirmed', 'Ticket sent.', 'Refunded'],
          platform_fee: { [Op.not]: null },
          ...(paidDateCond ? { date_paid: paidDateCond } : {})
        },
        group: ['event_id'],
        raw: true
      }) as any[];
      for (const row of ticketFeeRows) {
        const bId = eventIdToBrandId.get(row.event_id);
        if (!bId) continue;
        eventPlatformFeesByBrand.set(bId, (eventPlatformFeesByBrand.get(bId) || 0) + (parseFloat(row.total_platform_fee) || 0));
        eventProcessingFeesByBrand.set(bId, (eventProcessingFeesByBrand.get(bId) || 0) + (parseFloat(row.total_processing_fee) || 0));
      }
    }

    // BATCH 6: Artist payments — fetch all artists, then batch payments by artist_id
    const allArtists = await Artist.findAll({
      where: { brand_id: { [Op.in]: childBrandIds } },
      attributes: ['id', 'brand_id'],
      raw: true
    }) as any[];
    const artistIdToBrandId = new Map<number, number>(allArtists.map((a: any) => [a.id, a.brand_id]));
    const allArtistIds = allArtists.map((a: any) => a.id);

    const artistPaymentsByBrand = new Map<number, number>();
    if (allArtistIds.length > 0) {
      const artistPaymentRows = await Payment.findAll({
        attributes: ['artist_id', [fn('SUM', col('amount')), 'total']],
        where: {
          artist_id: { [Op.in]: allArtistIds },
          status: 'succeeded',
          ...(paidDateCond ? { date_paid: paidDateCond } : {})
        },
        group: ['artist_id'],
        raw: true
      }) as any[];
      for (const row of artistPaymentRows) {
        const bId = artistIdToBrandId.get(row.artist_id);
        if (bId) artistPaymentsByBrand.set(bId, (artistPaymentsByBrand.get(bId) || 0) + (parseFloat(row.total) || 0));
      }
    }

    // BATCH 7: Fundraiser donations — fetch all fundraisers, then batch donations by fundraiser_id
    const allFundraisers = await Fundraiser.findAll({
      where: { brand_id: { [Op.in]: childBrandIds } },
      attributes: ['id', 'brand_id'],
      raw: true
    }) as any[];
    const fundraiserIdToBrandId = new Map<number, number>(allFundraisers.map((f: any) => [f.id, f.brand_id]));
    const allFundraiserIds = allFundraisers.map((f: any) => f.id);

    const fundraiserGrossByBrand = new Map<number, number>();
    const fundraiserProcessingFeesByBrand = new Map<number, number>();
    const fundraiserPlatformFeesByBrand = new Map<number, number>();

    if (allFundraiserIds.length > 0) {
      const donationRows = await Donation.findAll({
        attributes: [
          'fundraiser_id',
          [fn('SUM', col('amount')), 'total_amount'],
          [fn('SUM', col('processing_fee')), 'total_processing_fee'],
          [fn('SUM', col('platform_fee')), 'total_platform_fee']
        ],
        where: {
          fundraiser_id: { [Op.in]: allFundraiserIds },
          payment_status: 'paid',
          ...(paidDateCond ? { date_paid: paidDateCond } : {})
        },
        group: ['fundraiser_id'],
        raw: true
      }) as any[];
      for (const row of donationRows) {
        const bId = fundraiserIdToBrandId.get(row.fundraiser_id);
        if (!bId) continue;
        fundraiserGrossByBrand.set(bId, (fundraiserGrossByBrand.get(bId) || 0) + (parseFloat(row.total_amount) || 0));
        fundraiserProcessingFeesByBrand.set(bId, (fundraiserProcessingFeesByBrand.get(bId) || 0) + (parseFloat(row.total_processing_fee) || 0));
        fundraiserPlatformFeesByBrand.set(bId, (fundraiserPlatformFeesByBrand.get(bId) || 0) + (parseFloat(row.total_platform_fee) || 0));
      }
    }

    // BATCH 8: EventAddOnPayments — reuse allEventIds already fetched above
    // One query: balance-only sum (for earnings calc) + all-methods sum (for wristband display)
    const addOnPaymentsByBrand = new Map<number, number>();
    const wristbandPaymentsByBrand = new Map<number, number>();
    if (allEventIds.length > 0) {
      const addOnRows = await EventAddOnPayment.findAll({
        attributes: [
          'event_id',
          [literal(`SUM(CASE WHEN method = 'balance' THEN amount ELSE 0 END)`), 'balance_total'],
          [fn('SUM', col('amount')), 'all_total'],
        ],
        where: {
          event_id: { [Op.in]: allEventIds },
          status: 'succeeded',
          ...(paidDateCond ? { createdAt: paidDateCond } : {}),
        },
        group: ['event_id'],
        raw: true,
      }) as any[];
      for (const row of addOnRows) {
        const bId = eventIdToBrandId.get(row.event_id);
        if (!bId) continue;
        addOnPaymentsByBrand.set(bId, (addOnPaymentsByBrand.get(bId) || 0) + (parseFloat(row.balance_total) || 0));
        wristbandPaymentsByBrand.set(bId, (wristbandPaymentsByBrand.get(bId) || 0) + (parseFloat(row.all_total) || 0));
      }
    }

    // BATCH 9: Domains for all child brands
    const allDomains = await Domain.findAll({
      where: { brand_id: { [Op.in]: childBrandIds } },
      attributes: ['domain_name', 'status', 'brand_id'],
      order: [['status', 'DESC']]
    }) as any[];
    const domainsByBrand = new Map<number, any[]>();
    for (const d of allDomains) {
      const list = domainsByBrand.get(d.brand_id) || [];
      list.push({ domain_name: d.domain_name, status: d.status, brand_id: d.brand_id });
      domainsByBrand.set(d.brand_id, list);
    }

    // Assemble results
    const childBrandData: ChildBrandData[] = childBrands.map(childBrand => {
      const bId = childBrand.id;

      const musicGrossEarnings = musicGrossByBrand.get(bId) || 0;
      const musicPlatformFees = musicFeesByBrand.get(bId) || 0;
      const parentMusicGrossEarnings = parentGrossByBrand.get(bId) || 0;
      const parentPlatformFees = parentFeesByBrand.get(bId) || 0;
      const totalRoyalties = royaltiesByBrand.get(bId) || 0;
      const payableRoyalties = parentRoyaltiesByBrand.get(bId) || 0;
      const musicEarnings = musicGrossEarnings - totalRoyalties - musicPlatformFees;
      const payableMusicEarnings = parentMusicGrossEarnings - payableRoyalties - parentPlatformFees;

      const eventSales = eventSalesByBrand.get(bId) || 0;
      const eventPlatformFees = eventPlatformFeesByBrand.get(bId) || 0;
      const eventProcessingFees = eventProcessingFeesByBrand.get(bId) || 0;
      const addOnPayments = addOnPaymentsByBrand.get(bId) || 0;
      const wristbandPayments = wristbandPaymentsByBrand.get(bId) || 0;
      const eventEarnings = eventSales - eventPlatformFees - addOnPayments;
      const eventEstimatedTax = (eventSales - eventProcessingFees) * 0.005;

      const fundraiserGrossEarnings = fundraiserGrossByBrand.get(bId) || 0;
      const fundraiserProcessingFees = fundraiserProcessingFeesByBrand.get(bId) || 0;
      const fundraiserPlatformFees = fundraiserPlatformFeesByBrand.get(bId) || 0;
      const fundraiserEarnings = fundraiserGrossEarnings - fundraiserPlatformFees;

      const payments = paymentsByBrand.get(bId) || 0;
      const artistPayments = artistPaymentsByBrand.get(bId) || 0;

      // Payable balance: only parent-recorded music earnings create an obligation;
      // direct (sublabel self-entered) earnings are excluded.
      const balance = payableMusicEarnings + eventEarnings + fundraiserEarnings - payments;

      const domainData = domainsByBrand.get(bId) || [];

      return {
        brand_id: bId,
        brand_name: childBrand.brand_name,
        logo_url: childBrand.logo_url || null,
        brand_color: childBrand.brand_color || null,
        music_earnings: musicEarnings,
        music_gross_earnings: musicGrossEarnings,
        parent_music_gross_earnings: parentMusicGrossEarnings,
        event_earnings: eventEarnings,
        event_sales: eventSales,
        event_processing_fees: eventProcessingFees,
        event_estimated_tax: eventEstimatedTax,
        fundraiser_earnings: fundraiserEarnings,
        fundraiser_gross_earnings: fundraiserGrossEarnings,
        fundraiser_processing_fees: fundraiserProcessingFees,
        total_royalties: totalRoyalties,
        artist_payments: artistPayments,
        payments: payments,
        add_on_payments: addOnPayments,
        wristband_payments: wristbandPayments,
        platform_fees: musicPlatformFees + eventPlatformFees + fundraiserPlatformFees,
        music_platform_fees: musicPlatformFees,
        event_platform_fees: eventPlatformFees,
        fundraiser_platform_fees: fundraiserPlatformFees,
        balance: balance,
        status: calculateSublabelStatus(domainData),
        domains: domainData,
        plan_id: planByBrand.get(bId)?.plan_id ?? null,
        plan_name: planByBrand.get(bId)?.plan_name ?? null,
        billing_cycle: planByBrand.get(bId)?.billing_cycle ?? null,
        has_active_paypal_subscription: planByBrand.get(bId)?.has_active_paypal_subscription ?? false,
        limit_overrides: planByBrand.get(bId)?.limit_overrides ?? getLimitOverrides(),
      };
    });

    res.json(childBrandData);

  } catch (error) {
    console.error('Error fetching child brands:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// ---------------------------------------------------------------------------
// PUT /api/brands/:brandId/sublabels/:sublabelId/plan
// Lets a superadmin assign a plan to a sublabel brand and override its limits.
// ---------------------------------------------------------------------------
const MAX_LIMIT_OVERRIDE = 10_000_000; // fits every override column

export const assignSublabelPlan = async (req: Request, res: Response) => {
  try {
    const parentBrandId = parseInt(req.params.brandId as string, 10);
    const sublabelId = parseInt(req.params.sublabelId as string, 10);
    const { plan_id, billing_cycle, limit_overrides, overrides_only } = req.body as {
      plan_id: number;
      billing_cycle: 'monthly' | 'annual';
      limit_overrides?: Partial<LimitOverrides>;
      overrides_only?: boolean;
    };

    if (!plan_id || !billing_cycle) {
      res.status(400).json({ error: 'plan_id and billing_cycle are required' });
      return;
    }

    // null clears an override; fields left out keep their current value
    const overrides: Partial<LimitOverrides> = {};
    for (const field of LIMIT_OVERRIDE_FIELDS) {
      const value = limit_overrides?.[field];
      if (value === undefined) continue;
      const allowDecimals = field === 'override_limit_storage_gb';
      if (value !== null && (!(allowDecimals ? Number.isFinite(value) : Number.isInteger(value)) || value < 0 || value > MAX_LIMIT_OVERRIDE)) {
        res.status(400).json({ error: `${field} must be a ${allowDecimals ? '' : 'whole '}number from 0 to ${MAX_LIMIT_OVERRIDE}, or null` });
        return;
      }
      overrides[field] = value;
    }

    // Verify the sublabel belongs to the parent brand
    const sublabel = await Brand.findOne({ where: { id: sublabelId, parent_brand: parentBrandId, is_active: true } });
    if (!sublabel) {
      res.status(404).json({ error: 'Sublabel not found or does not belong to this brand' });
      return;
    }

    // Fetch existing BrandPlan (with plan name) before upserting, so we can
    // record the previous plan name in the notification email.
    const existingBrandPlan = await BrandPlan.findOne({
      where: { brand_id: sublabelId },
      include: [{ model: Plan, as: 'plan' }],
    }) as (BrandPlan & { plan?: Plan }) | null;

    const previousPlanName: string = (existingBrandPlan as any)?.plan?.name ?? 'None';

    // Save the overrides only. PayPal, billing dates and any scheduled plan change stay as they
    // are, and no email is sent. Without overrides_only, assigning the current plan again is a real
    // reassignment: it reactivates the plan, clears scheduled changes and cancels PayPal.
    if (overrides_only && existingBrandPlan && existingBrandPlan.plan_id === plan_id && existingBrandPlan.billing_cycle === billing_cycle) {
      await existingBrandPlan.update(overrides);
      res.json({ success: true, plan_id, plan_name: previousPlanName, billing_cycle, paypal_cancelled: false, overrides_only: true });
      return;
    }

    // The caller expected an overrides-only save, but the sublabel's plan has changed since they
    // loaded it. Never fall through to a reassignment, which would cancel PayPal unconfirmed.
    if (overrides_only) {
      res.status(409).json({ error: "This sublabel's plan has changed. Refresh the page and try again." });
      return;
    }

    const plan = await Plan.findOne({ where: { id: plan_id, is_active: true } });
    if (!plan) {
      res.status(404).json({ error: 'Plan not found' });
      return;
    }

    // Cancel any live PayPal subscriptions before overriding the plan
    let wasPaypalCancelled = false;
    if (existingBrandPlan?.pending_paypal_subscription_id) {
      await cancelPayPalSubscription(existingBrandPlan.pending_paypal_subscription_id);
      wasPaypalCancelled = true;
    }
    if (existingBrandPlan?.paypal_subscription_id) {
      await cancelPayPalSubscription(existingBrandPlan.paypal_subscription_id);
      wasPaypalCancelled = true;
    }

    if (existingBrandPlan) {
      await existingBrandPlan.update({
        plan_id: plan.id,
        billing_cycle,
        started_at: new Date(),
        ends_at: null,
        status: 'active',
        paypal_subscription_id: null,
        pending_plan_id: null,
        pending_billing_cycle: null,
        pending_paypal_subscription_id: null,
        ...overrides,
      });
    } else {
      await BrandPlan.create({
        brand_id: sublabelId,
        plan_id: plan.id,
        billing_cycle,
        started_at: new Date(),
        ends_at: null,
        status: 'active',
        paypal_subscription_id: null,
        ...overrides,
      } as any);
    }

    // Notify the sublabel's admins of the plan change
    sendSubscriptionPlanAssignedEmail(sublabelId, previousPlanName, plan.name, wasPaypalCancelled)
      .catch((err) => console.error('assignSublabelPlan: sendSubscriptionPlanAssignedEmail error:', err));

    res.json({ success: true, plan_id: plan.id, plan_name: plan.name, billing_cycle, paypal_cancelled: wasPaypalCancelled, overrides_only: false });
  } catch (error) {
    console.error('Error assigning sublabel plan:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Generate a unique catalog prefix from a brand name (e.g. "My Cool Label" -> "MCL")
const generateUniqueCatalogPrefix = async (brandName: string): Promise<string> => {
  const words = brandName.trim().split(/\s+/);
  const base = words.map(w => w[0]?.toUpperCase() ?? '').join('').replace(/[^A-Z]/g, '') || 'LBL';

  // Try the base prefix first, then append numbers until unique
  let candidate = base.slice(0, 10);
  let existingBrand = await Brand.findOne({ where: { catalog_prefix: candidate } });
  if (!existingBrand) return candidate;

  for (let i = 2; i <= 99; i++) {
    const suffix = String(i);
    candidate = base.slice(0, 10 - suffix.length) + suffix;
    existingBrand = await Brand.findOne({ where: { catalog_prefix: candidate } });
    if (!existingBrand) return candidate;
  }

  throw new Error('Could not generate a unique catalog prefix for the given brand name');
};

// Async function to handle the heavy lifting of sublabel creation
const createSublabelAsync = async (
  brandId: string,
  brand_name: string,
  domain_name: string | undefined,
  subdomain_name: string | undefined,
  parentBrandName: string
) => {
  try {
    console.log(`[Async] Starting sublabel creation for: ${brand_name}`);

    let finalDomainName: string;
    let isSubdomainOfMeltRecords = false;

    // Handle new subdomain format
    if (subdomain_name) {
      const baseDomain = process.env.LIGHTSAIL_DOMAIN;
      if (!baseDomain) {
        throw new Error('LIGHTSAIL_DOMAIN environment variable is not configured');
      }
      finalDomainName = `${subdomain_name.toLowerCase()}.${baseDomain}`;
      isSubdomainOfMeltRecords = true;
    } else {
      finalDomainName = domain_name!.toLowerCase().trim();
    }

    // Generate a unique catalog prefix from the brand name
    const catalogPrefix = await generateUniqueCatalogPrefix(brand_name);

    // Create new brand (sublabel)
    const newBrand = await Brand.create({
      brand_name: brand_name.trim(),
      parent_brand: parseInt(brandId as string),
      logo_url: null,
      brand_color: '#6c757d', // Default gray color
      brand_website: '',
      favicon_url: null,
      paymongo_wallet_id: '',
      payment_processing_fee_for_payouts: 10.00, // Default 10%
      release_submission_url: '',
      catalog_prefix: catalogPrefix
    });

    console.log(`[Async] Created brand with ID: ${newBrand.id}`);

    // Create domain for the new brand
    let domainStatus: 'Unverified' | 'Pending' | 'No SSL' | 'Connected' = 'Unverified';
    
    // Initialize SSL status variables
    let sslConfigured = false;
    let sslMessage = 'SSL certificate not configured (DNS not created automatically)';
    
    // Create DNS A record for spindly.app subdomains
    if (isSubdomainOfMeltRecords && subdomain_name) {
      try {
        console.log(`[Async] Creating DNS A record for ${subdomain_name}.spindly.app`);
        const dnsCreated = await createSubdomainARecord(subdomain_name.toLowerCase());
        if (dnsCreated) {
          domainStatus = 'Pending'; // Set to Pending while SSL is being configured
          console.log(`[Async] DNS A record created successfully for ${subdomain_name}.spindly.app`);
          
          // Automatically add domain to SSL certificate when DNS is successfully created
          // For spindly.app subdomains, we know they will point to the correct IP after DNS creation
          if (isMeltRecordsSubdomain(finalDomainName) && shouldAutoAddToSSL(finalDomainName)) {
            try {
              console.log(`[Async][SSL] Attempting to add ${finalDomainName} to SSL certificate`);
              const sslResult = await addDomainToSSL(finalDomainName);
              logSSLOperation(finalDomainName, sslResult);
              
              sslConfigured = sslResult.success;
              sslMessage = sslResult.message;
              
              if (sslResult.success) {
                domainStatus = 'Connected';
              } else {
                domainStatus = 'No SSL';
                console.warn(`[Async][SSL] Failed to add ${finalDomainName} to SSL certificate: ${sslResult.error}`);
                sslMessage = `DNS configured successfully, but SSL certificate update failed: ${sslResult.error || 'Unknown error'}. Manual SSL configuration required.`;
              }
            } catch (sslError) {
              console.error(`[Async][SSL] Error during SSL certificate update for ${finalDomainName}:`, sslError);
              sslMessage = 'DNS configured successfully, but SSL certificate update failed due to connection error. Manual SSL configuration required.';
            }
          } else {
            console.log(`[Async][SSL] Skipping SSL certificate update for ${finalDomainName} during creation (not a spindly.app subdomain or invalid format). Use verify domain to add SSL after IP verification.`);
            sslMessage = 'DNS configured successfully. Use "Verify Domain" after confirming IP points to server to add SSL certificate.';
          }
        } else {
          console.warn(`[Async] DNS A record creation failed for ${subdomain_name}.spindly.app`);
        }
      } catch (dnsError) {
        console.error(`[Async] DNS creation error for ${subdomain_name}.spindly.app:`, dnsError);
      }
    }

    const newDomain = await Domain.create({
      brand_id: newBrand.id,
      domain_name: finalDomainName,
      status: domainStatus
    });

    console.log(`[Async] Created domain: ${finalDomainName} with status: ${domainStatus}`);

    // SECURITY: Clear CSRF/CORS origins cache if the new domain is immediately Connected
    if (domainStatus === 'Connected') {
      await clearOriginsCache();
      console.log(`[Async][Security] CSRF/CORS cache cleared after creating connected domain: ${finalDomainName}`);
    }

    // Assign the free plan to the new sublabel
    const freePlan = await Plan.findOne({ where: { is_default_free: true, is_active: true } });
    if (freePlan) {
      await BrandPlan.create({
        brand_id: newBrand.id,
        plan_id: freePlan.id,
        billing_cycle: 'monthly',
        status: 'active',
        started_at: new Date(),
        paypal_subscription_id: null,
      });
      console.log(`[Async] Assigned free plan (ID: ${freePlan.id}) to new sublabel brand ID: ${newBrand.id}`);
    } else {
      console.warn(`[Async] No active default free plan found; sublabel brand ID: ${newBrand.id} will have no plan assigned`);
    }

    // Log successful completion
    console.log(`[Async] Sublabel "${brand_name}" created successfully for parent brand "${parentBrandName}"`);

    // TODO: For production, implement WebSocket or Server-Sent Events for real-time notifications
    // For now, we'll rely on the frontend to detect completion through other means
    // The completion notification will be handled when user checks brand settings or refreshes sublabels list

    return {
      success: true,
      sublabel: {
        id: newBrand.id,
        brand_name: newBrand.brand_name,
        domain_name: newDomain.domain_name,
        domain_status: newDomain.status,
        dns_configured: isSubdomainOfMeltRecords && (domainStatus === 'Connected' || domainStatus === 'No SSL' || domainStatus === 'Pending'),
        ssl_configured: sslConfigured,
        ssl_message: sslMessage
      }
    };

  } catch (error) {
    console.error(`[Async] Error creating sublabel "${brand_name}":`, error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error occurred'
    };
  }
};

// Create Sublabel (now async)
export const createSublabel = async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const { brand_name, domain_name, subdomain_name } = req.body;

    // Validate input
    if (!brand_name) {
      return res.status(400).json({ error: 'Brand name is required' });
    }

    if (!subdomain_name && !domain_name) {
      return res.status(400).json({ error: 'Subdomain name is required' });
    }

    let finalDomainName: string;

    // Handle new subdomain format
    if (subdomain_name) {
      // Validate subdomain format
      const subdomainRegex = /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;
      if (!subdomainRegex.test(subdomain_name)) {
        return res.status(400).json({ error: 'Invalid subdomain format. Use only letters, numbers, and hyphens.' });
      }
      
      const baseDomain = process.env.LIGHTSAIL_DOMAIN;
      if (!baseDomain) {
        return res.status(500).json({ error: 'LIGHTSAIL_DOMAIN environment variable is not configured' });
      }
      finalDomainName = `${subdomain_name.toLowerCase()}.${baseDomain}`;
    } else {
      // Handle legacy domain format
      const domainRegex = /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;
      if (!domainRegex.test(domain_name)) {
        return res.status(400).json({ error: 'Invalid domain name format' });
      }
      finalDomainName = domain_name.toLowerCase().trim();
    }

    // Check if parent brand exists
    const parentBrand = await Brand.findByPk(brandId as string);
    if (!parentBrand) {
      return res.status(404).json({ error: 'Parent brand not found' });
    }

    // Check if brand name already exists
    const existingBrandName = await Brand.findOne({ where: { brand_name: brand_name.trim() } });
    if (existingBrandName) {
      return res.status(409).json({ error: 'A label with that name already exists' });
    }

    // Check if domain already exists
    const existingDomain = await Domain.findOne({
      where: { domain_name: finalDomainName }
    });
    if (existingDomain) {
      return res.status(409).json({ error: 'Domain already exists' });
    }

    // Start async sublabel creation process
    setImmediate(() => {
      createSublabelAsync(brandId as string, brand_name, domain_name, subdomain_name, parentBrand.brand_name);
    });

    // Return immediately with job started response
    res.status(202).json({
      message: 'Sublabel creation started',
      status: 'processing',
      brand_name: brand_name.trim(),
      estimated_completion: 'A few minutes'
    });

  } catch (error) {
    console.error('Error starting sublabel creation:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};
export const deactivateBrand = async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;

    const brand = await Brand.findByPk(brandId as string);
    if (!brand) {
      return res.status(404).json({ error: 'Brand not found' });
    }

    if (brand.is_active === false) {
      return res.status(400).json({ error: 'Brand is already inactive' });
    }

    // Load all domains for this brand
    const domains = await Domain.findAll({ where: { brand_id: brandId } });

    const baseDomain = process.env.LIGHTSAIL_DOMAIN || 'spindly.app';

    // Phase 1: remove all SSL-eligible domains from the renewal wrapper (no cert re-issue yet)
    const sslDomains = domains.filter(d => d.status === 'Connected' || d.status === 'No SSL');
    for (const domain of sslDomains) {
      console.log(`[Deactivate][SSL] Removing ${domain.domain_name} from SSL renewal wrapper`);
      const sslResult = await removeDomainFromSSL(domain.domain_name, true, true); // force=true, noRenew=true
      logSSLOperation(domain.domain_name, sslResult);
      if (!sslResult.success) {
        console.error(`[Deactivate][SSL] Failed to remove ${domain.domain_name}: ${sslResult.error}`);
        return res.status(500).json({
          error: `Failed to remove domain ${domain.domain_name} from SSL renewal script: ${sslResult.error}`
        });
      }
    }

    // Phase 2: re-issue the certificate once with all remaining domains
    if (sslDomains.length > 0) {
      console.log(`[Deactivate][SSL] Re-issuing certificate with remaining domains (lego run)`);
      const legoResult = await triggerLegoRun();
      if (!legoResult.success) {
        console.error(`[Deactivate][SSL] lego run failed: ${legoResult.error}`);
        return res.status(500).json({
          error: `SSL certificate re-issuance failed: ${legoResult.error}`
        });
      }
      console.log(`[Deactivate][SSL] Certificate re-issued successfully`);
    }

    // Phase 3: delete DNS A records for platform-provisioned subdomains
    for (const domain of domains) {
      if (isMeltRecordsSubdomain(domain.domain_name)) {
        const subdomain = domain.domain_name.slice(0, -(`.${baseDomain}`.length));
        console.log(`[Deactivate][DNS] Deleting DNS A record for subdomain ${subdomain}`);
        const deleted = await deleteSubdomainARecord(subdomain);
        if (!deleted) {
          console.error(`[Deactivate][DNS] Failed to delete DNS A record for ${subdomain}`);
          return res.status(500).json({
            error: `Failed to delete DNS A record for ${domain.domain_name}`
          });
        }
      }
    }

    brand.is_active = false;
    await brand.save();

    await clearOriginsCache();
    console.log(`[Deactivate] Brand ${brandId} deactivated. CSRF/CORS cache cleared.`);

    res.json({ message: 'Brand deactivated successfully' });

  } catch (error) {
    console.error('Error deactivating brand:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};
