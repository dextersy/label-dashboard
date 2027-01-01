# Product Sync Architecture

> **MANDATORY READ** before any product sync change (new field, new platform, webhook, conflict checker modification).

## Controllers

| Controller | File | Purpose |
|---|---|---|
| Sync | `woocommerceSyncController.ts` / `loyverseSyncController.ts` / `lazadaSyncController.ts` | User-initiated preview + execute |
| Conflict checker | `productSyncCheckerController.ts` | Lambda job — monitors all brands, sends email alerts |
| Webhooks | `woocommerceWebhookController.ts` / `loyverseWebhookController.ts` / `lazadaWebhookController.ts` | Inbound events |

**Critical**: `productSyncCheckerController.ts` does NOT share `computeProductFieldSummary` with sync controllers. **Any new sync field must be added to both independently.**

**Conflict checker rules**:
- Never skip silently. Anything that could not be checked goes in `PlatformCheckResult.error`, and the Lambda emails admins for errors as well as conflicts.
- A product's sync location is its own, or else the brand's default location. Never treat a null location as "stock not synced".
- Loyverse variants are identified by `variant_id`, not `id`. Stock is read in bulk from `/inventory` and filtered by store in our code.

**No auto-delete of channel items/variants**: Never auto-delete products or variants from external channels. Surface a clear error telling the user what to fix manually. Only permitted auto-deletes: (1) `delete_from_channel: true` in request body, (2) `wcIsSingleNoAttrVariant` stub (WC data-corruption artifact on new variable products).

## Sync Flow

**Phase 1 — Preview** (`getXxxSyncPreview`):
1. Fetch dashboard products/categories from DB
2. Fetch external via paginated HTTP (WC: 100/page; Loyverse: 250/page, cursor-based)
3. Load `SyncIgnoreExternal` records
4. 3-pass match: `external_id` → exact SKU → fuzzy name (Levenshtein)
5. `computeProductFieldSummary(dp, externalProduct)` → `FieldSummary` per pair
6. Variant-level preview (mandatory): WC — fetch variations per variable product in parallel, merge `computeVariantFillsWc()`. Loyverse — handled inside `computeProductFieldSummary` (filter stubs with no `option1_value`).
7. Return: `matched[]`, `only_on_dashboard[]`, `only_on_external[]`, `warnings[]`

**Phase 2 — Execute** (`executeXxxSync`):
1. Sync categories first
2. Per matched pair: GET current external state → apply field changes in `sequelize.transaction()` → dashboard wins on conflict → sync variants → PUT if changed
3. Import `only_on_external` → create dashboard products
4. Push `only_on_dashboard` → POST to external, store ID
5. Create/delete `SyncIgnoreExternal` records
6. Return summary counts + per-item errors

**FieldSummary shape**:
```typescript
interface FieldSummary {
  conflicts: string[];          // Both sides differ (non-empty)
  fills_to_dashboard: string[]; // External has data, dashboard empty
  fills_to_wc: string[];        // Dashboard has data, external empty
  // (or fills_to_loyverse)
}
```
In-sync = all three arrays empty. UI uses `isMatchInSync(fieldSummary)` in `merch-integrations.component.ts`.

## Platform Differences

| Concern | WooCommerce | Loyverse |
|---|---|---|
| Auth | OAuth 1.0a or Basic Auth | Bearer token |
| Pagination | 2,000 products total | 2,500 items total |
| Variants | `variations[]` with `attributes[]` | `variants[]` with `option1/2/3_value` |
| Description | HTML | Plain text only |
| Images | `src` URL or `woocommerce_image_id` | Primary image URL (public S3 only) |
| Inventory | Per-variation or product-level | Per-store per-variant (`stores[]`) |
| Categories | `categories[]` array by WC ID | Single `category_id` UUID |
| Platform fields | `shipping_class`, `tags` (JSON), `original_price` | `track_stock` (item-level) |
| Stub quirk | 1 no-attribute variation on new variable products — DELETE before sync | Default stub variant — exclude; replace with real variants |

**Description normalization**: Dashboard stores Quill HTML. Push to WC = raw HTML. Push to Loyverse = strip to plain text. Compare WC: use `normalizeWcDescription()` (strip tags → decode entities → trim → collapse whitespace). Never compare raw HTML strings.

**Loyverse-specific**:
- `track_stock` is item-level. `sanitizeLoyVariant()` reads from `loyChanges.track_stock ?? existingLoyVariants[0]?.track_stock ?? true`. When false, strip `purchase_cost` from every variant and `low_stock` from every store entry.
- **Never send `variants: []`** — Loyverse rejects it. Fall back to `existingLoyVariants.map(sanitizeLoyVariant)`.
- Always call `deduplicateVariantSkus()` on final variants array.
- Always set `option1_name` when any variant has `option1_value`.
- **Full-replace rule**: Loyverse `/items` POST is full-replace. After per-product transaction block, always fill `track_stock`, `category_id`, `description`, `reference_id` from `loyItem` when `=== undefined`. Any new field must have a fallback-from-loyItem block or it will silently clear on every sync that doesn't touch it.

**WooCommerce pricing**:
- Simple products: always send `sale_price: ''` unless `woocommerce_original_price` is set.
- With `woocommerce_original_price`: `regular_price` = original, `sale_price` = product price.
- Use `buildVariantPricePayload(variant, product)` for all variant price payloads (3 call sites in `woocommerceSyncController.ts`).
- WC returns `sale_price: ""` for scheduled sales — causes persistent `fills_to_wc` on `original_price`. Expected WC behavior, no workaround.
- WC tags: stored as JSON string in `product.woocommerce_tags`. Always call `parseTags()` when reading from `getProduct`.

## Lazada

Follows the same preview → execute flow, with these differences:

- **Code layout**: `utils/lazadaClient.ts` (signing, tokens, HTTP) and `utils/lazadaSync.ts` (create/update/stock pushes) are shared by the sync controller, webhook, conflict checker and automatic pushes. Never call Lazada or refresh a token anywhere else: a refresh replaces the stored tokens, so copies would race.
- **Errors arrive with HTTP 200**: check the body's `code` (`lazadaRequest` throws). `fetchAllLazadaItems` throws rather than returning a partial list, which would make listed products look unlisted.
- **IDs are strings** (`lazada_id`, `lazada_sku_id`): they can exceed JS safe integers, and Postgres returns BIGINT as a string anyway.
- **Auth**: OAuth per brand. The brand is carried in a signed `state`; never infer it in the callback. Connecting a different shop clears all product links. Register `${SERVER_URL}/api/lazada-auth/callback` in the Lazada app console.
- **Webhook**: Lazada has no registration API. The seller pastes `${SERVER_URL}/api/public/webhook/lazada/:brandId` into the app console and enables Trade Order messages. The handler reconciles from the order's current items (one row per unit), so repeats and out-of-order messages are safe. Other message types are ignored.
- **Pushes send the full current state** via `syncLazadaListing`. Automatic pushes pass `fillDashboard: false` so they can't refill a field the user just cleared.
- **Creating a listing** needs a category, SKU, price, description, weight, package dimensions, a public photo and inventory tracking (`getLazadaListingBlockers`).
- **Known limits**: products with variants can be linked by Seller SKU but not created; Lazada-only listings aren't imported; deleting a dashboard variant leaves its Lazada SKU live (remove it in Seller Center); photos are only sent on creation; no ignore list; categories aren't synced.

## Product Limit Locking and Lazada

Lazada follows the locked-product rules in `PLAN_LIMITS.md`: locked products are left out of the preview and Sync Now, settings and push routes use the `productLock` middleware (turning sync off stays allowed), order webhooks still adjust stock and `pushMissedStock` sends it after unlock, and deleting a product clears its Lazada link.

## Product Images in Sync

- `ProductImage.is_primary` — partial unique index `UNIQUE (product_id) WHERE is_primary = true`.
- **Always include `is_primary`** in attribute lists — omitting silently drops the flag.
- **Limit-1 queries** must order by `[['is_primary', 'DESC'], ['sort_order', 'ASC']]`.
- WC payload: sort primary image first (index 0 = featured). Use `woocommerce_image_id` when available.
- Loyverse payload: `is_primary` image first, fall back to first public image. Localhost images silently skipped.
- After WC push: call `syncWcImageIds()` to store returned WC image IDs.
- Thumbnails: `images.find(i => i.is_primary) ?? images[0]`.
- Variant images: `buildVariantImagePayload(image)` in `inventorySync.ts`. Note: `syncVariantsBidirectional` has inline equivalent logic — both must be updated if localhost-filter rule changes.

## Automatic Push Triggers

All pushes are fire-and-forget, best-effort (errors don't fail main response).

| Endpoint | Pushes to | What |
|---|---|---|
| PUT `/products/:id` | WC + Loyverse + Lazada | name, sku, description, price, status (Lazada: full state except SKU, plus weight/dimensions) |
| POST `/products/:id/inventory/adjust` | WC + Loyverse + Lazada | Quantity |
| POST `/products/:id/inventory/transfer` | WC + Loyverse + Lazada | Quantity (source + destination) |
| PUT `/woocommerce-sync/products/:id/settings` | WooCommerce | Full push (sync enabled/advanced settings); inventory only (location/tracking) |
| PUT `/loyverse-sync/products/:id/settings` | Loyverse | Full push (track_inventory/location); images when re-enabled |
| PUT `/lazada-sync/products/:id/settings` | Lazada | Full push when linked and sync is on |
| POST `/products/:id/variants` | WC + Loyverse + Lazada | Full structural push |
| PUT `/products/:id/variants/:vid` | WC + Loyverse + Lazada | Full structural (attrs changed); field-only (sku/price/status) otherwise |
| DELETE `/products/:id/variants/:vid` | WC + Loyverse | Full structural push |
| POST `/webhooks/woocommerce/:brandId` | Loyverse + Lazada | Inventory decrement (skipWooCommerce prevents loop) |
| Locked product unlocks (plan/override change, product deleted) | WC + Loyverse | Stock missed while locked (`pushMissedStock`, driven by `stock_push_pending`) |
| POST `/webhooks/loyverse/:brandId` | WooCommerce + Lazada | Absolute inventory set (skipLoyverse prevents loop) |
| POST `/public/webhook/lazada/:brandId` | WC + Loyverse | Order reconciliation (skipLazada prevents loop) |

Push routing in `pushInventoryToChannels()` (`inventorySync.ts`). Guards: `track_inventory`, `sync_to_woocommerce`/`sync_to_loyverse`/`sync_to_lazada`, `locationId` match, `skipWooCommerce`/`skipLoyverse`/`skipLazada` flags.

Push helpers in `productController.ts` / `productVariantController.ts`:
- `pushProductChangesToWooCommerce/Loyverse(productId, changes)` — field-level
- `pushFullProductToWooCommerce/Loyverse(productId)` — structural (variant changes)
- `pushVariantChangesToWooCommerce/Loyverse(productId, variantId, changes)` — variant-only patch

**Webhooks**: Register via POST to external platform, store HMAC secret. Inbound: verify HMAC-SHA256 → process.

## Sync UI (`merch-integrations.component.ts`)

- In-sync items: excluded from selection Sets in `loadPreview`/`loadLoyversePreview` (not in template/checkbox).
- Select All / Unselect All: filter to syncable only. Denominators use `syncableMatchedCount` getters.
- In-sync rows: `tw-opacity-50`, `cursor: default`, checkbox `disabled`.
- **Auto-collapse**: sections with no syncable items collapse after preview loads.
- **All-in-sync banner**: shown when `hasAnySyncableWork` returns `false`. Exception: "Show ignored items" toggle on → always returns `true` so grid stays visible.

## Checklist: Adding a New Sync Field

**Backend sync controller**:
- [ ] Add field comparison in `computeProductFieldSummary()` via `fieldStatus(dashVal, extVal)`
- [ ] Handle `fill_dashboard`, `fill_wc`/`fill_loyverse`, conflict in `executeXxxSync()`
- [ ] Add to `buildWcProductPayload()` / `buildLoyverseItemPayload()`
- [ ] Store returned external value on dashboard model (transaction)
- [ ] Migration for new DB column
- [ ] Variant-level WC: add to `computeVariantFillsWc()`
- [ ] Variant-level Loyverse: add to variant comparison in `computeProductFieldSummary()` (filter stubs: `loyVariant.option1_value` truthy)
- [ ] Loyverse: add fallback-from-loyItem block after transaction (full-replace rule)

**Conflict checker** (`productSyncCheckerController.ts`):
- [ ] Add same comparison in its own `computeProductFieldSummary()` (not shared!)
- [ ] Include in email conflict table if relevant

**Frontend**:
- [ ] Display in matched-item rows if fills/conflict state
- [ ] Update `isMatchInSync()` if new fills key name

**Per-product settings panel** (if configurable):
- [ ] UI control, `updateProductXxxSettings` handler, lazy fetch if expensive

**New product fields for automatic push**:
- [ ] Add to `wcChanges`/`loyChanges` diff in `updateProduct()` in `productController.ts`
- [ ] Handle in `pushProductChangesToWooCommerce`/`pushProductChangesToLoyverse`
- [ ] Include in `buildWcProductPayload`/`buildLoyverseItemPayload`

## Checklist: Adding a New Sync Platform

1. DB columns on `product`: `external_id`, `sync_to_external`, `external_inventory_location_id`, `ignore_external_sync`
2. Migration for new columns
3. Sync controller (`externalSyncController.ts`): full Preview → Execute flow
4. Routes: preview, sync, settings, match, push, webhook CRUD
5. Webhook controller: register, unregister, status, inbound with HMAC verification
6. Conflict checker: add platform's HTTP helpers + field comparison (do NOT reuse from sync controller)
7. Frontend (`merch-integrations.component.ts`): new platform tab
8. `getUsedS3Urls` in `systemController.ts`: add new S3 image fields
9. Re-enable sync hook: trigger full push (images + fields)
10. Description handling: decide push format (HTML vs plain text) and normalization pipeline
