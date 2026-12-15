# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Session Startup

**At the start of every session on this project**, do all of the following:

### 1. Start the log monitor (if not already running)

Check if `monitor_logs.sh` is already running:
```bash
pgrep -f monitor_logs.sh
```
If not running, start it with `nohup` so it survives shell exit:
```bash
cd /c/Users/Acer/Documents/melt/label-dashboard && nohup bash monitor_logs.sh > /dev/null 2>&1 &
```
This tails all 9 dev log files and appends error/warning lines to `alerts.log` in the project root.

The log files monitored are:
- `dev_api.log` — API server
- `dev_web.log` — label-dashboard-web Angular dev server
- `dev_ticketing.log` — ticketing app dev server
- `dev_scenetix.log` — scenetix dev server
- `dev_spindly.log` — spindly.app dev server
- `dev_web_subbrand.log` — sub-brand web dev server
- `dev_ngrok.log` — ngrok tunnel
- `dev_smee.log` — smee webhook proxy
- `dev_ai_chat.log` — AI chat service

### 2. Start the alerts poller

Launch a background Task agent (subagent_type: `general-purpose`, `run_in_background: true`) that polls `alerts.log` every 60 seconds and reports new entries to the main chat. The poller should track the last-seen line count to only report new lines. When the poller agent exhausts its turn limit and exits, relaunch it immediately.

### 3. Report initial state

After starting both, read `alerts.log` and report any existing alerts to the user.

**When errors are detected in `alerts.log`**, investigate and fix the error: create a git worktree on a new branch, diagnose the root cause by reading relevant source files, apply the fix, commit, push, and open a PR via `gh pr create`. Then notify the user that a fix PR has been raised.

## Environment Notes

- **GitHub CLI**: `gh` is installed at `C:\Program Files\Github CLI\gh.exe`. If `gh` is not found in PATH, use the full path: `"/c/Program Files/Github CLI/gh.exe"`

## Project Overview

This is the Melt Records Artist Dashboard - a multi-brand label management system that allows music labels to provide transparent financial reporting to their artists. The project consists of four main components:

1. **Legacy PHP Application** (`src/`) - Original dashboard implementation
2. **Node.js/TypeScript API** (`src_new/label-dashboard-api/`) - Modern backend API
3. **Angular Frontend** (`src_new/label-dashboard-web/`) - Modern web interface
4. **Ticketing App** (`src_new/ticketing-app/`) - Standalone Angular app for event organizers to manage ticket sales, walk-in sales, affiliates, and communications
5. **Spindly.app** (`src_new/spindly.app/`) - Standalone Angular marketing/landing site for spindly.app

## Project Aliases
- **"spindly.app project"** or **"Spindly"** always refers to `src_new/spindly.app/`. Never confuse with `src_new/ticketing-app/`.
- **"Your Scene"** is interchangeable with **"ticketing-app"** — it is the current brand name for `src_new/ticketing-app/`.
- **"Dashboard"** refers to `src_new/label-dashboard-web/`.

## Common Development Commands

### Backend API (Node.js/TypeScript)
```bash
cd src_new/label-dashboard-api
npm run dev              # Start development server with nodemon
npm run dev:debug        # Start with debugging enabled
npm run build            # Compile TypeScript to JavaScript
npm run start            # Run compiled JavaScript
```

### Frontend (Angular)
```bash
cd src_new/label-dashboard-web
npm start                # Start development server (ng serve)
npm run build            # Build for production
ng test                  # Run tests
ng build --watch         # Build with file watching
```

### Ticketing App (Angular, port 4201)
```bash
cd src_new/ticketing-app
npm start                # Dev server using environment.ts (no Google Maps)
npm run start:local      # Dev server using environment.local.ts (Google Maps key, recommended)
npm run build            # Production build
```

> **Important**: The ticketing app requires `--configuration=local` to use the Google Maps API key for venue autocomplete. Copy `src/environments/environment.local.ts.example` to `src/environments/environment.local.ts` and fill in your key.

### Database Models Generation
```bash
cd db_api
# Generate Sequelize models from existing PostgreSQL database
npx sequelize-auto -o "./models" -d meltrecords_dashboard -h localhost -u [username] -p [port] -x [password] -e postgres
```

## Architecture Overview

### Backend API Structure
- **Controllers** (`src_new/label-dashboard-api/src/controllers/`) - Handle HTTP requests and responses
- **Models** (`src_new/label-dashboard-api/src/models/`) - Sequelize ORM models for database entities
- **Routes** (`src_new/label-dashboard-api/src/routes/`) - API endpoint definitions
- **Middleware** (`src_new/label-dashboard-api/src/middleware/`) - Authentication and other middleware
- **Utils** (`src_new/label-dashboard-api/src/utils/`) - Email and payment services

### Frontend Structure (label-dashboard-web)
- **Pages** (`src_new/label-dashboard-web/src/app/pages/`) - Main application pages (dashboard, artist, financial, etc.)
- **Components** (`src_new/label-dashboard-web/src/app/components/`) - Reusable UI components organized by feature
- **Services** (`src_new/label-dashboard-web/src/app/services/`) - Data services and state management
- **Guards** (`src_new/label-dashboard-web/src/app/guards/`) - Route protection (auth, admin)

### Ticketing App Structure (ticketing-app)
Standalone Angular 17 app. All components are standalone (no NgModules). Uses Tailwind CSS.
- **Pages** (`src_new/ticketing-app/src/app/pages/`) - `auth/` (login, signup, forgot-password), `dashboard/`, `events/` (list, detail, form)
- **Services** (`src_new/ticketing-app/src/app/services/`) - `auth`, `events`, `tickets`, `ticket-type`, `walk-in`, `referrer`, `google-places`
- **Models** (`src_new/ticketing-app/src/app/models/`) - `event`, `ticket`, `ticket-type`, `walk-in-transaction`, `walk-in-type`, `event-referrer`
- **Guards** (`src_new/ticketing-app/src/app/guards/`) - `auth.guard` protects all routes except login/signup/forgot-password
- **Interceptors** (`src_new/ticketing-app/src/app/interceptors/`) - `auth.interceptor` attaches JWT to all HTTP requests
- **Environments** (`src_new/ticketing-app/src/environments/`) - `environment.ts` (default, no Maps key), `environment.local.ts` (gitignored, has Maps key)

### Key Domain Models
- **Brand** - Multi-tenant label/brand system with domain-based routing
- **Artist** - Musicians signed to labels with team management
- **Release** - Albums/singles with metadata and financial tracking
- **Event** - Live shows with ticket sales integration
- **Financial** - Earnings, payments, royalties, and expenses tracking
- **User** - Authentication and role-based access control

## Multi-Brand Architecture

The system supports multiple labels/brands through:
- Domain-based brand detection (`BrandService.loadBrandByDomain()`)
- Brand-specific styling (colors, logos, favicons)
- Isolated data per brand with proper access controls
- Brand hierarchy support (parent/child brands)

### CRITICAL SECURITY RULE: Multi-Brand URL Generation
**NEVER use fallback URLs (like `process.env.FRONTEND_URL`) in multi-brand contexts, especially for invite links, password resets, or any user-facing URLs.** This is a serious security vulnerability that can expose users to the wrong brand context or allow cross-brand data access.

**Always use brand-specific domains:**
- Use `getBrandFrontendUrl(brandId)` from `src_new/label-dashboard-api/src/utils/brandUtils.ts` to get the correct domain
- If no domain is found for a brand, it falls back to the parent brand's domain (supports organizer sub-brands that inherit the platform domain). If no domain is found at all, it throws an error — never falls back to an environment variable.
- This ensures that all user interactions happen within the correct brand context
- Example: Admin invites must only work on the specific brand's domain that sent the invite

**Exception — Audience (ticket buyer) accounts**: `AudienceUser` accounts are platform-wide, not brand-specific. They exist at the ticketing platform level and can interact with tickets across any organizer brand. URLs for audience-facing flows (e.g. password reset, OAuth) should use the `AUDIENCE_RESET_URL` or `AUDIENCE_APP_URL` environment variables, which point to the single platform-level audience app. Do NOT use `getBrandFrontendUrl` for audience auth URLs.

## Authentication & Authorization

- JWT-based authentication with role-based access control
- User roles: Admin, Artist, Team Member
- Artist-specific access controls through `ArtistAccess` model
- Route guards for protecting admin and authenticated routes

### Ticketing Organizer Auth
The ticketing app uses dedicated auth endpoints scoped to a configured parent brand:
- `POST /auth/ticketing/signup` — Creates a new sub-brand under `TICKETING_PARENT_BRAND_ID`, copies the parent brand's primary domain to the sub-brand, and creates an admin user for it. Each organizer gets their own isolated brand.
- `POST /auth/ticketing/login` — Authenticates a user only if they belong to the ticketing parent brand or one of its sub-brands. Rejects users from unrelated brands.

Set `TICKETING_PARENT_BRAND_ID` in the API `.env` to the brand ID that acts as the root of the ticketing organizer hierarchy.

## Development Workflow

1. **Breadcrumb Updates**: Whenever a new route is added to `app.routes.ts` in label-dashboard-web, always add a corresponding entry to the `menuStructure` map in `src_new/label-dashboard-web/src/app/services/breadcrumb.service.ts`. Use the parent path that logically contains the new route. Auth routes, public routes, and error pages do not need breadcrumb entries.
2. **Backend First**: Check existing APIs in `label-dashboard-api` before creating new endpoints
2. **Reuse Components**: Look for existing Angular components before creating new ones
3. **Follow Patterns**: Mimic existing code patterns for consistency
4. **Styling**: Prefer Tailwind (`tw-*`) utility classes for layout, spacing, and component-level styling. Use Bootstrap classes only for structural components that Bootstrap already owns (e.g. `modal`, `card`, `form-check`, `table`) or where a Bootstrap utility is meaningfully shorter and equivalent. Never mix both on the same element.
5. **Confirmation Dialogs**: Never use the browser's `confirm()` in `label-dashboard-web`. Always use `ConfirmationService` from `src_new/label-dashboard-web/src/app/services/confirmation.service.ts`. Inject it into the component, call `await this.confirmationService.confirm({ title, message, confirmText, type })`, and make the method `async`.
5. **Never Modify Legacy**: Do not change files in `src/` (legacy PHP code)
6. **No Automatic Building/Testing**: By default, do not build or test code unless specifically requested by the user. The user will report any build errors or issues that need to be addressed.
7. **Never Build the App**: Do not run `npm run build`, `npm start`, or any build/test commands. The user will handle building and testing themselves.
8. **TypeScript Type-Check Before Merging**: Before merging any PR (via `gh pr merge`), always run `npx tsc --noEmit` in the affected TypeScript project directory to catch type errors without producing build artifacts. For the API: `cd src_new/label-dashboard-api && npx tsc --noEmit`. For the web: `cd src_new/label-dashboard-web && npx tsc --noEmit`. Fix all errors before merging.
8. **S3 Cleanup**: Whenever a new S3 file upload is implemented (any new model field stored in S3), always update `getUsedS3Urls` in `src_new/label-dashboard-api/src/controllers/systemController.ts` to include that field. This prevents the S3 cleanup job from deleting files that are still in use.
9. **Database Migrations**: Whenever a database schema change is made (adding/removing/modifying columns or tables in Sequelize models), always create a corresponding Sequelize CLI migration file in `src_new/label-dashboard-api/migrations/`. Follow the existing naming convention: `YYYYMMDD000001-description.js`. Include both `up` and `down` methods. Use the current date for the timestamp prefix. **Table name reference** — the actual PostgreSQL table names are singular: `user` (not `users`), `brand`, `ticket`, `event`, etc. Always verify against existing migrations before writing a new one.
11. **Express Route Param Casting**: `req.params` values are typed as `string | string[]` in this project. Always cast numeric route params with `parseInt(req.params.id as string, 10)` (or the appropriate param name) before using them as numbers — e.g. in Sequelize `where` clauses, comparisons, or passing to other functions. Never use `req.params.id` directly as a number. This applies to all controllers across the API.
12. **Worktree & PR Workflow**: For any complex change (more than 2 files OR more than ~10 lines to change), always create a git worktree on a new feature branch (`git worktree add -b feature/<name> ../<repo-name>-<name>`), do all work there, commit, then create a PR via `gh pr create`. This keeps master clean and changes reviewable. Add this rule to CLAUDE.md if not already present.
15. **Terms & Conditions Review**: After implementing a new feature, consider whether it introduces anything not covered by the existing terms and conditions across the affected platforms (spindly.app, ticketing-app, label-dashboard-web). Things that typically warrant a terms update: new data collected from users, new payment or physical goods flows, new third-party integrations, new user-facing communications tools, or significant changes to liability exposure. If a meaningful gap exists, open a separate PR targeting master with the suggested legal doc changes. Not every feature needs a terms update — only add language when there is a genuine legal reason to do so.
14. **Post-Merge Documentation**: After every PR is merged, update CLAUDE.md with any relevant information about the feature: key architectural decisions, important gotchas, non-obvious implementation details, or lessons learned. Add new entries under a `## Feature Notes` section at the bottom of this file, or update existing entries if the feature extends something already documented. This keeps future Claude runs informed without needing to re-discover context from git history.
13. **Breadcrumbs on every page**: Every new routable page component in `label-dashboard-web` must include `<app-breadcrumb></app-breadcrumb>` as the first element in its template, and must import `BreadcrumbComponent` in its `imports` array. Also add a corresponding entry to `menuStructure` in `breadcrumb.service.ts` (see rule #1 above).
10. **No Hardcoded Brand Names**: Never use specific brand names (e.g. "scenetix", "spindly", or any other label name) as string literals, identifiers, variable names, comments, or any other code content. Brands are dynamic data loaded from the database. Hardcoding brand names creates brittle code that breaks when brands are added, renamed, or removed. Always reference brands generically (e.g. `brand.name`, `brand.slug`) or through the Brand model/service. **Exception**: "Your Scene" is the fixed brand name of the ticketing platform's audience-facing product and may be hardcoded in the ticketing app (`src_new/ticketing-app/`) and audience-related UI in label-dashboard-web. It is not a dynamic organizer brand.

## Angular Frontend Reference Documents

Two documents in `src_new/label-dashboard-web/` must be consulted for all Angular frontend work:

- **`FRONTEND_STRUCTURE.md`** — Read this before creating any new Angular file. It defines where files go, naming conventions, placement rules, architectural patterns, and import path depths.
- **`DESIGN_SYSTEM.md`** — **Must be read before creating any new page or UI component.** Use native heading tags (`h1`–`h5`) — never replicate heading styles with Tailwind utility classes. Use `tw-text-muted`, `tw-text-body`, `tw-text-heading` for text colors. Use the `status-badge` classes for status indicators. It covers typography, colors, cards, buttons, forms, tables, loading states, modals, icons, layout shell, and the full API for every shared component (`FloatingActionBarComponent`, `PaginatedTableComponent`, `DateRangeFilterComponent`, `InPageNavComponent`, etc.).

**Loading states rule**: Always use `<app-vinyl-spinner>` for loading indicators in `label-dashboard-web`. Never use `.loading-dots`, Bootstrap `spinner-border`, or any other spinner for new code. Import `VinylSpinnerComponent` in the component's `imports` array. Use size modifier classes on the host: `vinyl-spinner--xs` (20px, inline), `vinyl-spinner--sm` (32px), `vinyl-spinner--md` (48px, panels/pages), `vinyl-spinner--lg` (72px, full-screen). Add `tw-mx-auto` when centering. See DESIGN_SYSTEM.md → Loading States for full usage.

## Database Configuration

The API connects to PostgreSQL using Sequelize ORM. Database configuration is handled in:
- `src_new/label-dashboard-api/src/config/database.ts`
- Environment variables for connection details
- Auto-sync models on startup with foreign key constraints

## Environment Setup

All components require environment configuration:
- **API**: Uses `.env` file for database, SMTP, and SSL certificates. Key ticketing-specific variable: `TICKETING_PARENT_BRAND_ID` (brand ID that is the root of the organizer hierarchy — required for organizer signup/login).
- **label-dashboard-web**: Uses `src/environments/` for API endpoints and build configs
- **ticketing-app**: Uses `src_new/ticketing-app/src/environments/environment.ts` (default) or `environment.local.ts` (local dev, gitignored). The local config enables Google Maps venue autocomplete. Copy `environment.local.ts.example` to get started.

## Development Server Script

`start_dev.sh` (project root) starts all services together:
- API on port 3000
- label-dashboard-web on default Angular port (4200)
- ticketing-app on port 4201 with `--configuration=local`
- Optional ngrok tunnel (pass domain as first argument)

Run: `bash start_dev.sh [optional-ngrok-domain]`

## Testing

- API: No test framework currently configured
- Frontend: Uses Jasmine/Karma (standard Angular testing setup)
- Run `ng test` in the frontend directory for component tests

## Feature Notes

Document key decisions, gotchas, and lessons learned here after each PR merge.

### WooCommerce Sync — spurious variable product handling (fix/wc-sync-remove-dp-prefetch)
- `wcIsSingleNoAttrVariant` guard detects WC products incorrectly typed as `variable`. Two cases are now handled:
  - **0 variations**: flip `wcp.type` to `'simple'` and queue `wcChanges.type = 'simple'` — no DELETE needed.
  - **1 no-attribute variation**: DELETE the variation, then flip type. This is WC's default stub when a product is created as variable without real variants.
- `dp.has_variants` is intentionally not checked in this guard — detection is purely WC-side. Whether the dashboard product has variants is irrelevant to whether WC's data is broken.
- `dp` is populated lazily inside the transaction (unchanged) — no extra SELECT per product.

### Merch — Product Primary Photo (feature/product-primary-photo)
- `is_primary` boolean on `product_image`. Enforced at DB level via a partial unique index (`UNIQUE (product_id) WHERE is_primary = true`) — no application-layer tricks needed. Migration: `20261213000001-add-is-primary-to-product-image.js`.
- **`is_primary` must be included in every image attributes list** in the API — it was missing from several endpoints and caused the flag to silently disappear on page load. Any new query that returns `ProductImage` should include `['id', 'path', 'sort_order', 'is_primary']`.
- **Limit-1 image queries** (product list, dashboard recent products) must order by `[['is_primary', 'DESC'], ['sort_order', 'ASC']]` so the primary image is the one fetched. Without this, the first image by sort_order is always returned regardless of primary flag.
- **WooCommerce**: `buildWcProductPayload` now sorts primary image first (WC treats first image as featured). Also uses `woocommerce_image_id` when available to avoid re-sideloading.
- **Loyverse**: `pushProductImagesToLoyverse` picks `is_primary` image first, falls back to first public image. Requires a publicly accessible URL — localhost images are skipped by design. Cannot be tested locally; only verifiable on production where images are on S3.
- **Re-enable sync**: `updateProductLoyverseSettings` now calls `pushProductImagesToLoyverse` when sync is switched back on. The WooCommerce equivalent already did a full product push on re-enable (via `buildWcProductPayload` which now includes primary-first image order).
- **Frontend state**: `ProductGalleryTabComponent` emits `imagesChanged` after every mutation (setPrimary, upload, delete, reorder). Parent `MerchComponent` handles this to keep `currentProduct.images` fresh — prevents stale `initialImages` resetting the gallery on tab switch.
- **Primary image display**: Use `images.find(i => i.is_primary) ?? images[0]` pattern everywhere a product thumbnail is shown. Affected: merch header, detail tab, list tab table formatter, list tab mobile card, merch-sales formatter, product-filter-modal.

### Merch — WooCommerce Advanced Settings (feature/wc-advanced-settings)
- New DB columns on `product` table: `woocommerce_shipping_class` (VARCHAR 255), `woocommerce_tags` (TEXT, JSON array), `woocommerce_original_price` (DECIMAL 10,2). Migration: `20261213000001-add-woocommerce-advanced-settings-to-product.js`. **Migration must run before API deploy.**
- **`woocommerce_tags` is stored as a JSON string in the DB.** `getProduct` returns it raw (unparsed). Always call `parseTags()` on the frontend when reading from `getProduct`. The `updateProductWoocommerceSettings` response already returns a parsed array — no `parseTags()` needed there. Never iterate the raw DB value directly or Angular `@for` will iterate characters.
- **`sale_price: ''` is intentionally always sent** on simple product pushes to WooCommerce. This clears any WC-side sale prices when no `woocommerce_original_price` is set on the dashboard. Do not remove this.
- **Original price logic**: When `woocommerce_original_price` is set, `regular_price` = original price and `sale_price` = product price (sent to WC as a sale). When not set, `regular_price` = product price and `sale_price` = `''`.
- **`buildVariantPricePayload(variant, product)`** helper consolidates this same pricing logic for all variants. There are 3 places in `woocommerceSyncController.ts` where variant payloads are built (syncVariantsBidirectional, POST new variation, PUT existing variation) — all use this helper.
- **`productSyncCheckerController.ts` is a completely separate implementation** from `woocommerceSyncController.ts`. It has its own HTTP helpers and field comparison functions and does not share `computeProductFieldSummary`. Any new sync fields must be added to both files independently.
- **Shipping classes are fetched lazily** — only on first open of the Advanced Settings panel. They are brand-scoped (fetched from the brand's configured WC store). Products with no shipping class send `shipping_class: ''` to WC.
- **Preorder was explicitly not implemented.** WooCommerce has no native preorder module — it was initially mapped to `backorders` which is a different concept. Do not re-add this without a proper WC preorder plugin integration plan.
- **Conflict checker** (`productSyncCheckerController.ts`) checks all 3 fields: shipping class (string equality), tags (sorted name sets as comma-joined strings), and original price (checks WC `sale_price` !== `''` as proxy for "has original price").

### Merch — Disable in-sync items in Sync Now modal (feature/no-sync-when-in-sync)
- **In-sync matched items are excluded from sync entirely** — they are never auto-selected on modal open and are not added to the payload sent to the API.
- **UI**: In-sync rows are dimmed (`tw-opacity-50`), cursor changed to `default`, checkbox `disabled`, tooltip reads "Already in sync — no action needed".
- **Guard is in the selection Sets, not the checkbox** — `loadPreview`/`loadLoyversePreview` skip adding in-sync items to `selectedMatched*` Sets. `confirmSync` builds its payload from those Sets, so in-sync items are structurally excluded regardless of UI state.
- **`isMatchInSync(fieldSummary)`** helper in `merch-integrations.component.ts` — returns `true` when `conflicts`, `fills_to_dashboard`, and fills-out arrays are all empty. Accepts both WC and Loyverse field summary shapes via a union type.
- **Select All / Unselect All** filters to syncable items only (`preview.*.matched.filter(m => !isMatchInSync(...))`). `allMatched*Selected()` uses the same filter so the toggle label stays correct.
- **Collapsed counter denominator** uses `syncableMatched*Count` getters (not raw `.matched.length`) so the `x / y` display reflects only selectable items.

### Merch — Sync Now tooltip + description conflict + Loyverse fills gap (feature/sync-tooltip-and-description)
- **"Fields to fill" tooltip**: `fieldFillTooltip()` in `merch-integrations.component.ts` renders a hover tooltip on the "X fields to fill" span showing each field name and direction (e.g. `description → Dashboard, images → WooCommerce`). Applied to all 4 matched-item rows (WC categories, WC products, Loyverse categories, Loyverse products).
- **Description conflict in lambda**: `productSyncCheckerController.ts` now checks `description` for WooCommerce conflicts. WC returns HTML so it goes through `decodeHtmlEntities` → `stripHtml` before comparing — same pipeline as `woocommerceSyncController.ts`. Add `description` to the attributes list whenever fetching products for WC conflict checks.
- **Loyverse fills gap fixed**: The Loyverse modal was computing `fills_to_dashboard`/`fills_to_loyverse` in the backend but never rendering the fills span in the template. Both Loyverse rows (categories + products) now show the fills-to span with tooltip, matching the WC modal behaviour.
- **Email truncation**: `truncate(str, 120)` in the lambda email builder caps field values in the conflict table. Applied before `escapeHtml` (values are plain text at that point). Prevents description conflicts from producing walls of text in email cells.

### Loyverse Sync — variant push error fixes (fix/loyverse-sync-variant-errors)
- **`purchase_cost` stripped when `track_stock` is false** — `sanitizeLoyVariant` was checking `lv.track_stock` (a variant-level field, always `undefined`) instead of the item-level flag. Now reads `itemTrackStock` from `loyChanges.track_stock ?? existingLoyVariants[0]?.track_stock ?? true`. When false, strips both `purchase_cost` from the variant and `low_stock` from each store entry.
- **Duplicate SKUs now deduplicated in the merge path** — `deduplicateVariantSkus()` was only called inside `buildLoyverseItemPayload`, not in the `executeLoyverseSync` merge path. Applied to `finalVariants` before assigning to `loyChanges.variants`.
- **Empty variants array guarded** — When no dashboard variants have `loyverse_id` set and there are no new dashboard-only variants, `mergedVariants` is `[]`. Sending `variants: []` causes Loyverse to reject with "Could not update variants to []". Falls back to `existingLoyVariants.map(sanitizeLoyVariant)` instead.

### WooCommerce Sync — description conflict fixes (fix/wc-sync-description-conflicts)
- **Descriptions are stored as Quill HTML** — `dp.description` is rich HTML, not plain text. The sync pushes raw HTML to WC; WC displays it formatted.
- **Comparison normalizes both sides** — `normalizeWcDescription()` strips tags, decodes HTML entities, trims, and collapses whitespace on both the dashboard and WC side before comparing. This prevents spurious conflicts from WC reformatting (e.g. wrapping in `<p>` tags, adding newlines, encoding entities differently). Same logic applied in `productSyncCheckerController.ts`.
- **Dashboard always wins on conflict** — `wcChanges.description = dp.description` (raw HTML) is pushed to WC on conflict or fill_wc. WC receives and stores the Quill HTML including bold, lists, etc.
- **fill_dashboard stores raw WC HTML** — When WC has a description and dashboard doesn't, the raw WC HTML (not stripped) is stored so formatting is preserved in Quill.
- **`fills_to_wc` on `original_price` with scheduled WC sale** — If a product's WC sale price is scheduled (future dates), the WC REST API returns `sale_price: ""` even though the value is stored. This makes the comparison always see `wcOriginalVal = null`, causing a persistent `fills_to_wc`. This is expected WC behaviour — not a bug in the sync. No code change needed.