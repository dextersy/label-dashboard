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
- **"ticketing"** (without the word "app") refers to the ticket purchase flow, which lives in **`src_new/label-dashboard-web/`** (the buyer-facing pages like the success page, event view, and ticket purchase are served from label-dashboard-web). `src_new/ticketing-app/` is the **organizer portal** (event creation, attendee management, payouts) — it is NOT where ticket buyers land. When in doubt: buyer-facing = label-dashboard-web, organizer-facing = ticketing-app.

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
16. **Product Sync Work**: Before implementing any product sync feature (new field, new platform, webhook, conflict checker change), read the entire **Product Sync Architecture** section in `## Feature Notes`. It is the canonical reference — all patterns, rules, platform differences, and implementation checklists live there.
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

---

### Onboarding — Lazy Per-Workspace Wizards (feature/onboarding-lazy-workspace-wizards, PR #96)
- **Architecture**: Onboarding is now split into a Welcome wizard (fires once at login) + per-workspace wizards (fire lazily the first time a user opens that workspace). Skipping one wizard no longer skips others.
- **Completion keys**: Each wizard stores its own `localStorage` flag: `onboarding_wizard_welcome`, `onboarding_wizard_music`, `onboarding_wizard_merch`, etc. Clearing these (via `resetOnboarding`) replays the full tour.
- **`ALL_WIZARD_IDS` constant** in `onboarding.service.ts` lists every wizard ID. `resetOnboarding` and `skipOnboarding` (X button) both use it — adding a new workspace wizard only requires updating this one constant.
- **Page refresh**: `initializeOnboarding` only fires on login events. On page refresh with an existing session, `availableWorkspaces` is derived on-demand inside `maybeStartWorkspaceWizard` via `AuthService.isAdmin()` + `WorkspaceService.getAvailableWorkspaces()`.
- **`distinctUntilChanged` + `skip(1)` gotcha**: The `currentWorkspace$` subscription skips the initial BehaviorSubject emission. When the welcome wizard completes/is skipped, the workspace wizard is triggered by an explicit `setTimeout(() => maybeStartWorkspaceWizard(currentWorkspace), 1500)` call rather than relying on a workspace change event.
- **Tooltip flash fix**: `tooltipReady` flag + `visibility: hidden` on `.tooltip-hidden` suppresses the tooltip until its position is calculated. The `slideIn` keyframe animation was removed entirely — it conflicted with absolute positioning and caused a visible jump.
- **New Merch wizard** with animated SVG graphic (shopping bag + price tags + sparkles). Admin-only steps: Categories, Locations, Sales Channels.
- **`skipOnboarding` (X button)** uses `ALL_WIZARD_IDS` to mark all wizards complete, even on page refresh before `availableWorkspaces` is populated.

---

### Release Splits — Admin Edit on Non-Draft Releases (feature/release-splits-edit-v2, PR #93)
- Admins can now edit royalty splits on Live/Pending/For Submission/Taken Down releases via an edit icon button next to the "Artists & Royalties" heading in `release-view`.
- **No new form** — clicking the icon calls `onEnableEditMode('credits')` on `release-submission`, which switches out of read-only view and lands directly on the existing `album-credits-section` (with its remaining-royalty summary and validation).
- `onEnableEditMode()` now takes an optional `section: ReleaseSubmissionSection = 'info'` parameter. It also calls `initAlbumCreditsFromRelease` (previously omitted) so jumping straight to the credits tab populates the form correctly.
- After saving credits on a non-draft release, `onAlbumCreditsSaved` calls `onCancelEditMode()` to return to the read-only view automatically.
- The `@Output() enableEditMode` on `release-view` is typed `EventEmitter<'info' | 'credits' | 'tracks'>` — not `string` — to stay compatible with `ReleaseSubmissionSection` without creating a circular import.

---

### Merch — Variant Image Assignment (feature/variant-image-assignment, PR #85)
- `image_id` nullable FK on `product_variant` → `product_image` (SET NULL on delete). Migration: `20261215000001-add-image-id-to-product-variant.js`. **Run before API deploy.**
- **One image per variant** — this is correct WooCommerce behaviour. WC variations accept a single `image` object (not an array): `{ "image": { "id": 123 } }` or `{ "image": { "src": "..." } }`. Send `image: {}` to clear.
- **`buildVariantImagePayload(image)`** in `inventorySync.ts` — returns `{ id: woocommerce_image_id }`, `{ src: path }`, or `null` for null/localhost images. Used in `pushVariantChangesToWooCommerce` and `pushFullProductToWooCommerce`. Note: `syncVariantsBidirectional` in `woocommerceSyncController.ts` has inline equivalent logic (duplication — both must be updated if the localhost-filter rule changes).
- **Auto-save on upload** — `uploadVariantImage()` in the variants tab auto-saves the variant via `saveEditVariantImage()` (image_id-only PUT) after a successful upload. This avoids the UX trap where the image shows in the edit form but isn't persisted until Save is clicked.
- **Bidirectional fill in Sync Now** — `syncVariantsBidirectional` fills `image_id` from WC via `product_image.woocommerce_image_id` lookup. For the preview, `computeVariantFillsWc()` is called after fetching WC variations per matched variable product in `getWoocommerceSyncPreview`. Surfaces as `variant_images` (image fills) and `variants` (sku/price/status/unmatched) in `field_summary`.
- **Loyverse variant preview** — variant sku/price comparison added to `computeProductFieldSummary` in `loyverseSyncController.ts`. Always filter Loyverse stub variants (`option1_value` must be truthy) before comparing — stubs are Loyverse's default single-variant for simple products and must never be matched against dashboard variants.
- **`productSyncCheckerController.ts` NOT updated** — the email conflict checker has no variant image comparison. Known gap; acceptable since email alerts for per-variant image mismatches are low-priority.

### Merch — Loyverse Barcode + Track Stock Sync (feature/loyverse-sync-barcode-trackstock, PR #88)
- **Barcode in Sync Now** — `computeProductFieldSummary` in `loyverseSyncController.ts` now compares barcode for simple products (Loyverse stub variant carries barcode; skip comparison for variable products where barcode is per-variant). Execute is two-way: dashboard barcode is injected into the stub variant payload via `dp.__barcodeToLoyverse` after `loyChanges.variants` is built.
- **Track stock in Sync Now** — `computeProductFieldSummary` compares `dp.track_inventory` vs `loyItem.track_stock`, treating `false`/`null` as equivalent (no diff when both are off; only flags when one side is `true`). Execute sets `loyChanges.track_stock` from the dashboard value; existing `sanitizeLoyVariant` handles stripping `purchase_cost`/`low_stock` when track_stock is switched off.
- **Conflict checker updated** — both barcode and track_stock conflict checks independently added to `productSyncCheckerController.ts`'s `checkBrandLoyverse`.
- **Spec items (by design, not bugs)**: WC `shipping_class`/`tags`/`original_price` are settings-panel-only fields — no auto-push on `PUT /products/:id`. WC `status` auto-pushes but Loyverse has no equivalent publish/draft field. `barcode` has no WC field. `catalog_visibility` only flows via full pushes (re-enable or structural variant changes). `track_stock` only reachable via settings endpoint or Sync Now (not auto-pushed on product update — intentional, it's a channel-specific flag).
- **WC preview latency** — the preview now fetches WC variations per matched variable product (parallel). Adds latency proportional to variable product count. Acceptable for typical catalogues.

### Merch — Loyverse Sync Now full-replace field preservation (PR #92)
- **Root cause**: Loyverse `/items` POST is a **full-replace**, not a PATCH. Any field omitted from the payload is reset to its default (e.g. `track_stock → false`, `description → ''`). The execute flow in `loyverseSyncController.ts` built `loyChanges` by only adding fields that had a diff, so syncing one field (e.g. description) would silently clear another (e.g. track_stock), and vice versa.
- **Fix**: After the per-product transaction block, before `loyChanges.variants = finalVariants`, always fill in `track_stock`, `category_id`, `description`, and `reference_id` from `loyItem` when not already set by diff logic. Guard is `=== undefined` so explicit diff-driven values are never overwritten.
- **Rule**: Any new field added to the Loyverse execute sync must also include a fallback-from-loyItem block in this same section, or it will silently clear that field on every sync that doesn't touch it.

---

## Product Sync Architecture

> **MANDATORY READ**: Before implementing any product sync feature, modifying any sync controller, adding a sync field, or integrating a new external platform, you **must** read this entire section in full. Do not skip ahead to the checklists — the rules and gotchas above them are required context.

This section is the canonical reference for adding or modifying product sync with any external platform (WooCommerce, Loyverse, or future integrations).

### Overview

Sync is bidirectional between the dashboard and each external platform. The dashboard always wins on conflicts. The system consists of:

| Controller | File | Purpose |
|---|---|---|
| Sync controller | `woocommerceSyncController.ts` / `loyverseSyncController.ts` | User-initiated preview + execute flow (single brand) |
| Conflict checker | `productSyncCheckerController.ts` | System Lambda job — monitors all brands for conflicts, sends email alerts |
| Webhook handlers | `woocommerceWebhookController.ts` / `loyverseWebhookController.ts` | Inbound events (order placed → decrement inventory) |

**Critical rule:** `productSyncCheckerController.ts` is a completely separate implementation from the sync controllers — it has its own HTTP helpers and field comparison functions and does not share `computeProductFieldSummary`. **Any new sync field must be added to both files independently.**

**Critical rule — no auto-delete of channel items/variants:** Never automatically delete a top-level product/item or any of its variants from an external channel during sync. Deleting a channel record can cause irreversible data loss — sales history and reporting in those systems may lose attribution permanently. If a sync operation would require a deletion to proceed (e.g. a Loyverse stub variant blocking an option push), surface a **clear actionable error message** telling the user exactly what to fix manually in the channel's back office. The only permitted auto-deletes are: (1) explicit user action via `delete_from_channel: true` in the request body, and (2) the `wcIsSingleNoAttrVariant` stub — a single no-attribute WC variation that is a known WC data-corruption artifact created when a product is saved as variable without real variants.

---

### Sync Flow (Repeatable Pattern)

#### Phase 1 — Preview (`getXxxSyncPreview`)
1. Fetch all dashboard products/categories from DB
2. Fetch all external products/categories via paginated HTTP (WC: 100/page; Loyverse: 250/page, cursor-based)
3. Load `SyncIgnoreExternal` records (user-dismissed items)
4. 3-pass match: `external_id` → exact SKU → fuzzy name (Levenshtein)
5. `computeProductFieldSummary(dp, externalProduct)` per matched pair → `FieldSummary`
6. **Variant-level preview (mandatory)**: For WC, fetch variations per matched variable product (in parallel) and merge `computeVariantFillsWc()` into the product's `field_summary`. For Loyverse, variant data is embedded in the item — `computeProductFieldSummary` handles it directly (filtering out stub variants with no `option1_value`). The UI must show variant fills so users know a product needs syncing due to variant differences.
7. Return: `matched[]`, `only_on_dashboard[]`, `only_on_external[]`, `warnings[]`

#### Phase 2 — Execute (`executeXxxSync`)
1. Sync categories first (product category links depend on them)
2. For each matched pair:
   - Fetch current external state (GET by ID)
   - Apply field changes inside a `sequelize.transaction()`
   - Dashboard value wins on conflict — push raw dashboard value to external
   - Sync variants bidirectionally (platform-specific logic)
   - Push to external if changed (PUT)
3. Import `only_on_external` → create new dashboard products/variants
4. Push `only_on_dashboard` → POST to external, store returned ID
5. Create/delete `SyncIgnoreExternal` records per ignore/unignore lists
6. Return summary counts + any per-item errors

#### FieldSummary shape
```typescript
interface FieldSummary {
  conflicts: string[];          // Both sides have different non-empty values
  fills_to_dashboard: string[]; // External has data, dashboard empty
  fills_to_wc: string[];        // Dashboard has data, external empty
  // (or fills_to_loyverse for Loyverse)
}
```

An item is "in sync" when all three arrays are empty. The UI uses `isMatchInSync(fieldSummary)` in `merch-integrations.component.ts` for this check — it accepts both WC and Loyverse shapes via a union type.

---

### Platform Differences

| Concern | WooCommerce | Loyverse |
|---|---|---|
| Auth | OAuth 1.0a or Basic Auth | Bearer token |
| Pagination limit | 2,000 products total | 2,500 items total |
| Variants | `variations[]` with `attributes[]` | `variants[]` with `option1/2/3_value` |
| Description format | HTML (may add `<p>` tags, re-encode entities) | Plain text only |
| Images | `src` URL or `id` reference (`woocommerce_image_id`) | Primary image URL (public S3 only) |
| Inventory | Per-variation (variable) or product-level (simple) | Per-store per-variant (`stores[]`) |
| Categories | `categories[]` array by WC ID | Single `category_id` UUID |
| Platform-specific fields | `shipping_class`, `tags` (JSON), `original_price` | `track_stock` (item-level flag) |
| Stub variant quirk | WC creates 1 no-attribute variation on new variable products — detect and DELETE it before sync | Loyverse creates a default stub variant — exclude it; replace with real variants |

#### Description normalization rule
- **Dashboard stores** Quill HTML (`dp.description`).
- **Push to WC**: send raw HTML — WC renders it.
- **Push to Loyverse**: strip HTML to plain text.
- **Compare (WC)**: run both sides through `normalizeWcDescription()` (strip tags → decode HTML entities → trim → collapse whitespace) before comparing. Never compare raw HTML strings.
- **fill_dashboard from WC**: store raw WC HTML (preserves formatting in Quill).
- **Conflict checker**: use the same `decodeHtmlEntities → stripHtml` pipeline as the sync controller.

#### Loyverse-specific rules
- `track_stock` is an **item-level** flag, not per-variant. `sanitizeLoyVariant()` reads it from `loyChanges.track_stock ?? existingLoyVariants[0]?.track_stock ?? true`. When false, strip `purchase_cost` from every variant and `low_stock` from every store entry.
- **Never send `variants: []`** — Loyverse rejects it. If `mergedVariants` is empty, fall back to `existingLoyVariants.map(sanitizeLoyVariant)`.
- Always call `deduplicateVariantSkus()` on the final variants array before assigning to `loyChanges.variants` (not just inside `buildLoyverseItemPayload`).
- Always set `option1_name` on the item whenever any variant has an `option1_value`.

#### WooCommerce pricing rules
- Simple products: always send `sale_price: ''` to clear any WC-side sale unless `woocommerce_original_price` is set.
- When `woocommerce_original_price` is set: `regular_price` = original price, `sale_price` = product price (sale).
- Use `buildVariantPricePayload(variant, product)` for all variant price payloads — 3 call sites in `woocommerceSyncController.ts` (syncVariantsBidirectional, POST new variation, PUT existing variation).
- WC REST API returns `sale_price: ""` for scheduled (future-dated) sales even when a value is stored. This causes a persistent `fills_to_wc` on `original_price`. This is expected WC behaviour — do not add workaround code.
- WC tags: stored as a JSON string in `product.woocommerce_tags`. Always call `parseTags()` on the frontend when reading from `getProduct`. The `updateProductWoocommerceSettings` response returns a parsed array — no `parseTags()` needed there.

---

### Product Images in Sync

- `ProductImage` has `is_primary` (partial unique index: `UNIQUE (product_id) WHERE is_primary = true`).
- **Always include `is_primary` in image attribute lists** — omitting it causes the flag to silently disappear.
- **Limit-1 image queries** must order by `[['is_primary', 'DESC'], ['sort_order', 'ASC']]`.
- **WC payload**: sort primary image first (WC treats index 0 as featured). Use `woocommerce_image_id` when available to avoid re-sideloading.
- **Loyverse payload**: pick `is_primary` image first, fall back to first public image. Only public S3 URLs work — localhost images are silently skipped.
- After a successful WC push, call `syncWcImageIds()` to store returned WC image IDs on `ProductImage.woocommerce_image_id`.
- Use `images.find(i => i.is_primary) ?? images[0]` everywhere a product thumbnail is shown.

---

### Automatic Push Triggers

Product data and inventory are pushed automatically on every mutation — **not only during manual "Sync Now"**. All pushes are **fire-and-forget** (non-blocking) and **best-effort** (errors do not fail the main response).

| Endpoint | Pushes to | What is pushed |
|---|---|---|
| PUT `/products/:id` | WC + Loyverse | name, sku, description, price, status |
| POST `/products/:id/inventory/adjust` | WC + Loyverse | Quantity only |
| POST `/products/:id/inventory/transfer` | WC + Loyverse | Quantity at both source and destination locations |
| PUT `/woocommerce-sync/products/:id/settings` | WooCommerce | Full product push when sync enabled or advanced settings changed; inventory only when location/tracking changes |
| PUT `/loyverse-sync/products/:id/settings` | Loyverse | Full item push when track_inventory or location changes; `pushProductImagesToLoyverse` when sync re-enabled |
| POST `/products/:id/variants` | WC + Loyverse | Full product structural push (variant added) |
| PUT `/products/:id/variants/:vid` | WC + Loyverse | Full structural push if attributes changed; field-only push (sku, price_override, status) otherwise |
| DELETE `/products/:id/variants/:vid` | WC + Loyverse | Full product structural push (variant removed) |
| POST `/webhooks/woocommerce/:brandId` (inbound) | Loyverse only | Inventory decrement from WC order (skipWooCommerce to prevent loop) |
| POST `/webhooks/loyverse/:brandId` (inbound) | WooCommerce only | Absolute inventory set from Loyverse event (skipLoyverse to prevent loop) |

**Push routing** lives in `pushInventoryToChannels()` (`src_new/label-dashboard-api/src/utils/inventorySync.ts`). It guards on:
- `product.track_inventory` must be true
- `product.sync_to_woocommerce` / `sync_to_loyverse` must be true
- Incoming `locationId` must match the channel's configured sync location
- `skipWooCommerce` / `skipLoyverse` flags respected (set by inbound webhooks to prevent feedback loops)

**Push helpers in `productController.ts` / `productVariantController.ts`:**
- `pushProductChangesToWooCommerce(productId, wcChanges)` — field-level update
- `pushProductChangesToLoyverse(productId, loyChanges)` — field-level update
- `pushFullProductToWooCommerce(productId)` — full structural push (variant changes)
- `pushFullProductToLoyverse(productId)` — full structural push (variant changes)
- `pushVariantChangesToWooCommerce(productId, variantId, changes)` — variant-only field patch
- `pushVariantChangesToLoyverse(productId, variantId, changes)` — variant-only field patch

**Checklist for new product fields that should sync automatically:**
- [ ] Add to the `wcChanges` / `loyChanges` diff logic in `updateProduct()` in `productController.ts`
- [ ] Handle the field in `pushProductChangesToWooCommerce` / `pushProductChangesToLoyverse`
- [ ] Ensure it's included in `buildWcProductPayload` / `buildLoyverseItemPayload` for full pushes

### Webhooks (Inbound Events)

- **Register** (admin action): POST webhook URL to external platform, store secret for HMAC verification.
- **Receive** (public endpoint, no auth): verify HMAC-SHA256 signature → process event.
- **WC `order.updated`**: decrement dashboard inventory per line item → call `pushInventoryToChannels()`.
- **Loyverse** events: similar pattern for item/inventory changes.

---

### Sync UI (merch-integrations.component.ts)

- In-sync matched items are excluded from sync entirely — never auto-selected, never added to payload. Guard is in the selection Sets (`loadPreview`/`loadLoyversePreview`), not in the checkbox or template.
- `isMatchInSync(fieldSummary)` — returns `true` when all three arrays are empty. Union-typed to accept both WC and Loyverse shapes.
- Select All / Unselect All filter to syncable items only. `allMatchedSelected()` and counter denominators use `syncableMatchedCount` getters (not raw `.matched.length`).
- "Fields to fill" tooltip: `fieldFillTooltip()` renders field names with direction arrows (e.g. `description → Dashboard`).
- In-sync rows: `tw-opacity-50`, `cursor: default`, checkbox `disabled`, tooltip "Already in sync — no action needed".
- **Auto-collapse**: after preview loads, sections with no syncable items collapse by default. Matched sections collapse when `syncableMatchedCount === 0`; "Only on X" sections collapse when their selection set is empty (all items ignored). Collapse state is set in the `loadPreview`/`loadLoyversePreview` `next` callback, after auto-selection runs.
- **All-in-sync banner**: if `hasAnySyncableWork`/`hasAnyLoyverseSyncableWork` returns `false`, the check-mark banner is shown instead of the grid and Confirm & Sync is hidden. Exception: when the "Show ignored items" toggle is on (`wcShowIgnoredItems`/`lsShowIgnoredItems`), these methods always return `true` so the grid stays visible for ignore-list management.

---

### Checklist: Adding a New Sync Field

Use this when adding any new field to the WC or Loyverse sync:

**Backend sync controller (`woocommerceSyncController.ts` / `loyverseSyncController.ts`):**
- [ ] Add field comparison in `computeProductFieldSummary()` using `fieldStatus(dashVal, extVal)`
- [ ] Handle `fill_dashboard`, `fill_wc`/`fill_loyverse`, and conflict cases in `executeXxxSync()`
- [ ] Add field to `buildWcProductPayload()` / `buildLoyverseItemPayload()` outbound payload
- [ ] Store returned external value on the dashboard model (transaction)
- [ ] Add migration for any new DB column (`YYYYMMDD000001-description.js`)
- [ ] **If the field is variant-level (WC)**: add it to `computeVariantFillsWc()` so it appears in the preview. WC variations are fetched per matched variable product in `getWoocommerceSyncPreview` and merged into the product's `field_summary`.
- [ ] **If the field is variant-level (Loyverse)**: add it to the variant comparison block inside `computeProductFieldSummary()` in `loyverseSyncController.ts`. Always filter out stub variants (`loyVariant.option1_value` must be truthy) before comparing.

**Conflict checker (`productSyncCheckerController.ts`):**
- [ ] Add same field comparison in its own `computeProductFieldSummary()` (not shared!)
- [ ] Include field in email conflict table if relevant

**Frontend (`merch-integrations.component.ts` and related):**
- [ ] Display new field in matched-item rows if it has a fills/conflict state
- [ ] Update `isMatchInSync()` if the new field uses a different fills key name

**Per-product settings panel (if field is configurable per-product):**
- [ ] Add UI control in the WC/Loyverse settings panel
- [ ] Add `updateProductXxxSettings` handler
- [ ] Fetch lazily if expensive (e.g. shipping classes)

---

### Checklist: Adding a New Sync Platform

1. **DB columns on `product`**: `external_id`, `sync_to_external`, `external_inventory_location_id`, `ignore_external_sync`
2. **Migration** for all new columns
3. **Sync controller** (`externalSyncController.ts`): implement the full Preview → Execute flow following the pattern above
4. **Routes** (`externalSync.ts`): preview, sync, settings, match, push, webhook CRUD endpoints
5. **Webhook controller**: register, unregister, status, inbound receiver with HMAC verification
6. **Conflict checker** (`productSyncCheckerController.ts`): add new platform's HTTP helpers + field comparison — do not reuse from sync controller
7. **Frontend** (`merch-integrations.component.ts`): add new platform tab mirroring WC/Loyverse patterns
8. **`getUsedS3Urls`** in `systemController.ts`: add any new S3 image fields to prevent cleanup job deleting them
9. **Re-enable sync hook**: when user re-enables sync for a product, trigger a full push (images + fields)
10. **Description handling**: decide push format (HTML vs plain text) and normalization pipeline for comparison10. **Description handling**: decide push format (HTML vs plain text) and normalization pipeline for comparison

---

### Collaboration Feature Pattern (Events, Press Campaigns, Fundraisers)

The dashboard supports two types of collaboration for entity types (events, press campaigns, fundraisers):
1. **User/team-member access** — individual users invited by email with a role (viewer|manager)
2. **Brand collaboration** — entire brands invited to collaborate, accepted by a brand admin

#### Database tables (one pair per entity type)
- `event_access` / `event_brand_collaborations`
- `press_campaign_access` / `press_campaign_brand_collaborations`
- `fundraiser_access` / `fundraiser_brand_collaborations`

Access tables have a **composite primary key** `(entity_id, user_id)`. **Do not add `primaryKey: true` to individual columns in the Sequelize model or migration** — define the composite PK only via raw `ALTER TABLE ADD PRIMARY KEY (x, y)`. Doing both causes a PostgreSQL conflict.

`user_id` must be **NOT NULL** in both the migration and Sequelize model — a placeholder User record is always created before the access row (the controller does this). `onDelete` on `user_id` should be `CASCADE` (not `SET NULL`).

Brand collab migrations must clean up ENUM types in `down()` with `DROP TYPE IF EXISTS`.

#### Controllers (4 exported functions per entity type, 9 for access)
Access controller exports: `listCollaborators`, `inviteCollaborator`, `revokeCollaborator`, `acceptInvite`, `setupInviteProfile`, `resendCollaboratorInvite`, `updateCollaboratorRole`, `leave[Entity]`, `getInviteInfo`

Brand collab controller exports: `listBrandCollaborators`, `inviteBrandCollaborator`, `revokeBrandCollaborator`, `getBrandCollabInviteInfo`, `acceptBrandCollabInvite`, `searchBrands`, `resendBrandCollabInvite`, `updateBrandCollabRole`

#### Cross-entity user cleanup in `revokeCollaborator`
When a collaborator with no password (placeholder user) is revoked, **check all three access tables** (`EventAccess`, `PressCampaignAccess`, `FundraiserAccess`) before deleting the user. Only delete if the user has no remaining access records across all entity types. Deleting without checking will break access for other entities the user was invited to.

#### `setupInviteProfile` — stale JWT username
After `user.update(...)`, call `await user.reload()` before signing the JWT. Sequelize's `update` does not refresh the in-memory instance, so the JWT would contain the old username.

#### Frontend invite pages (per entity type)
Each entity type needs **two** public invite pages:
1. `[entity]-invite` — user/team-member invite landing page (mirrors `event-invite`)
   - Calls `GET /api/[entity]-access/invite-info` then `POST /api/[entity]-access/accept`
   - On `create_account`: navigates to `/set-profile?[entity]_invite_hash=[hash]`
   - On `accepted`: stores token + navigates to the entity list page
2. `[entity]-brand-collab-invite` — brand collab invite landing page (mirrors `event-brand-collab-invite`)
   - Requires login; redirects to `/login?redirect=...` if not authenticated
   - Calls `GET /api/[entity]-brand-collab/invite-info` then `POST /api/[entity]-brand-collab/accept`
   - Redirect after success: entity list page (e.g. `/campaigns/press`, `/campaigns/fundraisers`) — never a parameterless detail route

Both pages must be registered in `app.routes.ts` with no auth guard.

#### `set-profile` integration for new entity invite types
When adding a new collaboration entity type, extend `set-profile.component.ts`:
1. Add a new hash property (e.g. `fundraiserInviteHash`)
2. Read it from `queryParams` in `ngOnInit`
3. Include it in the `hasInviteHash` check
4. Add a branch in the save method calling the new `setupXxxInviteProfile` API service method
5. Add the corresponding method to `api.service.ts` posting to `/[entity]-access/setup-profile`

#### Access tab components (`[entity]-access-tab`)
- Implement `OnDestroy` and call `this.brandSearch$.complete()` in `ngOnDestroy` to prevent memory leaks
- Always add error handlers to `removeCollaborator` and `removeBrandCollaborator` HTTP calls — silent failures confuse users
- Email templates: reuse `event_invite_email` / `event_brand_collab_invite_email` — they accept a generic `event_title` parameter that works for all entity types

#### Invite hash routing (notification URLs)
- User invite: `/[entity]-invite?hash=...` (e.g. `/fundraiser-invite?hash=...`)
- Brand collab invite: `/[entity]-brand-collab-invite?hash=...`

---

### Event Recommendations (feature/event-recommendations, PR #97)
- **`venue_city` column**: Added to the `event` table (migration `20261220000001`). Never sent by the frontend — always derived server-side by `parseCityFromAddress()` in `eventController.ts` from the Google Places `venue_address` (takes the second-to-last comma segment, strips leading zip codes). A second migration (`20261221000001`) backfills existing rows using `REGEXP_REPLACE` to strip zip codes.
- **Recommendation logic**: `src_new/label-dashboard-api/src/utils/eventRecommendations.ts` — same `venue_city` (case-insensitive), ≥2 overlapping tags, published, `listed_on_ticketing`, `ticketing_enabled`, not yet closed. Default limit: 2.
- **Email**: Recommendations injected into `event_ticket_email.html` via `%SHOW_RECOMMENDATIONS%` conditional block, placed after the "Add to Calendar" section. Uses a two-row table with title/date left and "Get tickets →" right. Skipped silently when no recommendations exist.
- **Thank-you page**: `ticket-success.component` in `label-dashboard-web` shows a 2-column poster card grid. URLs use `rec.buy_shortlink` with `/events/:id` as fallback — never links to `ticketing-app`.
- **Timezone**: Both email and UI date formatting use `timeZone: 'Asia/Manila'` — consistent with the rest of `ticketEmailService.ts`.

---

### Event Recommendations — Ticketing App Event Page (feature/event-recommendations-ticketing-app, PR #98)
- Reuses `GET /public/events/:id/recommendations` endpoint — updated to accept `?limit=` query param (capped at 20, default 2 preserves existing callers like the ticket success page and email).
- Shows up to 5 recommendations in a poster-first card grid (2→3→5 columns) below the event details section, hidden when empty.
- Always use `[routerLink]="['/events', rec.id]"` for recommendation links in ticketing-app — do NOT mix `[href]` and `[routerLink]` on the same element, RouterLink intercepts all clicks regardless of null conditions.
