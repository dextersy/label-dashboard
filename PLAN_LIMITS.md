# Plan & Subscription Limits

> Read this before adding a new plan limit field.

## Overview

Each brand subscribes to a **Plan**. Plans have nullable integer limits (null = unlimited).
Per-brand overrides are stored in **BrandPlan** and win over the plan default when non-null.

```
plan.limit_X          → plan default  (null = unlimited)
brand_plan.override_limit_X → brand override (null = "use plan default")
resolveEffectiveLimits(plan, brandPlan) → effective limit used for enforcement
```

---

## Data Model

### `plan` table (`src_new/label-dashboard-api/src/models/Plan.ts`)

| Column | Type | Purpose |
|---|---|---|
| `limit_artists` | INT nullable | Max artists per brand |
| `limit_releases` | INT nullable | Max releases per brand, across all artists (see "Ordering for lock selection"). Replaces `limit_releases_per_artist`, whose column still exists but is unused |
| `limit_press_campaigns_per_month` | INT nullable | Monthly press campaign cap |
| `limit_sync_pitches_per_month` | INT nullable | Monthly sync pitch cap |
| `limit_storage_gb` | DECIMAL(10,2) nullable | Storage quota in GB |
| `limit_admin_users` | INT nullable | Max admin-role users |
| `limit_merch_products` | INT nullable | Max merch products (deleted/archived ones excluded) |

**Editable via admin**: `PLAN_EDITABLE_FIELDS` array in `subscriptionController.ts` controls which fields `PUT /subscription/plans/:id` accepts. Add new fields there.

### `brand_plan` table (`src_new/label-dashboard-api/src/models/BrandPlan.ts`)

Each plan field has a corresponding `override_limit_*` column. All of them are set per-sublabel in the Assign Plan modal, via `PUT /brands/:brandId/sublabels/:sublabelId/plan` (`assignSublabelPlan`, superadmin only) with a `limit_overrides` object. `null` clears an override; fields left out keep their value. With `overrides_only: true`, only the overrides are saved: PayPal, billing dates and scheduled changes are untouched, and a stale page (plan changed since) gets a 409. Without it the call is a full reassignment, even to the same plan (the modal's "Reassign Plan" button): it reactivates the plan, clears scheduled changes and cancels PayPal. The API reads and writes the columns listed in `LIMIT_OVERRIDE_FIELDS` (`BrandPlan.ts`).

---

## Features

`plan.feature_*` says what a plan includes. `brand.feature_*` is only an override set by the parent label (Toggle Features on its Sublabels page): `true`, `false`, or `null` to follow the plan. Never read `brand.feature_*` directly; use `getEffectiveFeatures(brand)` (`utils/brandFeatures.ts`). The brand-by-domain endpoints return the effective values, and the dashboard reads them only through `BrandService.isFeatureOn()`, where a missing value means off.

- A sublabel can't change its own overrides, or it could give itself features its plan leaves out. Only its parent label or a superadmin can. A label without a parent sets its own, in Settings. So a signup must never create a label without a parent.
- `feature_music_workspace` and `feature_campaigns_workspace` have no toggle: each is on when any of its features is (`WORKSPACE_FEATURES`). As an override, only `false` matters (set at organizer signup), and saving any toggle clears it. A plan without the workspace doesn't include its features.
- Sync licensing also needs the music workspace.
- These features only hide things in the dashboard, except creating sublabels, which the API also checks.
- Turning off events doesn't affect the ticketing app. Non-admins still see the events, fundraisers and press campaigns shared with them, which can be another label's.

---

## Backend Enforcement

### `resolveEffectiveLimits(plan, brandPlan)`
`src_new/label-dashboard-api/src/services/subscriptionService.ts`

Returns the effective limit for each field: brand override wins over plan default; null in both = unlimited.

### `getEffectiveLimitsForBrand(brandId)`
Async wrapper — fetches BrandPlan + Plan for a brand and calls `resolveEffectiveLimits`. Use this in controllers.

### Enforcement pattern (HTTP 402)
```ts
const limits = await getEffectiveLimitsForBrand(brandId);
if (limits.limit_X !== null) {
  const count = await MyModel.count({ where: { brand_id: brandId, /* exclude archived/inactive if needed */ } });
  if (count >= limits.limit_X) {
    return res.status(402).json({ error: 'LIMIT_REACHED', limit_type: 'x', limit: limits.limit_X });
  }
}
```

### `getUsage` endpoint
`GET /subscription/usage` — returns `{ usage: { artists, releases, press_campaigns, sync_pitches, storage_bytes, admin_users, merch_products } }`.
Add new fields here for the frontend usage meters. Admin-only, as are plans, invoices and payments.

### Storage checks for non-admins
Non-admins can't load usage. Before sending a file, the dashboard calls the same upload URL with `?check_size=<bytes>` and no file, and only uploads if it gets a 204. The check sends an empty JSON body, because `app.ts` rejects any POST or PUT without a content type. A new upload endpoint that non-admins can use needs both halves: `answerUploadSpaceCheck` before multer in the route, and `planLimitService.uploadIfSpace()` in the dashboard. Without the first, the check runs as a real request with no data. The controller must still check the actual file size.

---

## Frontend

### `subscription.service.ts` (`label-dashboard-web`)
- `Plan` interface: add `limit_X: number | null`
- `EffectiveLimits` interface: add `limit_X: number | null`
- `UsageResponse.usage`: add `x: number`
- `LimitOverrides` (sent by `assignSublabelPlan()`) is derived from `EffectiveLimits`, so it needs no change

### `plan-limit.service.ts`
- `checkLimit(type)` — pre-flight guard before creation. Add a new `case 'x':` using `data.usage.x ?? 0`.
- `handleLimitError(error)` — catches HTTP 402 from API and opens the upgrade modal.

### Usage meters (label-subscription page)
SVG circle meters for each limit. Add `usageX = 0` to the component, populate from `usage.usage.x`, add to `overLimitWarnings`. If the plan can exclude the feature, add a `showXUsage` getter and use it for both the meter and the warning, so unsupported features stay hidden.

### Plan cards (subscription page inclusions list)
`label-subscription.component.html` — add a `tw-flex tw-justify-between` row using `limitLabel(plan.limit_X)`.

### Upgrade modal
`upgrade-plan-modal.component.html` — add row to key limits section.
`upgrade-plan-modal.component.ts` — add `'x': 'noun'` to `limitMessage` map, `'x': 'free-up hint'` to `freeUpAction` map.

### Spindly.app pricing cards
`spindly.app/src/app/services/plan.service.ts` — add `limit_X: number | null` to `Plan` interface.
`spindly.app/src/app/pages/landing/landing.component.html` — add conditional `✦` list item using `formatLimit()`.

---

## Locked Entity Pattern

When existing data exceeds a plan limit (e.g. after a plan downgrade), the system uses a **read-only lock** model — data is never auto-deleted, just made read-only until the admin resolves the conflict.

### How it works
- A utility function `getLockedXIds(brandId)` computes which records are over-limit (see `artistUtils.ts`, `productUtils.ts`).
- The API attaches a `locked: boolean` flag to list and detail responses (admin only).
- **API enforcement**: every write to a locked record returns HTTP 403, including sub-resources (images, variants, stock, categories, splits). For products this is route middleware (`middleware/productLock.ts`) — add it to any new product write route. One action stays open as the escape hatch to free a slot: "deactivate" for artists, "take down" for releases, `DELETE` for products (which archives a locked product).
- **Every creation path** must check the limit, not just the form's endpoint. For products that includes the WooCommerce/Loyverse imports. Call `claimProductSlot(brandId, transaction)` right before `Product.create`, in the same transaction: it locks per brand, so parallel creations cannot exceed the limit. `getRemainingProductSlots` is only an early check.
- **Channel sync**: locked products are left out of sync previews, "Sync Now" and all automatic pushes (`getUnsyncableProductIds`, `isProductLocked`). Incoming order webhooks still adjust stock; the skipped push to the other channel sets `product.stock_push_pending`, and `pushMissedStock` (`missedStock.ts`) sends it once the product unlocks. A failed push keeps the flag and is retried hourly.
- **Frontend list**: Locked rows show a `Locked` status badge; the Edit action is hidden; Delete (or Deactivate for artists) remains visible.
- **Frontend detail/form**: An amber banner appears. The save button is blocked (`if (this.isLocked) return`).
- **Subscription page**: `overLimitWarnings` getter builds an array of red warning banners for all over-limit metrics.

### Ordering for lock selection
- **Artists**: alphabetical by name (first N within limit, rest locked).
- **Products**: newest-first by id DESC (newest N within limit, oldest beyond locked).
- **Releases**: oldest Live releases first, as many as the label is over by (`getLockedReleaseIds` in `releaseUtils.ts`). Pending releases use a slot but are never locked.

### Releases
- Add a guard from `middleware/releaseLock.ts` to any new route that changes a release or its songs. The escape hatch is setting the status to `Taken Down`, with nothing else in the request.
- Expenses, earnings and planning tasks stay open on locked releases, because they don't change the release itself. Royalty splits are locked.
- The `locked` flag is sent to everyone, not just admins, because artists' teams can see and change releases too.
- A release counts towards the label that owns it (`release.brand_id`), even when a parent label publishes it. Only `Live` and `Pending` releases count, and not those whose artists are all deactivated. Always count with `countReleasesForBrand()` (`releaseUtils.ts`).

### When to implement this for a new limit
Any limit on a *countable entity* (not a monthly quota like press campaigns) needs the locked pattern so existing data isn't silently broken after a plan change.

---

## Adding a New Limit Field — Checklist

1. **Migration**: `YYYYMMDD000001-add-X-limit.js` — add `limit_X` to `plan`, `override_limit_X` to `brand_plan`.
2. **API Models**: `Plan.ts`, `BrandPlan.ts` — add field to interface, class, and `init()`. Also add `'override_limit_X'` to `LIMIT_OVERRIDE_FIELDS`.
3. **`resolveEffectiveLimits`**: add new entry following the existing pattern.
4. **`PLAN_EDITABLE_FIELDS`** in `subscriptionController.ts`: add `'limit_X'`.
5. **`getUsage`** in `subscriptionController.ts`: count and return `x`.
6. **Enforcement** in relevant controller: `getEffectiveLimitsForBrand` → count → 402.
7. **`subscription.service.ts`** (web): `Plan`, `EffectiveLimits`, `UsageResponse`.
8. **`plan-limit.service.ts`** (web): new `case`.
9. **`label-subscription.component`**: usage var, meter, over-limit warning, plan card row.
10. **`upgrade-plan-modal.component`**: plan card row, `limitMessage`, `freeUpAction`.
11. **`plan-management.component`**: form state, blank/to/from form helpers, HTML input + read-only display.
12. **`sublabels.component`**: add a row to `limitOverrideFields`.
13. **`spindly.app` Plan interface + landing card**: add field, add list item (always shown, `formatLimit` returns `'Unlimited'` text — not ∞).
14. **Lock utility** (countable entity limits only): create `src/utils/xUtils.ts` with `getLockedXIds` / `isXLocked`. Add `locked` flag to API responses. Block all writes with 403 on locked records, including sub-resources, and leave one escape hatch open. Check the limit on every creation path, imports included. Frontend: status badge, hide Edit, amber banner in detail/form.

---

## PostgreSQL ENUM Gotcha

If a limit is tied to a new status value on an ENUM column (e.g. `product.status`), **do not use `changeColumn`** in the migration — Sequelize wraps it in a transaction and PostgreSQL's `ALTER TYPE ... ADD VALUE` cannot run inside a transaction. Use raw SQL with `{ transaction: false }`:

```js
await queryInterface.sequelize.query(
  `ALTER TYPE my_enum ADD VALUE IF NOT EXISTS 'new_value'`,
  { transaction: false }
);
```
