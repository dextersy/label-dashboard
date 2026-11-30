/**
 * inventorySync.ts
 *
 * Pushes inventory counts to all configured external channels for a product.
 * Currently supports WooCommerce; designed to be extended for future channels
 * (Loyverse, Shopify, etc.) without touching callers.
 */
import https from 'https';
import http from 'http';
import { URL } from 'url';
import Product from '../models/Product';
import ProductVariant from '../models/ProductVariant';
import Brand from '../models/Brand';
import Location from '../models/Location';

// ---------------------------------------------------------------------------
// Internal WC REST helper (intentionally minimal — no imports from the sync
// controller to keep this utility self-contained and testable in isolation)
// ---------------------------------------------------------------------------

function wcPut(urlStr: string, key: string, secret: string, body: object): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    // Over plain HTTP, the Authorization header is often stripped by nginx/Apache
    // before reaching PHP. Use query-string auth instead, which always works.
    const isHttp = urlStr.startsWith('http://');
    let resolvedUrl = urlStr;
    const extraHeaders: Record<string, string> = {};
    if (isHttp) {
      const sep = urlStr.includes('?') ? '&' : '?';
      resolvedUrl = `${urlStr}${sep}consumer_key=${encodeURIComponent(key)}&consumer_secret=${encodeURIComponent(secret)}`;
    } else {
      extraHeaders['Authorization'] = `Basic ${Buffer.from(`${key}:${secret}`).toString('base64')}`;
    }

    const parsed = new URL(resolvedUrl);
    const bodyStr = JSON.stringify(body);
    const isHttps = parsed.protocol === 'https:';
    const transport = isHttps ? https : http;
    const isLocalDev = parsed.hostname === 'localhost'
      || /^127\./.test(parsed.hostname)
      || parsed.hostname.endsWith('.local');
    const options: any = {
      hostname: parsed.hostname,
      port: parsed.port || (isHttps ? 443 : 80),
      path: parsed.pathname + parsed.search,
      method: 'PUT' as const,
      headers: {
        ...extraHeaders,
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(bodyStr),
      },
      timeout: 15000,
      ...(isHttps && isLocalDev ? { rejectUnauthorized: false } : {}),
    };

    const req = transport.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        let parsed: any = {};
        try { parsed = JSON.parse(data); } catch { parsed = {}; }
        resolve({ status: res.statusCode ?? 0, body: parsed });
      });
    });

    req.on('timeout', () => { req.destroy(); reject(new Error('WC PUT timed out')); });
    req.on('error', reject);
    req.write(bodyStr);
    req.end();
  });
}


// ---------------------------------------------------------------------------
// Channel push helpers
// ---------------------------------------------------------------------------

/**
 * Push the new quantity for a product (or variant) to WooCommerce.
 * No-op if the brand has WooCommerce disabled or the product is not synced.
 */
async function pushToWooCommerce(
  product: InstanceType<typeof Product>,
  variantId: number | null,
  quantity: number,
): Promise<void> {
  const wcProductId = (product as any).woocommerce_id;
  if (!wcProductId) {
    console.log(`[inventorySync] product ${(product as any).id} has no woocommerce_id, skipping WC push`);
    return;
  }

  const brand = await Brand.findByPk((product as any).brand_id);
  if (!brand) {
    console.warn(`[inventorySync] brand ${(product as any).brand_id} not found, skipping WC push`);
    return;
  }
  if (!(brand as any).woocommerce_enabled) {
    console.log(`[inventorySync] brand ${(brand as any).id} woocommerce_enabled=false, skipping WC push`);
    return;
  }

  const wcUrl: string | undefined = (brand as any).woocommerce_url;
  const wcKey: string | undefined = (brand as any).woocommerce_consumer_key;
  const wcSecret: string | undefined = (brand as any).woocommerce_consumer_secret;
  if (!wcUrl || !wcKey || !wcSecret) {
    console.warn(`[inventorySync] brand ${(brand as any).id} missing WC credentials (url=${!!wcUrl} key=${!!wcKey} secret=${!!wcSecret}), skipping`);
    return;
  }

  const payload = { stock_quantity: quantity, manage_stock: true };

  if (variantId !== null) {
    // Push to the specific variation
    const variant = await ProductVariant.findOne({
      where: { id: variantId, product_id: (product as any).id },
    });
    const wcVariantId = variant ? (variant as any).woocommerce_id : null;
    if (!wcVariantId) {
      console.warn(`[inventorySync] variant ${variantId} has no woocommerce_id, skipping WC push`);
      return;
    }

    const url = `${wcUrl}/wp-json/wc/v3/products/${wcProductId}/variations/${wcVariantId}`;
    console.log(`[inventorySync] PUT variation ${url} qty=${quantity}`);
    const result = await wcPut(url, wcKey, wcSecret, payload);
    if (result.status < 200 || result.status >= 300) {
      console.warn(`[inventorySync] WC variation PUT failed (${result.status}):`, result.body);
    } else {
      console.log(`[inventorySync] WC variation PUT ok (${result.status})`);
    }
  } else {
    // Push to the main product
    const url = `${wcUrl}/wp-json/wc/v3/products/${wcProductId}`;
    console.log(`[inventorySync] PUT product ${url} qty=${quantity}`);
    const result = await wcPut(url, wcKey, wcSecret, payload);
    if (result.status < 200 || result.status >= 300) {
      console.warn(`[inventorySync] WC product PUT failed (${result.status}):`, result.body);
    } else {
      console.log(`[inventorySync] WC product PUT ok (${result.status})`);
    }
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export interface PushOptions {
  /** When true, skip WooCommerce push (use when change originated from WC to avoid loops) */
  skipWooCommerce?: boolean;
}

/**
 * Push the new inventory quantity for a product+location+variant to all
 * configured external channels.
 *
 * Only pushes if:
 *   - `product.sync_inventory` is true
 *   - The affected `locationId` matches `product.woocommerce_inventory_location_id`
 *
 * Future channels (Loyverse, Shopify, …) should be added here as additional
 * `if (!opts.skipLoyverse) { await pushToLoyverse(...) }` blocks.
 */
export async function pushInventoryToChannels(
  productId: number,
  locationId: number,
  variantId: number | null,
  newQuantity: number,
  opts: PushOptions = {},
): Promise<void> {
  try {
    console.log(`[inventorySync] push triggered — productId=${productId} locationId=${locationId} variantId=${variantId} qty=${newQuantity}`);

    const product = await Product.findByPk(productId);
    if (!product) {
      console.warn(`[inventorySync] product ${productId} not found, skipping`);
      return;
    }

    if (!(product as any).sync_inventory_to_woocommerce) {
      console.log(`[inventorySync] product ${productId} sync_inventory_to_woocommerce=false, skipping`);
      return;
    }

    let syncLocationId = (product as any).woocommerce_inventory_location_id;
    if (syncLocationId === null || syncLocationId === undefined) {
      // null means "use the brand's default location"
      const defaultLocation = await Location.findOne({
        where: { brand_id: (product as any).brand_id, is_default: true },
      });
      if (!defaultLocation) {
        console.warn(`[inventorySync] product ${productId} has no woocommerce_inventory_location_id and brand has no default location, skipping`);
        return;
      }
      syncLocationId = (defaultLocation as any).id;
      console.log(`[inventorySync] product ${productId} using default location ${syncLocationId}`);
    }
    if (syncLocationId !== locationId) {
      console.log(`[inventorySync] product ${productId} location mismatch — syncLocationId=${syncLocationId} (${typeof syncLocationId}) vs locationId=${locationId} (${typeof locationId}), skipping`);
      return;
    }

    if (!opts.skipWooCommerce) {
      await pushToWooCommerce(product, variantId, newQuantity);
    }

    // Future channels (each guarded by its own product flag, e.g. sync_inventory_to_loyverse):
    // if (!opts.skipLoyverse && (product as any).sync_inventory_to_loyverse) { await pushToLoyverse(product, variantId, newQuantity); }
  } catch (err) {
    // Channel pushes are best-effort — log but do not propagate errors to callers
    console.error('[inventorySync] pushInventoryToChannels error:', err);
  }
}
