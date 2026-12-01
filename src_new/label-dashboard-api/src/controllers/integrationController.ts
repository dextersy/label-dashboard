import { Request, Response } from 'express';
import https, { AgentOptions } from 'https';
import http from 'http';
import { URL } from 'url';
import Brand from '../models/Brand';
import { registerWebhookForBrand } from './woocommerceWebhookController';
import { registerWebhookForBrand as registerLoyverseWebhookForBrand } from './loyverseWebhookController';

// Reject URLs pointing at private/loopback ranges or non-HTTPS schemes.
// In development (NODE_ENV !== 'production') these checks are skipped so that
// local WordPress instances (http://localhost/...) can be tested.
function assertPublicHttpsUrl(urlStr: string): void {
  if (process.env.NODE_ENV !== 'production') return;
  const parsed = new URL(urlStr);
  if (parsed.protocol !== 'https:') throw new Error('Only HTTPS URLs are allowed.');
  const h = parsed.hostname.toLowerCase();
  if (
    h === 'localhost' ||
    h.endsWith('.local') ||
    /^127\./.test(h) ||
    /^10\./.test(h) ||
    /^192\.168\./.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
    h === '169.254.169.254'
  ) throw new Error('URL resolves to a private or reserved address.');
}

// Generic helper: make an outbound HTTP/HTTPS GET and resolve with { status, body }.
// Follows up to 5 redirects. In development, disables TLS verification for
// localhost/127.x targets so Local by Flywheel (and similar) self-signed certs work.
function fetchJson(urlStr: string, headers: Record<string, string>, redirects = 0): Promise<{ status: number; body: any }> {
  assertPublicHttpsUrl(urlStr);
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const isHttps = parsed.protocol === 'https:';
    const lib = isHttps ? https : http;
    const isLocalhost = parsed.hostname === 'localhost' || /^127\./.test(parsed.hostname) || parsed.hostname.endsWith('.local');

    const agentOptions: AgentOptions = (isLocalhost && isHttps)
      ? { rejectUnauthorized: false }
      : {};

    const options: any = {
      hostname: parsed.hostname,
      port: parsed.port || (isHttps ? 443 : 80),
      path: parsed.pathname + parsed.search,
      method: 'GET',
      headers,
      timeout: 10000,
      ...(isHttps ? { agent: new https.Agent(agentOptions) } : {}),
    };

    const req = lib.request(options, (res) => {
      const status = res.statusCode ?? 0;
      if ([301, 302, 307, 308].includes(status) && res.headers.location && redirects < 5) {
        res.resume();
        const location = new URL(res.headers.location, urlStr).toString();
        fetchJson(location, headers, redirects + 1).then(resolve).catch(reject);
        return;
      }
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        let body: any = {};
        try { body = JSON.parse(data); } catch { body = {}; }
        resolve({ status, body });
      });
    });

    req.on('timeout', () => { req.destroy(); reject(new Error('Request timed out')); });
    req.on('error', reject);
    req.end();
  });
}

export const testLoyverseConnection = async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const brand = await Brand.findByPk(brandId as string);
    if (!brand) return res.status(404).json({ error: 'Brand not found' });

    const apiKey = req.body.loyverse_api_key ?? brand.loyverse_api_key;

    if (!apiKey) {
      return res.status(400).json({ success: false, message: 'No Loyverse API token configured.' });
    }

    // GET /v1.0/merchant returns the authenticated merchant – lightest single-object endpoint.
    const result = await fetchJson('https://api.loyverse.com/v1.0/merchant', {
      'Authorization': `Bearer ${apiKey}`,
      'Accept': 'application/json',
    });

    if (result.status === 200 && result.body?.id) {
      const name = result.body.name || result.body.business_name || '';

      // Auto-detect store_id: fetch stores and save if the merchant has exactly one store
      // (or if no store_id is saved yet). This avoids requiring manual configuration for
      // the common case of a single-location Loyverse account.
      try {
        if (!brand.loyverse_store_id) {
          const storesResult = await fetchJson('https://api.loyverse.com/v1.0/stores', {
            'Authorization': `Bearer ${apiKey}`,
            'Accept': 'application/json',
          });
          const stores: any[] = storesResult.body?.stores ?? [];
          if (stores.length === 1) {
            await brand.update({ loyverse_store_id: stores[0].id } as any);
          }
          // If multiple stores exist, the user must choose one — surfaced in admin > integrations
        }
      } catch {
        // Non-fatal: store_id auto-detection failure should not block connection test
      }

      // If Loyverse is enabled, verify the webhooks are still active on the store.
      // Re-register them if missing or inactive.
      let webhookStatus: 'active' | 'reregistered' | 'failed' | 'not_configured' = 'not_configured';
      if ((brand as any).loyverse_enabled) {
        const existingWebhookId: string | null = (brand as any).loyverse_webhook_id ?? null;
        let needsReregister = !existingWebhookId;

        if (existingWebhookId) {
          // Check each stored webhook ID (comma-separated) for active status
          const ids = existingWebhookId.split(',').map((s: string) => s.trim()).filter(Boolean);
          let allActive = ids.length > 0;
          for (const wid of ids) {
            try {
              const whResult = await fetchJson(`https://api.loyverse.com/v1.0/webhooks/${wid}`, {
                'Authorization': `Bearer ${apiKey}`,
                'Accept': 'application/json',
              });
              if (whResult.status === 404 || whResult.body?.status !== 'ENABLED') {
                allActive = false;
                break;
              }
            } catch {
              allActive = false;
              break;
            }
          }
          if (allActive) {
            webhookStatus = 'active';
          } else {
            needsReregister = true;
          }
        }

        if (needsReregister) {
          try {
            await registerLoyverseWebhookForBrand(brand);
            webhookStatus = 'reregistered';
          } catch {
            webhookStatus = 'failed';
          }
        }
      }

      return res.json({
        success: true,
        message: `Connected to Loyverse${name ? ` as "${name}"` : ''}.`,
        store_id: (brand as any).loyverse_store_id ?? null,
        webhook_status: webhookStatus,
      });
    } else if (result.status === 401) {
      return res.json({ success: false, message: 'Loyverse rejected the token. Check your API token in the Loyverse dashboard under Settings → Access Tokens.' });
    } else if (result.status === 429) {
      return res.json({ success: false, message: 'Loyverse rate limit reached. Try again in a moment.' });
    } else {
      return res.json({ success: false, message: `Loyverse returned an unexpected response (HTTP ${result.status}).` });
    }
  } catch (err: any) {
    const isTimeout = err?.message?.includes('timed out');
    return res.json({ success: false, message: isTimeout ? 'Connection to Loyverse timed out.' : 'Could not reach Loyverse. Check your server\'s internet connection.' });
  }
};

export const testWoocommerceConnection = async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const brand = await Brand.findByPk(brandId as string);
    if (!brand) return res.status(404).json({ error: 'Brand not found' });

    const storeUrlRaw = req.body.woocommerce_url ?? brand.woocommerce_url;
    const consumerKey = req.body.woocommerce_consumer_key ?? brand.woocommerce_consumer_key;
    const consumerSecret = req.body.woocommerce_consumer_secret ?? brand.woocommerce_consumer_secret;

    if (!storeUrlRaw || !consumerKey || !consumerSecret) {
      return res.status(400).json({ success: false, message: 'WooCommerce store URL, consumer key, and consumer secret are all required.' });
    }

    // Normalise URL: strip trailing slash, ensure it starts with https
    let storeUrl = storeUrlRaw.trim().replace(/\/$/, '');
    if (!storeUrl.startsWith('http://') && !storeUrl.startsWith('https://')) {
      storeUrl = `https://${storeUrl}`;
    }

    // GET /wp-json/wc/v3/system_status requires auth and proves both connectivity + credentials.
    // Over HTTP, Apache/nginx often strips the Authorization header before it reaches PHP,
    // so fall back to query-string auth which always works regardless of protocol.
    const isHttp = storeUrl.startsWith('http://');
    const authQuery = isHttp
      ? `?consumer_key=${encodeURIComponent(consumerKey)}&consumer_secret=${encodeURIComponent(consumerSecret)}`
      : '';
    const encoded = Buffer.from(`${consumerKey}:${consumerSecret}`).toString('base64');
    const result = await fetchJson(`${storeUrl}/wp-json/wc/v3/system_status${authQuery}`, {
      ...(isHttp ? {} : { 'Authorization': `Basic ${encoded}` }),
      'Accept': 'application/json',
      'User-Agent': 'Mozilla/5.0',
    });

    if (result.status === 200 && result.body?.environment) {
      const wpVersion = result.body.environment?.wp_version;
      const wcVersion = result.body.environment?.wc_version;
      const versionStr = wpVersion && wcVersion ? ` (WP ${wpVersion}, WooCommerce ${wcVersion})` : '';

      // If WooCommerce is enabled, verify the webhook is still active on the store.
      // Re-register it if it's missing or inactive.
      let webhookStatus: 'active' | 'reregistered' | 'failed' | 'not_configured' = 'not_configured';
      if ((brand as any).woocommerce_enabled) {
        const webhookId = (brand as any).woocommerce_webhook_id;
        const encoded = Buffer.from(`${consumerKey}:${consumerSecret}`).toString('base64');
        let needsReregister = !webhookId;

        if (webhookId) {
          const whResult = await fetchJson(
            `${storeUrl}/wp-json/wc/v3/webhooks/${webhookId}`,
            { 'Authorization': `Basic ${encoded}`, 'Accept': 'application/json', 'User-Agent': 'Mozilla/5.0' },
          );
          if (whResult.status === 404 || whResult.body?.status !== 'active') {
            needsReregister = true;
          } else {
            webhookStatus = 'active';
          }
        }

        if (needsReregister) {
          try {
            await registerWebhookForBrand(brand);
            webhookStatus = 'reregistered';
          } catch {
            webhookStatus = 'failed';
          }
        }
      }

      return res.json({ success: true, message: `Connected to WooCommerce store successfully${versionStr}.`, webhook_status: webhookStatus });
    } else if (result.status === 401) {
      return res.json({ success: false, message: 'WooCommerce rejected the credentials. Verify your consumer key and secret, and ensure the API user has Administrator role.' });
    } else if (result.status === 403) {
      return res.json({ success: false, message: 'WooCommerce denied access. The API user may lack the required permissions (Administrator role needed).' });
    } else if (result.status === 404) {
      return res.json({ success: false, message: 'WooCommerce REST API not found. Verify the store URL is correct and WooCommerce is installed.' });
    } else {
      return res.json({ success: false, message: `WooCommerce returned an unexpected response (HTTP ${result.status}).` });
    }
  } catch (err: any) {
    const isTimeout = err?.message?.includes('timed out');
    if (isTimeout) return res.json({ success: false, message: 'Connection to the WooCommerce store timed out.' });
    const isUnreachable = err?.code === 'ECONNREFUSED' || err?.code === 'ENOTFOUND';
    if (isUnreachable) return res.json({ success: false, message: 'Could not reach the WooCommerce store. Check the store URL is correct and the site is online.' });
    return res.json({ success: false, message: 'Could not connect to WooCommerce. Check the store URL.' });
  }
};
