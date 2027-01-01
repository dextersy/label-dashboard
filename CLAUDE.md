# CLAUDE.md

## Session Startup

**At the start of every session**, do all of the following:

### 1. Start log monitor (if not running)
```bash
pgrep -f monitor_logs.sh || (cd /c/Users/Acer/Documents/melt/label-dashboard && nohup bash monitor_logs.sh > /dev/null 2>&1 &)
```
Tails 9 dev logs (`dev_api`, `dev_web`, `dev_ticketing`, `dev_scenetix`, `dev_spindly`, `dev_web_subbrand`, `dev_ngrok`, `dev_smee`, `dev_ai_chat`) and appends errors/warnings to `alerts.log`.

### 2. Start alerts poller
Launch a background Task agent (`subagent_type: general-purpose`, `run_in_background: true`) that polls `alerts.log` every 60s, reports new lines (track last-seen line count). Relaunch when it exhausts its turn limit.

### 3. Report initial state
Read `alerts.log` and report any existing alerts. When errors are detected: create a git worktree on a new branch, diagnose, fix, commit, push, open a PR via `gh pr create`, notify user.

## Environment

- **GitHub CLI**: `gh` at `C:\Program Files\Github CLI\gh.exe`. If not in PATH: `"/c/Program Files/Github CLI/gh.exe"`

## Project Overview

Multi-brand label management system. Components:
1. **Legacy PHP** (`src/`) — do not modify
2. **API** (`src_new/label-dashboard-api/`) — Node.js/TypeScript, Sequelize/PostgreSQL
3. **Dashboard** (`src_new/label-dashboard-web/`) — Angular frontend
4. **Ticketing App** (`src_new/ticketing-app/`) — Angular 17 organizer portal (port 4201)
5. **Spindly.app** (`src_new/spindly.app/`) — Angular marketing site
6. **AI chat service** (`src_new/ai-chat-service/`) — Express wrapper around the Claude CLI, for the chat and press releases; runs under PM2 on the API's server

## Project Aliases
- **"spindly.app"** / **"Spindly"** → `src_new/spindly.app/` (never ticketing-app)
- **"Your Scene"** ↔ **"ticketing-app"** → `src_new/ticketing-app/` (organizer portal)
- **"Dashboard"** → `src_new/label-dashboard-web/`
- **"ticketing"** (without "app") → buyer-facing flow in `label-dashboard-web` (success page, event view, ticket purchase). Buyer-facing = label-dashboard-web; organizer-facing = ticketing-app.

## Dev Commands

```bash
# API
cd src_new/label-dashboard-api && npm run dev

# Dashboard (web)
cd src_new/label-dashboard-web && npm start

# Ticketing App (port 4201)
cd src_new/ticketing-app && npm run start:local   # recommended (Google Maps key)
```

Ticketing app requires `environment.local.ts` for venue autocomplete (copy from `.example`).

## Architecture

### API (`src_new/label-dashboard-api/src/`)
- `controllers/` — HTTP handlers
- `models/` — Sequelize models
- `routes/` — endpoint definitions
- `middleware/` — auth
- `utils/` — email, payment, sync helpers

### Dashboard (`src_new/label-dashboard-web/src/app/`)
- `pages/` — routable pages
- `components/` — reusable UI
- `services/` — data + state
- `guards/` — auth, admin

### Ticketing App (`src_new/ticketing-app/src/app/`)
Standalone Angular 17, no NgModules, Tailwind CSS.
- `pages/` — `auth/`, `dashboard/`, `events/`
- `services/` — `auth`, `events`, `tickets`, `ticket-type`, `walk-in`, `referrer`, `google-places`
- `models/` — `event`, `ticket`, `ticket-type`, `walk-in-transaction`, `walk-in-type`, `event-referrer`
- `guards/` — `auth.guard` (all routes except login/signup/forgot-password)
- `interceptors/` — `auth.interceptor` (attaches JWT)
- `environments/` — `environment.ts` (default), `environment.local.ts` (gitignored, Maps key)

## Multi-Brand Architecture

Domain-based brand detection via `BrandService.loadBrandByDomain()`. Brand hierarchy: parent/child brands.

### CRITICAL SECURITY: Multi-Brand URL Generation
**NEVER use `process.env.FRONTEND_URL` fallback in multi-brand contexts** (invite links, password resets, any user-facing URLs).

- Always use `getBrandFrontendUrl(brandId)` from `src_new/label-dashboard-api/src/utils/brandUtils.ts`
- Falls back to parent brand's domain. Throws if no domain found — never falls back to env var.
- **Exception — Audience (ticket buyer) accounts**: `AudienceUser` is platform-wide. Use `AUDIENCE_RESET_URL` / `AUDIENCE_APP_URL` env vars. Do NOT use `getBrandFrontendUrl` for audience auth URLs.

## Auth & Authorization

JWT, role-based (Admin, Artist, Team Member). `ArtistAccess` model for per-artist controls.

### Brand access on `/brands/:brandId` routes
Every authenticated `/:brandId` route needs a brand check as well as `requireAdmin`. Use `requireOwnBrand` (`middleware/auth.ts`) by default, or `requireOwnOrChildBrand` (`middleware/brandAccess.ts`) for things a parent label manages from its Sublabels page (feature toggles, fee settings, domain verification). Superadmins pass both. Payout and payment routes check access in their controllers.

### Artist access
Admins may only reach artists, releases and songs in their own label or its direct sublabels. Any Your Scene organizer is an admin of their own sub-brand, so `is_admin` alone never proves access.

Non-admins may only reach artists they have accepted access to, releases with at least one of those artists, songs on those releases, and songs their artists collaborate on. A brand check alone is not enough.
- `artists`, `releases`, `songs` and `financial` routes guard the IDs in their paths with `router.param()` (`middleware/artistAccess.ts`), so new routes there are covered if they use the same param names (`:id`, `:releaseId`, `:artist_id`). In another router, register the guards yourself.
- Lists, searches, and IDs in the query or body are **not** covered. Use `requireQueryArtistAccess` or `requireBodyAccess`, or filter with `getAccessibleArtistIds` / `getAccessibleReleaseIds` (`utils/artistAccess.ts`).
- Payments, payout settings and payment methods need `can_view_payments`; earnings, expenses and royalties (merch included) need `can_view_royalties`; balances need both.
- Song access only covers viewing. Routes that change a song also need `requireSongEditAccess`: non-admins need access to **every** release the song is on, because edits show on all of them.
- Only admins set royalty splits. The release form still sends splits for non-admins, but the API ignores them. See *Per-Song Royalties and Splits* for the defaults.

### Ticketing Organizer Auth
- `POST /auth/ticketing/signup` — creates sub-brand under `TICKETING_PARENT_BRAND_ID`, copies parent domain, creates admin user
- `POST /auth/ticketing/login` — authenticates only users belonging to ticketing parent or its sub-brands

Set `TICKETING_PARENT_BRAND_ID` in API `.env`.

## Development Workflow Rules

1. **Breadcrumbs**: New route in `app.routes.ts` → add entry to `menuStructure` in `breadcrumb.service.ts`. Auth/public/error pages exempt.
2. **Breadcrumbs on every page**: Every new routable page in `label-dashboard-web` must have `<app-breadcrumb>` as first template element + import `BreadcrumbComponent`.
3. **Backend First**: Check existing API before creating new endpoints. Reuse components before creating new ones.
4. **Styling**: Prefer `tw-*` Tailwind for layout/spacing. Bootstrap only for structural components it owns (`modal`, `card`, `form-check`, `table`). Never mix on same element.
5. **Confirmation Dialogs**: Never use `confirm()` in `label-dashboard-web`. Always use `ConfirmationService` (`await this.confirmationService.confirm({ title, message, confirmText, type })`), make method `async`.
6. **Never modify `src/`** (legacy PHP).
7. **No build/test commands** unless user explicitly requests. Never run `npm run build`, `npm start`, etc.
8. **TypeScript type-check before merging**: `npx tsc --noEmit` in affected project dir. Fix all errors before `gh pr merge`.
9. **S3 Cleanup**: New S3 field → update `getUsedS3Urls` in `systemController.ts`.
10. **Database Migrations**: Schema change → create migration in `src_new/label-dashboard-api/migrations/` with format `YYYYMMDD000001-description.js`. Include `up`/`down`. Table names are singular: `user`, `brand`, `ticket`, `event`, etc.
11. **Express Route Params**: Always cast with `parseInt(req.params.id as string, 10)`. Never use `req.params.id` directly as a number.
12. **Worktree & PR Workflow**: For changes touching >2 files OR >~10 lines, create a git worktree: `git worktree add -b feature/<name> ../<repo-name>-<name>`, do work there, commit, `gh pr create`.
13. **No Hardcoded Brand Names**: Never hardcode brand names as string literals/identifiers. Always use `brand.name`, `brand.slug`, or the Brand model. **Exception**: "Your Scene" is the fixed ticketing platform brand name — may be hardcoded in `ticketing-app/` and audience-related UI in `label-dashboard-web`.
14. **Terms Review**: After new feature, consider whether terms need updating (new data collected, payment flows, third-party integrations, comms tools, liability changes). Open separate PR if gap exists.
15. **Post-Merge Documentation**: Add to `## Feature Notes` only when a PR leaves something a future agent would likely get wrong and couldn't easily see in the code (architectural decisions, gotchas). Skip it for simple changes such as links, copy or styling; most small PRs need no note. When a note is needed, commit it to the original feature branch before merging, or directly to `master` after. Never open a separate PR for it.
16. **Product Sync Work**: Before any product sync change (new field, new platform, webhook, conflict checker), read **`PRODUCT_SYNC.md`** in full.
17. **Collaboration features**: Before adding a new collaboration entity type (access/brand-collab), read **`COLLABORATION.md`**.
18. **Plan limits**: Before adding a new plan limit field (limit_*, override_limit_*, usage meter, enforcement), read **`PLAN_LIMITS.md`** in full.
19. **Notifications = push + email**: Whenever changing notification copy (title, subject, body), always update **both** in-app/push notifications (`createNotificationsForUsers`) **and** email subject/body (`sendBrandedEmail` switch + template). Never update one without checking the other.
20. **AI Chat Routes**: Whenever a dashboard page or a useful GET API endpoint is added, renamed, removed or has its access or response changed, update the chat in the same PR. Pages go in `src_new/ai-chat-service/chat-workspace/CLAUDE.md` under "Dashboard pages" with what the user can do there and who can open it (match the route's guards): end the line with `(admin)`, `(events)`, `(press)`, `(fundraisers)`, `(merch)` or `(superadmin)`, or nothing for everyone. The service hides marked paths from users without that access, and drops links to pages that aren't on the list. Endpoints go in `CHAT_LOOKUPS` in `src/lookups.ts`, with the `label` shown while it is looked up.
21. **Squash merge by coherence**: Decide by whether the commits form one coherent change, not by size. If the PR is a single change that belongs together, such as a bug fix and its follow-up corrections, squash merge it. If its commits are separate changes that each make sense alone, use a regular merge commit to keep them.

## Angular Frontend Reference

**Must read before creating any new Angular file or UI component in `label-dashboard-web`:**
- `FRONTEND_STRUCTURE.md` — file placement, naming conventions, architectural patterns
- `DESIGN_SYSTEM.md` — typography (use native `h1`–`h5`, never Tailwind heading utilities), colors (`tw-text-muted`, `tw-text-body`, `tw-text-heading`), `status-badge` classes, all shared components

**Loading states**: Always use `<app-vinyl-spinner>` (import `VinylSpinnerComponent`). Sizes: `vinyl-spinner--xs` (20px), `--sm` (32px), `--md` (48px), `--lg` (72px). Add `tw-mx-auto` to center. Never use `.loading-dots` or Bootstrap `spinner-border`.

## Environment Setup

- **API**: `.env` with DB, SMTP, SSL. Key var: `TICKETING_PARENT_BRAND_ID`
- **label-dashboard-web**: `src/environments/`
- **ticketing-app**: `environment.ts` (default) or `environment.local.ts` (local, gitignored)

Dev server script: `bash start_dev.sh [optional-ngrok-domain]` (API:3000, web:4200, ticketing:4201)

---

## Feature Notes

### Onboarding — Lazy Per-Workspace Wizards (PR #96)
- Welcome wizard fires once at login; per-workspace wizards fire lazily on first visit. Skipping one doesn't skip others.
- Completion keys: `onboarding_wizard_welcome`, `onboarding_wizard_music`, `onboarding_wizard_merch`, etc. in `localStorage`.
- `ALL_WIZARD_IDS` in `onboarding.service.ts` — the only place to update when adding a new wizard.
- On page refresh: `availableWorkspaces` derived on-demand inside `maybeStartWorkspaceWizard` via `AuthService.isAdmin()` + `WorkspaceService.getAvailableWorkspaces()`.
- **`distinctUntilChanged` + `skip(1)` gotcha**: workspace wizard after welcome completes is triggered by `scheduleWorkspaceWizard()` (1.5s delay), not a workspace change event.
- Anything that opens by itself (such as the AI chat) must wait for `onboardingActive$` to be false, not `showOnboarding$`, which is also false during the pauses before and between wizards.
- **Tooltip flash**: `tooltipReady` flag + `visibility: hidden` on `.tooltip-hidden` suppresses until positioned. `slideIn` animation removed — conflicted with absolute positioning.

### Spindly.app Sign-In — Find Your Dashboard + Google
- spindly.app never takes passwords. It emails one-time sign-in links or signs in with Google, then hands over a one-time code to the dashboard's own `google-callback` page. Never put a JWT in a URL.
- Google returns to the shared `/auth/dashboard/google/callback`, which checks `flow: 'spindly'` in the signed state. This avoids a second redirect URI in Google Cloud Console.
- `findDashboardAccounts()` in `dashboardDirectory.ts` only uses `Connected` domains. Don't swap in `getBrandFrontendUrl()`: it accepts unverified domains, which would receive sign-in codes. Organizer sub-brands go to `TICKETING_FRONTEND_URL/app`.
- `find-dashboard` responds before looking anything up so it can't reveal accounts. Failures (such as a missing `SPINDLY_BRAND_ID`) only show in the API log.
- Emailed links (`#link=`) must wait for a click before `email-link/use`, because mail scanners open links. `logEmailAttempt` strips the tokens, since admins can read the email log.
- Pending sign-ins and emailed links are held in API memory, so they need a single API process.
- spindly.app is zoneless: component state that changes after an HTTP call must be a signal or the page won't update.

### Release Splits — Admin Edit on Non-Draft (PR #93)
- Edit icon in `release-view` calls `onEnableEditMode('credits')` on `release-submission` — no new form.
- `onEnableEditMode()` takes optional `section: ReleaseSubmissionSection = 'info'`. Also calls `initAlbumCreditsFromRelease` to populate credits tab.
- After saving, `onAlbumCreditsSaved` calls `onCancelEditMode()` to return to read-only.
- `@Output() enableEditMode` typed `EventEmitter<'info' | 'credits' | 'tracks'>` (not `string`) to avoid circular import with `ReleaseSubmissionSection`.

### Merch — Variant Image Assignment (PR #85)
- `image_id` nullable FK on `product_variant` → `product_image` (SET NULL on delete). Migration: `20261215000001`.
- WC variations accept single `image` object: `{ "image": { "id": 123 } }`. Send `image: {}` to clear.
- `buildVariantImagePayload(image)` in `inventorySync.ts` — returns `{ id: wc_image_id }`, `{ src: path }`, or `null` for null/localhost. `syncVariantsBidirectional` has inline equivalent logic — both must be updated if localhost-filter rule changes.
- Auto-save on upload: `uploadVariantImage()` calls `saveEditVariantImage()` after upload.
- `productSyncCheckerController.ts` NOT updated for variant images — known gap, low priority.

### Merch — Loyverse Barcode + Track Stock Sync (PR #88)
- Barcode compared for simple products only (Loyverse stub variant carries it; skip for variable).
- `track_stock`: `false`/`null` treated as equivalent. Only diff when one side is `true`.
- Both fields added to conflict checker independently.
- `track_stock` not auto-pushed on product update — only via settings endpoint or Sync Now (intentional).

### Merch — Loyverse Full-Replace Field Preservation (PR #92)
- **Root cause**: Loyverse `/items` POST is full-replace. Omitted fields reset to defaults.
- **Fix**: After per-product transaction block, always fill `track_stock`, `category_id`, `description`, `reference_id` from `loyItem` when `=== undefined`.
- **Rule**: Any new Loyverse sync field must include a fallback-from-loyItem block or it will silently clear on every sync that doesn't touch it.

### Merch Product Limit (PR #99)
- New plan limit field `limit_merch_products` / `override_limit_merch_products`. Full architecture in **`PLAN_LIMITS.md`**.
- `product.status` ENUM extended to `'active' | 'inactive' | 'archived'`. Archived products are excluded from count and default listing (`Op.ne: 'archived'`). There is no archive endpoint: `DELETE /products/:id` archives products that are locked or have earnings/expenses, and hard-deletes the rest. The UI only says "delete". Archiving is irreversible.
- **Always archive via `archiveProduct()`** (`productUtils.ts`): it also turns off sync and clears the WooCommerce/Loyverse IDs, so webhooks and syncs cannot match a hidden product. SKU uniqueness ignores archived products (partial index, migration `20261223000001`) — SKU lookups must exclude them too.
- **PostgreSQL ENUM migration gotcha**: `changeColumn` runs inside a transaction; `ALTER TYPE ... ADD VALUE` cannot. Use raw SQL with `{ transaction: false }`. See `migrations/20261222000002` (corrected) and `20261222000003`.
- **Locked product pattern** (`productUtils.ts`): products beyond the limit are locked by newest-first order (id DESC) — newest products stay within the limit; oldest products beyond the limit are locked. Locked = read-only: all product write routes go through `requireEditableProduct` (403); deleting is allowed (escape hatch), as are expenses and turning channel sync off. Frontend: Locked badge in list, amber banner in detail/form, Edit and the Add Earning/Add Expense shortcuts hidden, Delete visible. The Sales page still accepts earnings and expenses for locked products, since they are financial records.
- **Locked products elsewhere**: the merch dashboard hides them entirely (lists, latest sales, counts), but revenue totals still include their past sales. The artist "Linked Products" list and category/location product modal show a lock icon, using the `locked` flag from `getProducts` (admins only). Deleted products stay in the dashboard's Top Products (sales history) but are not clickable.
- **Stock missed while locked** (`missedStock.ts`): BrandPlan/Plan `afterUpdate` hooks (registered in `app.ts`) and product deletes push it on unlock. Bulk `BrandPlan.update()` skips hooks: call `pushMissedStock(brandId)` yourself. A failed push keeps `stock_push_pending` and is retried hourly (`startMissedStockRetry`).
- **`delete_from_channel`** on the sync settings endpoints fails (400/502, nothing saved) if the store listing could not be deleted. Never treat it as best-effort: archiving clears the channel ID, so the listing would be orphaned.
- **Imports respect the limit**: WooCommerce/Loyverse imports stop when slots run out. Otherwise the new imports would lock the brand's older products. Every creation path calls `claimProductSlot()` in the same transaction as `Product.create`.
- Limit shown in: usage meters (label-subscription), plan cards (label-subscription + upgrade-plan-modal + spindly.app landing).

### Event Recommendations (PR #97 + #98)
- `venue_city` column on `event` table (migration `20261220000001`). Never sent by frontend — derived server-side by `parseCityFromAddress()` in `eventController.ts` (second-to-last comma segment, strips zip codes). Migration `20261221000001` backfills existing rows.
- Recommendation logic: `src_new/label-dashboard-api/src/utils/eventRecommendations.ts` — same `venue_city` (case-insensitive), ≥2 overlapping tags, published, `listed_on_ticketing`, `ticketing_enabled`, not yet closed. Default limit: 2.
- `GET /public/events/:id/recommendations` accepts `?limit=` (capped at 20, default 2).
- Email: injected via `%SHOW_RECOMMENDATIONS%` block in `event_ticket_email.html`. Skipped silently when empty.
- Thank-you page: `ticket-success.component` in `label-dashboard-web`, 2-column poster grid. Use `rec.buy_shortlink` with `/events/:id` fallback — never link to ticketing-app.
- Ticketing app event page: up to 5 recommendations in poster-first grid (2→3→5 columns).
- **Always use `[routerLink]="['/events', rec.id]"`** for recommendation links in ticketing-app. Do NOT mix `[href]` and `[routerLink]` on same element.
- Timezone: `timeZone: 'Asia/Manila'` for all date formatting (consistent with `ticketEmailService.ts`).

### Per-Song Royalties and Splits
- Earnings can target a song on a release (`earning.song_id`, also copied to `royalty.song_id`). `NULL` = release or product level. Merch and product earnings never have a song.
- `resolveArtistSplits()` in `financialController.ts` is the only place that picks splits: product → `ProductArtist` (else release merch splits); song → `SongCollaborator` (else `ReleaseArtist`); otherwise `ReleaseArtist`.
- Split validation, saving, inheriting and access checks live in `utils/songSplits.ts`. The API uses decimals (0–1); the UI converts to and from percentages. A type may not total more than 100% per song.
- Splits belong to the song, so a song on several releases shares them. Changing release splits does **not** update songs; use "Re-inherit from release" on `/financial/release/:id` (same idea as merch).
- **Non-admins can never set splits**, on songs or releases; the API ignores any percentages they send. Their song edits keep existing splits, new release artists take the release's splits (0% if that would pass 100%), and other new collaborators start at 0%. They can't change collaborators once a song is on more than one release.
- Release splits (`utils/releaseSplits.ts`): when a non-admin changes a draft's artists, default splits (50% divided equally) are divided again. If an admin set the splits, they are kept and new artists start at 0%.
- Song splits are only returned to admins and to users whose artist collaborates on that song. Pass song JSON through `hideRestrictedSplits()` in any new endpoint that returns collaborators.
- Recuperable expenses stay at release level, including for song earnings.
- CSV import: optional song title/ISRC columns. A song that isn't matched is imported as a release-level earning, and the preview shows "—" for its song.
- Migration `20261226000001` adds the columns, removes duplicate collaborators (now unique per song) and backfills song splits from the first release each song was added to.

### Dependency Security Patches (PR #109)
- **Never run `npm audit fix --force`**: it proposes downgrading `sequelize` to 3.30 and `@tensorflow/tfjs-node` to 0.1.11.
- **API `tar` override must stay on 7.x**: `tar` 8 breaks the `tfjs-node` installer (`tar.x()` returns a promise, not a stream) and needs Node 22. npm hides the failure (optional dependency) and audio analysis silently falls back to pure JS. After changing it, verify with `node -e "require('@tensorflow/tfjs-node')"`. The remaining API high findings come from this.
- `vite` and `http-proxy-middleware` are exact overrides in `label-dashboard-web` and `ticketing-app` because Angular 20 pins vulnerable versions. Remove them when upgrading Angular.
- `beasties`, `semver@^7.0.0`, `terser`, `sockjs`, `ignore-walk`, `@tufjs/models`, `@npmcli/package-json` and `cacache` overrides patch what Angular 20/21 pins; remove them on Angular 22 (needs Node 22, deploys use 20). Keep `minimatch`/`glob` overrides nested under their parent: karma and tailwind need the old majors.
- `deploy.sh` → `install_build_deps()` runs `npm ci` when a project's lockfile or `node_modules` changed since the last deploy install (marker: `node_modules/.deploy-lock-hash`). Stop local dev servers before deploying, since `npm ci` replaces `node_modules`.
- `bestzip` 4 (jobs) declares Node >=22 but was verified on Node 20; expect an `EBADENGINE` warning there.

### Campaigns Dashboard — Free Events + Active Stats (PR #107)
- `getFreeEventIds()` in `dashboardController.ts` decides free-only: every active ticket type is ₱0 (all types if none are active) and no confirmed paid ticket. Events with no ticket types are **not** free. Don't use `event.ticket_price`: it is 0 when ticketing is handled elsewhere.
- Called once per dashboard load for active, upcoming and event-sales IDs. The "last 5 events" query is duplicated in `getEventSalesData` and `getEventsDashboardData`; change both together or free events get labelled as paid in the charts.
- Active = published, and either `close_time` is ahead or the event (or any `event_day`) is today or later. Shares `isTodayOrLater` with the upcoming events list. `close_time` is null for "Close at event start" events, so never rely on it alone.
- **Sequelize gotcha**: spreading two objects that both have `[Op.or]` into one `where` silently drops the first. Combine them under `[Op.and]`.
- "Today" uses the API server's clock, not Manila time.

### Deploy — Lambda Jobs Skipped Without AWS (PR #113)
- Only `label-dashboard-jobs` needs the AWS CLI. In `deploy.yml` the AWS setup step has `continue-on-error`; if it fails, the run warns and passes `--skip-lambda` to `deploy.sh`.
- Such a run is still **green** while the Lambda jobs keep their old code. Check for the "Lambda jobs skipped" warning when a release changes both the API and a job.
- The repo is public, and so are its Actions logs. GitHub only hides values saved as its own secrets, and AWS Lambda commands print the function's passwords and keys. Always limit their output with `--query`.
- Only setup failures are skipped: a missing `lambda:UpdateFunctionCode` permission still fails Phase 9, after the API and sites are live.

### Deploy — Server Path Validation (PR #114)
- `deploy.sh` uses the `*_DEPLOY_PATH` values unquoted in remote `rm -rf` commands. `validate_deploy_path()` rejects spaces, quotes, wildcards, `/` and `..` before anything is built or sent. The function lives in `deploy-common.sh`, shared with each project's own `deploy.sh`. Pass any new deploy path to `require_valid_deploy_paths` in both the root and project scripts.
- It can't detect a valid path to the wrong folder. "Creating directory" in the log for an existing site means its path is wrong.

### Deploy — Build Failures Reported (PR #115)
- `deploy.sh` and `label-dashboard-jobs/deploy.sh` run under `set -e`, so `cmd; CODE=$?` never reaches `CODE=$?` when `cmd` fails: the script exits with no message. Use `if cmd; then` or `cmd || CODE=$?`, including for `wait "$pid"` and `x=$(... | grep ...)`.
- A failed build is named immediately, but the script waits for the other builds before exiting so none are left running. Failed logs are printed last.
- In `deploy.sh`, add a new parallel build to `BUILD_NAMES`, `BUILD_LOGS` and `BUILD_PIDS`, or its failure is ignored.

### Deploy — Selecting Projects
- `deploy.yml` runs the root `deploy.sh` only when every project is ticked (the AI chat service may be left out). Otherwise it runs each ticked project's own `src_new/<project>/deploy.sh`, API first. The deploy steps are duplicated in both places, so change both.
- The API runs `scripts/*-ssl-domain.sh` on the server, so both the full and the API deploy upload them (`upload_ssl_scripts` in `deploy-common.sh`).
- The certificate's domain list is only in `/home/bitnami/ssl-renew-wrapper.sh` on the frontend server. Cron runs it weekly as `bitnami`, not root, because it ends by restarting the API in that user's PM2. Never move it to `/tmp`: a restart wiped it there, and the `sync-ssl-domains` job then marked every domain `Unverified`. The path is written in both `*-ssl-domain.sh` scripts and the API (`SSL_WRAPPER_PATH`); change them together.
- `sync-ssl-domains` removes certificate names that aren't `Connected` in the dashboard, so names such as the API's own must be in its `PROTECTED_DOMAINS`. Use `DRY_RUN=true` first.

### AI Chat Service — Press Releases
- Press release drafts go API → `generateAiText()` (`utils/aiService.ts`) → `POST /generate` on `ai-chat-service`, which runs the Claude CLI. Song summaries and pitch recommendations still use Groq.
- The API passes on the user's login token, and the service checks it with `API_BASE_URL/auth/me`. Who may generate text is decided only by the guards on the API route that calls `generateAiText()`; `/generate` accepts any valid login. `AI_SERVICE_URL` (API) must match the service's `PORT`; both default to 4000, production uses 4010. Neither `.env` is deployed; create them on the server by hand. The server also needs the Claude CLI installed and logged in (or `ANTHROPIC_API_KEY`).
- Claude has no built-in tools, only the read-only lookups in `src/lookups.ts`, which use the user's own token. Never give it Bash or open-ended API access: its input contains user-entered text. API responses include bank accounts, ticket buyers, lyrics and brand credentials, so each lookup lists the fields it returns; keep it that way when adding one. Press releases get their own, smaller set, because their text is published.
- The Claude CLI adds the contents of files mentioned as `@/path` to a prompt by itself, even with no tools. `claudeEnv()` turns this off and `withoutFileMentions()` breaks up the mentions, so send every prompt through both. After updating the CLI on the server, run `node check-file-mentions.js` in the service's folder (locally: `npm run check:files`).
- If the lookup tool can't start, press releases are still written, just without the lookups.
- The service only listens on 127.0.0.1 and has no access rules of its own, so never expose it. Everything goes through the API, chat included (`/api/ai-chat`, `aiChatController.ts`). Its lookups also use localhost: when the API runs on HTTPS, it accepts plain HTTP on 127.0.0.1:`HTTP_PORT` as well, because the certificate isn't valid for localhost.
- The production web server is Apache, not nginx.
- The root `deploy.sh` builds the service, then calls its own `deploy.sh`, so its server steps live only there. It runs after the sites are live so a failure can't leave them in maintenance mode.

### AI Chat Service — Chat
- `src/conversations.ts` keeps one Claude process open per active conversation, because starting one is slow. It holds the token it was started with, so a new login starts a new process. Closed processes are resumed from Claude's session file, which is deleted when the conversation is reset or forgotten.
- Conversations are in memory, so the service needs a single process. After a restart the chat has forgotten earlier messages, although the browser still shows them.
- Chat and press releases share one Claude login and its usage limits. Hence the hourly limit per user, and `findPage()`, which answers simple "take me to…" requests without Claude. A personal Claude plan isn't meant to power a product for others, so check Anthropic's terms before widening access.
- It is limited to admins of brands 1 and 25 by a temporary hardcoded toggle, `AI_CHAT_BRAND_IDS`, in both the API's `aiChatController.ts` (enforced) and `ai-chat.service.ts` (hides the UI).
- **Chat log**: the API saves each brand's latest 200 questions and answers in `ai_chat_log` (`utils/aiChatLog.ts`), only for users who accepted the chat's current notice. Superadmins download the log of the brand they are logged in to as a CSV at `/admin/tools/ai-chat-log`. Never add a user, conversation, exact time or sequential ID to it, and don't log the user per message elsewhere, since entries could then be matched to people. If what is kept changes, update the notice in `ai-chat.component.html` and the Ask Spindly section of spindly.app's privacy policy, and raise `NOTICE_VERSION` in both `utils/aiChatLog.ts` and `ai-chat.service.ts` so that users are asked again.
- The rules and page list are in `chat-workspace/CLAUDE.md`. The service adds it to the system prompt at startup, because Claude mostly ignored it when it was only auto-loaded; restart after editing. Lookups add up amounts in code, since Claude makes mistakes with long lists.

### Support Chat (Tawk.to)
- Tawk allows one widget per page, so the support chat runs in a frame (`assets/support-chat.html`) and the public button is loaded by `SupportChatService`, not `index.html`. Only hide the frame, never move or remove it while in use: that ends the connection.
- Everyone who is logged in gets it through the Ask Spindly icon. Users without the AI chat (`AI_CHAT_BRAND_IDS`) go straight to it. Tawk's own button only shows on the login page and public pages, where Ask Spindly can't work, so texts there say "chat widget".
- It needs `TAWK_API_KEY` in the API `.env` and Secure Mode on in Tawk. Without the key, it shows the support email address.
- Send the label, page and question with `Tawk_API.login()`. With Secure Mode on, a separate `setAttributes` call fails with `UNAUTHORIZED_API_CALL`. Log in only once, because each login restarts the chat.
- End a session only with `AuthService.logout()`, also in guards. Removing the token by hand leaves the user's support chat on the login page. After a logout, the page reloads once if support was used, because Tawk keeps the chat in memory.
- Tawk's Cloudflare blocks automated browsers, so test it by hand.

### Superadmin — User IDs, Not Email
- Superadmins are the user IDs in the API env var `SUPERADMIN_USER_IDS` (comma-separated). Always check with `isSuperAdmin()` in `utils/superadmin.ts`; never compare emails, which are not unique across brands or always verified.
- If it is missing, nobody is superadmin and the API logs a warning at startup. Each brand has its own user record, so list every record that needs access.
- `ADMIN_EMAIL` is only the recipient for system alerts.


### Brand — Only a Few Fields in JSON
- When a brand is turned into JSON, including inside other records, `Brand.get()` keeps only `JSON_FIELDS` (`models/Brand.ts`). If an endpoint needs another field, name it in that response instead of extending the list: many of these responses go to non-admins.
- Read other fields from the model instance, never from `toJSON()` or `get({ plain: true })`, where they are missing. `raw: true` queries skip the model, so list their `attributes`.

### Large Uploads — Never in Memory
- The API server has 512 MB of RAM. Use `tempDiskStorage` (`utils/uploadTemp.ts`) for anything large, stream it, and delete it with `removeTempFile`. Queued background jobs must hold file paths, not buffers.
- Essentia and TF.js must only run in `audioAnalysisWorker.ts` (a child process): their memory is not given back and they block the event loop. `AUDIO_MOOD_ANALYSIS=off` in the API `.env` skips mood scoring, which needs about 300 MB.
- Master uploads answer `409 UPLOADS_BUSY` when all slots (`MAX_MASTER_UPLOADS`, default 2, one per label) are taken, and `SongService.uploadAudio` retries. Don't use 503 or 429: the dashboard's interceptor shows those as a lost connection or an error.
- Slots and queues are held in API memory, so they need a single API process. Songs waiting for analysis are lost on a restart.

### Song Audio Analysis Lambda (Mood)
- The API works out tempo, key etc. right after an upload. With `AUDIO_MOOD_ANALYSIS=off`, mood is left to `label-dashboard-jobs/song-audio-analysis`, which runs once a day: it gets songs with an MP3 but no `audio_mood` from `/api/system/songs-without-mood` and posts each result to `/api/system/song-mood`.
- So `audio_mood` must be cleared whenever a song's audio changes, or the old mood stays.
- The job has its own copy of `extractMoodScores()` in the API's `utils/audioFeatures.ts`, on WASM instead of ffmpeg and tfjs-node (too large for a Lambda zip). Change both together and compare their results on stereo, mono and 48 kHz files.
- The function must exist in AWS before the jobs are deployed: `deploy.sh` only updates code, and a missing function fails the deploy.

### Security Log
- `utils/securityLog.ts` records who opens, exports or changes sensitive data, from the central `RULES` list and not in controllers. When adding a route that shows bank accounts, ticket buyers, payouts, earnings or master files, or that changes access, add a rule for it. 403s, and 404s on a record ID, are logged for every route.
- It holds only what was accessed. Never add the data itself, or fields from the query or body other than the IDs in `DETAIL_IDS`.
- Requests from the AI chat are skipped on purpose (`isFromAiChat`): together with `ai_chat_log`, they would show who asked what, which the chat promises not to record.
- Every alert email uses `sendSecurityAlertEmail()` and the one `security_alert_email` template. Payout account changes have a single notice, `notifyPayoutAccountChange()`, called by the controllers: call it from any new route that changes one, and don't add a second notice.
- There is one sign-in email, sent only for a new network, from a `LoginAttempt` `afterCreate` hook (`bulkCreate` would skip it). It relies on `req.ip` being the visitor's: adding a CDN or second proxy needs a new `trust proxy` value, or new networks go unnoticed. If the address is private or missing, every login sends the email.
- Emails show account numbers only through `maskAccountNumber()`.
- Repeat-alert limits are held in API memory, so they need a single API process.
