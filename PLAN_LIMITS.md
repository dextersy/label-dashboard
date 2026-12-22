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
| `limit_releases_per_artist` | INT nullable | Max releases per artist |
| `limit_press_campaigns_per_month` | INT nullable | Monthly press campaign cap |
| `limit_sync_pitches_per_month` | INT nullable | Monthly sync pitch cap |
| `limit_storage_gb` | INT nullable | Storage quota in GB |
| `limit_admin_users` | INT nullable | Max admin-role users |
| `limit_merch_products` | INT nullable | Max active merch products |

**Editable via admin**: `PLAN_EDITABLE_FIELDS` array in `subscriptionController.ts` controls which fields `PUT /subscription/plans/:id` accepts. Add new fields there.

### `brand_plan` table (`src_new/label-dashboard-api/src/models/BrandPlan.ts`)

Each plan field has a corresponding `override_limit_*` column. These are set per-sublabel via `PUT /brands/:id/plan` (`assignSublabelPlan`). Always send the override value (or null) — no conditional guards.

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
Add new fields here for the frontend usage meters.

---

## Frontend

### `subscription.service.ts` (`label-dashboard-web`)
- `Plan` interface: add `limit_X: number | null`
- `EffectiveLimits` interface: add `limit_X: number | null`
- `UsageResponse.usage`: add `x: number`
- `assignSublabelPlan()`: add `overrideX?: number | null` param, always send `override_limit_X: overrideX ?? null`

### `plan-limit.service.ts`
- `checkLimit(type)` — pre-flight guard before creation. Add a new `case 'x':` using `data.usage.x ?? 0`.
- `handleLimitError(error)` — catches HTTP 402 from API and opens the upgrade modal.

### Usage meters (label-subscription page)
SVG circle meters for each limit. Add `usageX = 0` to the component, populate from `usage.usage.x`, add to `anyOverLimit` and `overLimitWarnings`.

### Plan cards (subscription page inclusions list)
`label-subscription.component.html` — add a `tw-flex tw-justify-between` row using `limitLabel(plan.limit_X)`.

### Upgrade modal
`upgrade-plan-modal.component.html` — add row to key limits section.
`upgrade-plan-modal.component.ts` — add `'x': 'noun'` to `limitMessage` map, `'x': 'free-up hint'` to `freeUpAction` map.

### Spindly.app pricing cards
`spindly.app/src/app/services/plan.service.ts` — add `limit_X: number | null` to `Plan` interface.
`spindly.app/src/app/pages/landing/landing.component.html` — add conditional `✦` list item using `formatLimit()`.

---

## Adding a New Limit Field — Checklist

1. **Migration**: `YYYYMMDD000001-add-X-limit.js` — add `limit_X` to `plan`, `override_limit_X` to `brand_plan`.
2. **API Models**: `Plan.ts`, `BrandPlan.ts` — add field to interface, class, and `init()`.
3. **`resolveEffectiveLimits`**: add new entry following the existing pattern.
4. **`PLAN_EDITABLE_FIELDS`** in `subscriptionController.ts`: add `'limit_X'`.
5. **`getUsage`** in `subscriptionController.ts`: count and return `x`.
6. **Enforcement** in relevant controller: `getEffectiveLimitsForBrand` → count → 402.
7. **`subscription.service.ts`** (web): `Plan`, `EffectiveLimits`, `UsageResponse`, `assignSublabelPlan`.
8. **`plan-limit.service.ts`** (web): new `case`.
9. **`label-subscription.component`**: usage var, meter, over-limit warning, plan card row.
10. **`upgrade-plan-modal.component`**: plan card row, `limitMessage`, `freeUpAction`.
11. **`plan-management.component`**: form state, blank/to/from form helpers, HTML input + read-only display.
12. **`sublabels.component`**: override var, modal open/close/submit, HTML input row.
13. **`spindly.app` Plan interface + landing card**: add field, add conditional list item.

---

## PostgreSQL ENUM Gotcha

If a limit is tied to a new status value on an ENUM column (e.g. `product.status`), **do not use `changeColumn`** in the migration — Sequelize wraps it in a transaction and PostgreSQL's `ALTER TYPE ... ADD VALUE` cannot run inside a transaction. Use raw SQL with `{ transaction: false }`:

```js
await queryInterface.sequelize.query(
  `ALTER TYPE my_enum ADD VALUE IF NOT EXISTS 'new_value'`,
  { transaction: false }
);
```
