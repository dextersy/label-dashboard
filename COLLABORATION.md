# Collaboration Feature Pattern

Covers: Events, Press Campaigns, Fundraisers (and any future entity types).

## Two Collaboration Types

1. **User access** — individual users invited by email with role (viewer|manager)
2. **Brand collaboration** — entire brands invited, accepted by a brand admin

## Database

**Tables** (one pair per entity type): `{entity}_access` / `{entity}_brand_collaborations`

**Access table PK**: Composite `(entity_id, user_id)`. **Do NOT add `primaryKey: true` to individual columns** in Sequelize model or migration — define composite PK only via raw `ALTER TABLE ADD PRIMARY KEY (x, y)`. Doing both causes a PostgreSQL conflict.

`user_id` must be NOT NULL (a placeholder User record is always created before the access row). `onDelete: CASCADE`.

Brand collab migrations: clean up ENUMs in `down()` with `DROP TYPE IF EXISTS`.

## Controller Exports

**Access controller** (per entity): `listCollaborators`, `inviteCollaborator`, `revokeCollaborator`, `acceptInvite`, `setupInviteProfile`, `resendCollaboratorInvite`, `updateCollaboratorRole`, `leave[Entity]`, `getInviteInfo`

**Brand collab controller**: `listBrandCollaborators`, `inviteBrandCollaborator`, `revokeBrandCollaborator`, `getBrandCollabInviteInfo`, `acceptBrandCollabInvite`, `searchBrands`, `resendBrandCollabInvite`, `updateBrandCollabRole`

## Key Gotchas

**`revokeCollaborator` cross-entity cleanup**: Always use `removePlaceholderUser()` (`utils/collaboratorUtils.ts`). It only deletes users that were purely invite placeholders: no password, Google sign-in, admin role or other access. A new entity type's access table must be added to its check.

**Invite hashes are credentials**: `/accept` swaps a hash for a login token. Never return `invite_hash` from list endpoints. The email log is readable by admins too: `removeLinkTokens()` (`emailService.ts`) strips links with `hash=`, `token=`, `code=` or `link=`, so don't use another parameter name.

**`setupInviteProfile` is public**: reject it when `isAccountSetUp(user)`, or an invite link can reset a real account's password. Accept uses the same check: people who only sign in with Google have no password, so `hasPassword()` treats them as new.

**Missing domains**: get the link's address with `findBrandFrontendUrl()` and return 400 if it is null, before saving the invite.

**Invite email**: match users with `findBrandUserByEmail()` (case-insensitive). `sendBrandedEmail` returns `false` on failure instead of throwing; pass it on as `email_sent`.

**Ticketing sub-brands** are intentionally excluded from press campaign and fundraiser invites (search and invite endpoint). ticketing-app has no page for either.

**`setupInviteProfile` stale JWT**: Call `await user.reload()` after `user.update(...)` before signing JWT — Sequelize `update` doesn't refresh the in-memory instance.

## Frontend Invite Pages (two per entity type)

Both registered in `app.routes.ts` with no auth guard.

1. **`[entity]-invite`** — user/team-member invite landing
   - GET `/api/[entity]-access/invite-info` → POST `/api/[entity]-access/accept`
   - On `create_account`: navigate to `/set-profile?[entity]_invite_hash=[hash]`
   - On `accepted`: store token + navigate to entity list page

2. **`[entity]-brand-collab-invite`** — brand collab landing
   - Requires login; redirects to `/login?url=...` if not authenticated
   - GET `/api/[entity]-brand-collab/invite-info` → POST `/api/[entity]-brand-collab/accept`
   - Redirect after success: entity list page (never a parameterless detail route)

## `set-profile` Integration

When adding a new entity invite type, extend `set-profile.component.ts`:
1. Add hash property (e.g. `fundraiserInviteHash`)
2. Read from `queryParams` in `ngOnInit`
3. Include in `hasInviteHash` check
4. Add branch in save method calling `setupXxxInviteProfile`
5. Add method to `api.service.ts` posting to `/[entity]-access/setup-profile`

## Access Tab Components (`[entity]-access-tab`)

- Implement `OnDestroy`, call `this.brandSearch$.complete()` in `ngOnDestroy` (prevent memory leak)
- Always add error handlers to `removeCollaborator` and `removeBrandCollaborator` HTTP calls
- Reuse `event_invite_email` / `event_brand_collab_invite_email` templates — pass the item's name as `event_title` and what it is as `item_type` (e.g. `'press campaign'`), or the email leaves a gap

## Leaving

Collaborators must be able to leave from the item's page. Add the entity to `CollaborationService.leave()` (`collaboration.service.ts`): non-admins call `leave[Entity]`, admins remove their whole brand through the brand collab revoke endpoint. It also sends users with nothing of that type left to a page they can still use; otherwise they are stuck in an empty campaigns workspace without navigation. Add the entity to `hasAccessTo()` there too.

## AI Chat

The chat (`src_new/ai-chat-service`) must know who can open the pages. For a new entity type, add its mark to `PAGE_LINE`, `UserContext` and `accessOf()` (`src/system-prompt.ts`), fill it from `/auth/me` in `src/index.ts`, and mark the pages in `chat-workspace/CLAUDE.md`. List endpoints also return shared items, so their lookups should add `...shared(item)`.

## Invite Hash URL Pattern

- User invite: `/[entity]-invite?hash=...`
- Brand collab invite: `/[entity]-brand-collab-invite?hash=...`

## Press Campaigns: What Collaborators Can See

Access to a campaign does **not** grant access to its linked release, event or artist.

- **Rule**: linked data shown to a collaborator = what the public press kit (`GET /press-campaigns/public/:slug`) exposes. `toPublicCampaign()` in `pressCampaignController.ts` builds both payloads. Anything not public is hidden; do not add new public endpoints for this.
- **Drafts** have no public press kit, so all linked data (including IDs, and the AI writeup prompt) is withheld. Collaborators still see the campaign's own title, writeup, photos and links.
- **Owner-only**: status, linked items, delete, WordPress, collaborator management. Status must stay owner-only: publishing a draft would expose the withheld data on the public page.
- **Managers** can edit title, writeup, photos, links and use AI drafting. **Viewers** are read-only.
- Every `/:id` route goes through `requirePressCampaignRole(minRole)` (`utils/pressCampaignAccess.ts`). Handlers use `req.campaignBrandId` (owning brand), never `req.user.brand_id`, for lookups, storage limits and S3 keys.
- Non-admin users reach `/campaigns/press` via `press_campaign_access` on `/auth/me`; `campaignsAccessGuard`, sidebar, login redirect and `WorkspaceService` all read it.
- A collaborator's writeup is sanitized on save (`sanitizeRichText`), because it is posted to the owner's WordPress site.

## Fundraisers: What Collaborators Can See

Same structure as press campaigns: `requireFundraiserRole(minRole)` (`utils/fundraiserAccess.ts`) guards every `/:id` route, handlers use `req.fundraiserBrandId`, and non-admins get in through `fundraiser_access` on `/auth/me`.

- **Viewers** see the fundraiser, totals and donations. **Managers** can also edit title, description and poster. **Owner-only**: status, creating, collaborator management.
- **Donor privacy**: collaborators see the same donor details as the owner's admins, except for anonymous donors, whose name, contact details and payment references are removed by the API (`toCollaboratorDonation`). Searching and sorting must not reveal them either.
- `/fundraisers/donations` without a `fundraiser_id` covers the caller's own brand only (admins). Shared fundraisers must be requested by ID.
- The public donation page only works on the owning brand's domain. Collaborators must use `public_url` from the API, not `window.location.origin`.
