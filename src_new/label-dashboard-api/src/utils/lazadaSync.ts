/**
 * lazadaSync.ts
 *
 * Outbound product/inventory pushes to Lazada. Used by lazadaSyncController and by the
 * automatic push hooks in productController / productVariantController / inventorySync.
 *
 * Variants: products with variants can be linked to an existing Lazada listing (SKUs are
 * paired by Seller SKU) but not created there — Lazada variations need category-specific
 * sale properties the dashboard has no mapping for.
 */

import { Op } from 'sequelize';
import { Brand, Location, Product, ProductImage, ProductInventory, ProductVariant } from '../models/index';
import { fetchLazadaItem, isLazadaConnected, lazadaRequest } from './lazadaClient';
import { isProductLocked } from './productUtils';

const LAZADA_MAX_IMAGES = 8;
const LAZADA_SKU_BATCH = 20;

/** A problem the user can fix; safe to show as-is. */
export class LazadaSyncError extends Error {}

type XmlNode = string | number | null | undefined | XmlNode[] | { [tag: string]: XmlNode };

/** Minimal XML builder: arrays repeat their tag, empty values are omitted. */
export function toXml(node: XmlNode): string {
  if (node === null || node === undefined) return '';
  if (typeof node !== 'object') {
    return String(node)
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  if (Array.isArray(node)) return node.map(toXml).join('');
  return Object.entries(node).map(([tag, value]) => {
    const values = Array.isArray(value) ? value : [value];
    return values
      .filter((v) => v !== null && v !== undefined && v !== '')
      .map((v) => `<${tag}>${toXml(v)}</${tag}>`)
      .join('');
  }).join('');
}

function postPayload(brandId: number, apiPath: string, request: XmlNode): Promise<any> {
  return lazadaRequest(brandId, 'POST', apiPath, { payload: toXml({ Request: request }) });
}

// ---------------------------------------------------------------------------
// Inventory lookups
// ---------------------------------------------------------------------------

export async function resolveLazadaLocationId(product: any): Promise<number | null> {
  if (product.lazada_inventory_location_id != null) return product.lazada_inventory_location_id;
  const location = await Location.findOne({ where: { brand_id: product.brand_id, is_default: true } });
  return location ? (location as any).id : null;
}

async function getQuantity(productId: number, locationId: number, variantId: number | null): Promise<number> {
  const row = await ProductInventory.findOne({
    where: { product_id: productId, location_id: locationId, variant_id: variantId } as any,
  });
  return (row as any)?.quantity ?? 0;
}

// ---------------------------------------------------------------------------
// Payload pieces
// ---------------------------------------------------------------------------

function isPublicImage(path: string | null | undefined): boolean {
  return !!path && /^https?:\/\//.test(path) && !/localhost|127\.0\.0\.1/.test(path);
}

function packageFields(product: any): Record<string, XmlNode> {
  return {
    package_weight: product.weight,
    package_length: product.package_length,
    package_width: product.package_width,
    package_height: product.package_height,
  };
}

function preorderAttributes(product: any): Record<string, XmlNode> {
  return product.lazada_is_preorder
    ? { preorder_enable: 'Yes', preorder_days: product.lazada_days_to_ship }
    : { preorder_enable: 'No' };
}

/** What is stopping a product from being listed as a new item. `product.images` must be loaded. */
export function getLazadaListingBlockers(product: any): string[] {
  if (product.has_variants) {
    return ['products with variants must be created in Lazada Seller Center first, then linked by SKU'];
  }
  const blockers: string[] = [];
  if (!product.lazada_category_id) blockers.push('choose a Lazada category in the product\'s Integrations tab');
  if (!product.sku) blockers.push('add a SKU');
  if (!(Number(product.price) > 0)) blockers.push('set a price');
  if (!product.description) blockers.push('add a description');
  if (!(Number(product.weight) > 0)) blockers.push('set the weight');
  if (![product.package_length, product.package_width, product.package_height].every((v) => Number(v) > 0)) {
    blockers.push('set the package dimensions');
  }
  if (!(product.images ?? []).some((i: any) => isPublicImage(i.path))) blockers.push('add a photo');
  if (!product.track_inventory) blockers.push('turn on inventory tracking');
  return blockers;
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

/** Create a new listing for a simple product, then link the product to it. */
export async function createLazadaListing(product: any): Promise<string> {
  const images: any[] = await ProductImage.findAll({
    where: { product_id: product.id },
    order: [['is_primary', 'DESC'], ['sort_order', 'ASC']],
  });
  const blockers = getLazadaListingBlockers({ ...product.toJSON(), images });
  if (blockers.length > 0) throw new LazadaSyncError(`Not ready to list: ${blockers.join('; ')}.`);

  const locationId = await resolveLazadaLocationId(product);
  if (locationId == null) throw new LazadaSyncError('No inventory location is set and the brand has no default location.');
  const quantity = await getQuantity(product.id, locationId, null);

  // Lazada only accepts images hosted on its own servers.
  const imageUrls: string[] = [];
  for (const image of images.filter((i) => isPublicImage(i.path)).slice(0, LAZADA_MAX_IMAGES)) {
    const body = await postPayload(product.brand_id, '/image/migrate', { Image: { Url: image.path } });
    if (body.data?.image?.url) imageUrls.push(body.data.image.url);
  }
  if (imageUrls.length === 0) throw new LazadaSyncError('Lazada did not accept any of the product photos.');

  const body = await postPayload(product.brand_id, '/product/create', {
    Product: {
      PrimaryCategory: product.lazada_category_id,
      Images: { Image: imageUrls },
      Attributes: {
        name: product.name,
        description: product.description,
        brand: 'No Brand',
        ...(product.lazada_is_preorder ? preorderAttributes(product) : {}),
      },
      Skus: {
        Sku: [{ SellerSku: product.sku, quantity, price: product.price, ...packageFields(product) }],
      },
    },
  });

  const itemId = body.data?.item_id;
  if (!itemId) throw new LazadaSyncError('Lazada accepted the listing but did not return its ID. Use Sync Now to link it.');
  const skuId = body.data.sku_list?.[0]?.sku_id;
  await product.update({
    lazada_id: String(itemId),
    lazada_sku_id: skuId != null ? String(skuId) : null,
    sync_to_lazada: true,
  });
  return String(itemId);
}

// ---------------------------------------------------------------------------
// Update
// ---------------------------------------------------------------------------

interface SkuLink { sku: any; variant: any | null }

/** Pair Lazada SKUs with the product (simple) or its variants (stored ID first, then Seller SKU). */
export function pairLazadaSkus(product: any, variants: any[], item: any): SkuLink[] {
  const skus: any[] = item.skus ?? [];

  if (!product.has_variants) {
    const sku = skus.find((s) => product.lazada_sku_id && String(s.SkuId) === product.lazada_sku_id)
      ?? skus.find((s) => product.sku && s.SellerSku === product.sku)
      ?? (skus.length === 1 ? skus[0] : null);
    return sku ? [{ sku, variant: null }] : [];
  }

  const links: SkuLink[] = [];
  const used = new Set<string>();
  const link = (matches: (variant: any, sku: any) => boolean) => {
    for (const variant of variants) {
      if (links.some((l) => l.variant.id === variant.id)) continue;
      const sku = skus.find((s) => !used.has(String(s.SkuId)) && matches(variant, s));
      if (!sku) continue;
      used.add(String(sku.SkuId));
      links.push({ sku, variant });
    }
  };
  link((v, s) => !!v.lazada_sku_id && String(s.SkuId) === v.lazada_sku_id);
  link((v, s) => !!v.sku && s.SellerSku === v.sku);
  return links;
}

function effectivePrice(product: any, variant: any | null): any {
  return variant?.price_override ?? product.price;
}

async function pushStock(brandId: number, itemId: string, stock: Array<{ skuId: string; quantity: number }>): Promise<void> {
  for (let i = 0; i < stock.length; i += LAZADA_SKU_BATCH) {
    await postPayload(brandId, '/product/stock/sellable/update', {
      Product: {
        Skus: {
          Sku: stock.slice(i, i + LAZADA_SKU_BATCH).map((s) => ({
            ItemId: itemId, SkuId: s.skuId, SellableQuantity: Math.max(0, s.quantity),
          })),
        },
      },
    });
  }
}

/**
 * Link a product to an existing listing and make the listing match the dashboard:
 * empty dashboard fields are filled from Lazada first (user-initiated syncs only, so an
 * automatic push can't undo a field the user just cleared), then the dashboard wins.
 *
 * Photos are only sent when a listing is created, and an existing Seller SKU is never
 * renamed, since sellers' other tools may key on it.
 */
export async function syncLazadaListing(
  product: any,
  itemId: string,
  { fillDashboard = true }: { fillDashboard?: boolean } = {},
): Promise<void> {
  const brandId: number = product.brand_id;

  const alreadyLinked = await Product.findOne({
    where: { brand_id: brandId, lazada_id: itemId, id: { [Op.ne]: product.id } } as any,
    attributes: ['name'],
  });
  if (alreadyLinked) throw new LazadaSyncError(`That Lazada listing is already linked to "${alreadyLinked.name}".`);

  const item = await fetchLazadaItem(brandId, itemId);
  const variants: any[] = product.has_variants
    ? await ProductVariant.findAll({ where: { product_id: product.id } })
    : [];
  const links = pairLazadaSkus(product, variants, item);
  if (links.length === 0) {
    throw new LazadaSyncError('No SKU on the Lazada listing matches this product. Make the Seller SKUs match and try again.');
  }

  const firstSku = links[0].sku;
  const updates: Record<string, any> = { lazada_id: itemId, sync_to_lazada: true };
  const fill = (field: string, value: any) => {
    if (!fillDashboard) return;
    const empty = product[field] == null || product[field] === '';
    if (empty && value != null && value !== '' && Number(value) !== 0) updates[field] = value;
  };
  fill('description', item.attributes?.description);
  fill('weight', firstSku.package_weight);
  fill('package_length', firstSku.package_length);
  fill('package_width', firstSku.package_width);
  fill('package_height', firstSku.package_height);
  fill('lazada_category_id', item.primary_category != null ? String(item.primary_category) : null);
  if (!product.has_variants) {
    fill('sku', firstSku.SellerSku);
    fill('price', firstSku.price);
    updates.lazada_sku_id = String(firstSku.SkuId);
  }
  await product.update(updates);
  for (const { sku, variant } of links) {
    if (variant && variant.lazada_sku_id !== String(sku.SkuId)) {
      await variant.update({ lazada_sku_id: String(sku.SkuId) });
    }
  }

  await postPayload(brandId, '/product/update', {
    Product: {
      ItemId: itemId,
      Attributes: { name: product.name, description: product.description, ...preorderAttributes(product) },
      Skus: {
        Sku: links.map(({ sku, variant }) => ({
          SkuId: sku.SkuId,
          SellerSku: sku.SellerSku,
          Status: product.status === 'active' && (!variant || variant.status === 'active') ? 'active' : 'inactive',
          ...packageFields(product),
        })),
      },
    },
  });

  const priced = links.filter(({ variant }) => Number(effectivePrice(product, variant)) > 0);
  for (let i = 0; i < priced.length; i += LAZADA_SKU_BATCH) {
    await postPayload(brandId, '/product/price_quantity/update', {
      Product: {
        Skus: {
          Sku: priced.slice(i, i + LAZADA_SKU_BATCH).map(({ sku, variant }) => ({
            ItemId: itemId, SkuId: sku.SkuId, SellerSku: sku.SellerSku, Price: effectivePrice(product, variant),
          })),
        },
      },
    });
  }

  if (product.track_inventory) {
    const locationId = await resolveLazadaLocationId(product);
    if (locationId != null) {
      const stock = await Promise.all(links.map(async ({ sku, variant }) => ({
        skuId: String(sku.SkuId),
        quantity: await getQuantity(product.id, locationId, variant?.id ?? null),
      })));
      await pushStock(brandId, itemId, stock);
    }
  }
}

/** Remove a listing from Lazada. Throws if Lazada refuses. */
export async function removeLazadaListing(brandId: number, itemId: string): Promise<void> {
  const item = await fetchLazadaItem(brandId, itemId);
  const sellerSkus = (item.skus ?? []).map((s: any) => s.SellerSku).filter(Boolean);
  if (sellerSkus.length === 0) throw new LazadaSyncError('The Lazada listing has no Seller SKUs, so it must be deleted in Seller Center.');
  await lazadaRequest(brandId, 'POST', '/product/remove', { seller_sku_list: JSON.stringify(sellerSkus) });
}

// ---------------------------------------------------------------------------
// Automatic pushes (best-effort: never throw)
// ---------------------------------------------------------------------------

/** Push the product's current state to its linked listing, if sync is on. */
export async function pushProductToLinkedLazadaListing(productId: number): Promise<void> {
  try {
    const product: any = await Product.findByPk(productId);
    if (!product?.sync_to_lazada || !product.lazada_id) return;
    if (await isProductLocked(productId, product.brand_id)) return;
    if (!isLazadaConnected(await Brand.findByPk(product.brand_id))) return;
    await syncLazadaListing(product, product.lazada_id, { fillDashboard: false });
  } catch (err: any) {
    console.warn(`[lazadaSync] push failed for product ${productId} (non-fatal):`, err?.message);
  }
}

/** Push one stock level. Sync-flag, tracking and location guards live in pushInventoryToChannels. */
export async function pushInventoryToLazada(product: any, variantId: number | null, quantity: number): Promise<void> {
  if (!product.lazada_id || !isLazadaConnected(await Brand.findByPk(product.brand_id))) return;

  let skuId: string | null | undefined;
  if (product.has_variants) {
    const variant = variantId != null ? await ProductVariant.findByPk(variantId) : null;
    skuId = (variant as any)?.lazada_sku_id;
  } else {
    skuId = product.lazada_sku_id;
  }
  if (!skuId) {
    console.warn(`[lazadaSync] product ${product.id} variant ${variantId ?? '-'} has no linked Lazada SKU, skipping stock push`);
    return;
  }
  await pushStock(product.brand_id, product.lazada_id, [{ skuId, quantity }]);
}
