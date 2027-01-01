import { Routes } from '@angular/router';
import { LoginComponent } from './pages/login/login.component';
import { DashboardComponent } from './pages/dashboard/dashboard.component';
import { ArtistComponent } from './pages/artist/artist.component';
import { SelectArtistComponent } from './pages/select-artist/select-artist.component';
import { AddNewArtistComponent } from './pages/artist/add-new-artist/add-new-artist.component';
import { FinancialComponent } from './pages/financial/financial.component';
import { EventsComponent } from './pages/events/events.component';
import { EventsDashboardComponent } from './pages/events-dashboard/events-dashboard.component';
import { EventFormComponent } from './pages/event-form/event-form.component';
import { FundraisersComponent } from './pages/fundraisers/fundraisers.component';
import { FundraiserFormComponent } from './pages/fundraiser-form/fundraiser-form.component';
import { ReleaseSubmissionComponent } from './pages/music/release-submission/release-submission.component';
import { AdminComponent } from './pages/admin/admin.component';
import { LabelFinanceTabComponent } from './pages/admin/components/label-finance-tab.component';
import { LabelsComponent } from './pages/labels/labels.component';
import { LabelsSubLabelsComponent } from './pages/labels/sublabels/sublabels.component';
import { DomainNotFoundComponent } from './pages/domain-not-found/domain-not-found.component';
import { ForgotPasswordComponent } from './pages/forgot-password/forgot-password.component';
import { ResetPasswordComponent } from './pages/reset-password/reset-password.component';
import { SetProfileComponent } from './pages/set-profile/set-profile.component';
import { GoogleCallbackComponent } from './pages/google-callback/google-callback.component';
import { InviteComponent } from './pages/invite/invite.component';
import { AdminInviteComponent } from './pages/admin-invite/admin-invite.component';
import { AdminSetupComponent } from './pages/admin-setup/admin-setup.component';
import { ProfileComponent } from './pages/profile/profile.component';
import { CustomTicketComponent } from './pages/events/custom-ticket/custom-ticket.component';
import { TicketBuyComponent } from './pages/public/ticket-buy/ticket-buy.component';
import { TicketSuccessComponent } from './pages/public/ticket-success/ticket-success.component';
import { TicketVerifyComponent } from './pages/public/ticket-verify/ticket-verify.component';
import { PublicEventsComponent } from './pages/public/public-events/public-events.component';
import { ArtistEPKComponent } from './pages/public/artist-epk/artist-epk.component';
import { ArtistRegisterComponent } from './pages/public/artist-register/artist-register.component';
import { ReleasePlayerComponent } from './pages/public/release-player/release-player.component';
import { FundraiserComponent } from './pages/public/fundraiser/fundraiser.component';
import { DonationSuccessComponent } from './pages/public/donation-success/donation-success.component';
import { authGuard } from './guards/auth.guard';
import { adminGuard } from './guards/admin.guard';
import { AiChatLogComponent } from './pages/admin/ai-chat-log/ai-chat-log.component';
import { SecurityLogComponent } from './pages/admin/security-log/security-log.component';
import { superadminGuard } from './guards/superadmin.guard';
import { artistSelectedGuard } from './guards/artist-selected.guard';
import { SyncLicensingComponent } from './pages/sync-licensing/sync-licensing.component';
import { PressCampaignsComponent } from './pages/press-campaigns/press-campaigns.component';
import { PressCampaignPublicComponent } from './pages/press-campaign-public/press-campaign-public.component';
import { LabelSetupComponent } from './pages/labels/label-setup/label-setup.component';
import { LabelSubscriptionComponent } from './pages/labels/label-subscription/label-subscription.component';
import { LabelIntegrationsComponent } from './pages/labels/label-integrations/label-integrations.component';
import { PlanManagementComponent } from './pages/labels/plan-management/plan-management.component';
import { LabelsDashboardComponent } from './pages/labels/labels-dashboard/labels-dashboard.component';
import { LabelsDiscographyComponent } from './pages/labels/labels-discography/labels-discography.component';
import { SongSplitsPageComponent } from './pages/financial/song-splits-page/song-splits-page.component';
import { canDeactivateUnsavedChanges } from './guards/unsaved-changes.guard';
import { MerchComponent } from './pages/merch/merch.component';
import { MerchDashboardComponent } from './pages/merch/merch-dashboard/merch-dashboard.component';
import { ProductFormComponent } from './pages/merch/product-form/product-form.component';
import { MerchSalesComponent } from './pages/merch/merch-sales/merch-sales.component';
import { MerchCategoriesComponent } from './pages/merch/merch-categories/merch-categories.component';
import { MerchLocationsComponent } from './pages/merch/merch-locations/merch-locations.component';
import { MerchIntegrationsComponent } from './pages/merch/merch-integrations/merch-integrations.component';
import { merchAccessGuard } from './guards/merch-access.guard';
import { campaignsAccessGuard } from './guards/campaigns-access.guard';
import { WristbandOrderReviewComponent } from './pages/events/wristband-order-review/wristband-order-review.component';
import { EventInviteComponent } from './pages/event-invite/event-invite.component';
import { EventBrandCollabInviteComponent } from './pages/event-brand-collab-invite/event-brand-collab-invite.component';
import { PressCampaignBrandCollabInviteComponent } from './pages/press-campaign-brand-collab-invite/press-campaign-brand-collab-invite.component';
import { FundraiserBrandCollabInviteComponent } from './pages/fundraiser-brand-collab-invite/fundraiser-brand-collab-invite.component';
import { PressCampaignInviteComponent } from './pages/press-campaign-invite/press-campaign-invite.component';
import { FundraiserInviteComponent } from './pages/fundraiser-invite/fundraiser-invite.component';
import { AdminAccessComponent } from './pages/admin-access/admin-access.component';
import { DashboardLayoutComponent } from './shared/dashboard-layout/dashboard-layout.component';

export const routes: Routes = [
  { path: '', redirectTo: '/login', pathMatch: 'full' },
  { path: 'login', component: LoginComponent },
  { path: 'forgot-password', component: ForgotPasswordComponent },
  { path: 'reset-password', component: ResetPasswordComponent },
  { path: 'set-profile', component: SetProfileComponent }, // No auth guard - standalone (also used for profile completion)
  { path: 'google-callback', component: GoogleCallbackComponent }, // Google OAuth callback landing page
  { path: 'invite', component: InviteComponent }, // No auth guard - standalone
  { path: 'invite/accept', component: InviteComponent }, // Legacy route - alias for /invite
  { path: 'event-invite', component: EventInviteComponent }, // No auth guard - standalone event invite flow
  { path: 'event-brand-collab-invite', component: EventBrandCollabInviteComponent }, // No auth guard - standalone brand collab invite flow
  { path: 'press-campaign-invite', component: PressCampaignInviteComponent }, // No auth guard - standalone press campaign user invite flow
  { path: 'press-campaign-brand-collab-invite', component: PressCampaignBrandCollabInviteComponent }, // No auth guard - standalone press campaign brand collab invite
  { path: 'fundraiser-invite', component: FundraiserInviteComponent }, // No auth guard - standalone fundraiser user invite flow
  { path: 'fundraiser-brand-collab-invite', component: FundraiserBrandCollabInviteComponent }, // No auth guard - standalone fundraiser brand collab invite
  { path: 'admin-invite', component: AdminInviteComponent }, // No auth guard - standalone
  { path: 'admin-setup', component: AdminSetupComponent }, // No auth guard - standalone
  { path: 'admin-access', component: AdminAccessComponent }, // No auth guard - exchanges one-time code
  
  // Public Routes (no authentication required)
  { path: 'public/events', component: PublicEventsComponent },
  { path: 'public/epk/:artist_id', component: ArtistEPKComponent },
  { path: 'public/player/:artistId/:releaseId', component: ReleasePlayerComponent },
  { path: 'public/tickets/buy/:id', component: TicketBuyComponent },
  { path: 'public/tickets/success', component: TicketSuccessComponent },
  { path: 'public/tickets/verify/:id', component: TicketVerifyComponent },
  { path: 'public/fundraiser/:id', component: FundraiserComponent },
  { path: 'public/donation/success', component: DonationSuccessComponent },
  { path: 'public/artist/register', component: ArtistRegisterComponent },

  // Public press kit pages (no auth)
  { path: 'press/:slug', component: PressCampaignPublicComponent },

  // EPK Preview (protected, but without the dashboard layout)
  { path: 'artist/epk/preview/:artist_id/:template', component: ArtistEPKComponent, canActivate: [authGuard], data: { preview: true } },
  
  // Dashboard pages: inside the layout with the navbar, sidebar and AI chat. Pages outside this group have none of those.
  {
    path: '',
    component: DashboardLayoutComponent,
    children: [
      { path: 'dashboard', component: DashboardComponent, canActivate: [authGuard, artistSelectedGuard] },
      { path: 'artist', component: SelectArtistComponent, canActivate: [authGuard] },
      { path: 'artist/new', component: AddNewArtistComponent, canActivate: [authGuard, adminGuard] },
      {
        path: 'artist',
        canActivate: [authGuard, artistSelectedGuard],
        children: [
          { path: 'profile', component: ArtistComponent, data: { tab: 'profile' }, canDeactivate: [canDeactivateUnsavedChanges] },
          { path: 'gallery', component: ArtistComponent, data: { tab: 'gallery' } },
          { path: 'epk', component: ArtistComponent, data: { tab: 'manage-epk' } },
        ]
      },
      {
        path: 'music',
        canActivate: [authGuard, artistSelectedGuard],
        children: [
          { path: '', redirectTo: 'releases', pathMatch: 'full' },
          { path: 'releases', component: ArtistComponent, data: { tab: 'releases' } },
          { path: 'releases/new', component: ReleaseSubmissionComponent, canDeactivate: [canDeactivateUnsavedChanges] },
          { path: 'releases/edit/:id', component: ReleaseSubmissionComponent, canDeactivate: [canDeactivateUnsavedChanges] }
        ]
      },
      // Sync Licensing (admin only, not artist-specific)
      { path: 'campaigns/sync-licensing', component: SyncLicensingComponent, canActivate: [adminGuard] },

      // Press Campaigns (admins + invited collaborators)
      { path: 'campaigns/press', component: PressCampaignsComponent, canActivate: [campaignsAccessGuard] },
      { path: 'team', component: ArtistComponent, canActivate: [authGuard, artistSelectedGuard], data: { tab: 'team' } },
      { 
        path: 'financial', 
        canActivate: [authGuard],
        children: [
          { path: '', redirectTo: 'summary', pathMatch: 'full' },
          { path: 'summary', component: FinancialComponent, data: { tab: 'summary' } },
          { path: 'documents', component: FinancialComponent, data: { tab: 'documents' } },
          { path: 'earnings', component: FinancialComponent, data: { tab: 'earnings' } },
          { path: 'earnings/new', component: FinancialComponent, canActivate: [adminGuard], data: { tab: 'new-earning' } },
          { path: 'royalties', component: FinancialComponent, data: { tab: 'royalties' } },
          { path: 'royalties/new', component: FinancialComponent, canActivate: [adminGuard], data: { tab: 'new-royalty' } },
          { path: 'payments', component: FinancialComponent, data: { tab: 'payments' } },
          { path: 'payments/new', component: FinancialComponent, canActivate: [adminGuard], data: { tab: 'new-payment' } },
          { path: 'payments/new/:amount', component: FinancialComponent, canActivate: [adminGuard], data: { tab: 'new-payment' } },
          { path: 'release', component: FinancialComponent, data: { tab: 'release' } },
          { path: 'release/:id', component: SongSplitsPageComponent, canDeactivate: [canDeactivateUnsavedChanges] }
        ]
      },
      { path: 'profile', component: ProfileComponent, canActivate: [authGuard], canDeactivate: [canDeactivateUnsavedChanges] },

      // Merch workspace
      {
        path: 'merch',
        canActivate: [merchAccessGuard],
        children: [
          { path: '', redirectTo: 'dashboard', pathMatch: 'full' },
          { path: 'dashboard', component: MerchDashboardComponent },
          { path: 'products', component: MerchComponent, data: { tab: 'products' } },
          { path: 'sales', component: MerchSalesComponent },
          { path: 'products/new', component: ProductFormComponent, canActivate: [adminGuard] },
          { path: 'products/:id', component: MerchComponent, data: { tab: 'product-detail' } },
          { path: 'products/:id/gallery', component: MerchComponent, data: { tab: 'product-gallery' } },
          { path: 'products/:id/sales', component: MerchComponent, data: { tab: 'product-sales' } },
          { path: 'products/:id/variants', component: MerchComponent, data: { tab: 'product-variants' } },
          { path: 'products/:id/inventory', component: MerchComponent, data: { tab: 'product-inventory' } },
          { path: 'products/:id/integrations', component: MerchComponent, canActivate: [adminGuard], data: { tab: 'product-integrations' } },
          { path: 'products/:id/edit', component: ProductFormComponent, canActivate: [adminGuard] },
          { path: 'categories', component: MerchCategoriesComponent, canActivate: [adminGuard] },
          { path: 'locations', component: MerchLocationsComponent, canActivate: [adminGuard] },
          { path: 'integrations', component: MerchIntegrationsComponent, canActivate: [adminGuard] },
        ]
      },

      // Campaigns workspace (Events + Fundraisers)
      {
        path: 'campaigns',
        canActivate: [campaignsAccessGuard],
        children: [
          { path: '', redirectTo: 'dashboard', pathMatch: 'full' },
          { path: 'dashboard', component: EventsDashboardComponent },
          // Events
          { path: 'events', redirectTo: 'events/details', pathMatch: 'full' },
          { path: 'events/dashboard', redirectTo: '/campaigns/dashboard', pathMatch: 'full' }, // Legacy redirect
          { path: 'events/new', component: EventFormComponent, canDeactivate: [canDeactivateUnsavedChanges] },
          { path: 'events/details', component: EventsComponent, data: { tab: 'details' }, canDeactivate: [canDeactivateUnsavedChanges] },
          { path: 'events/tickets', component: EventsComponent, data: { tab: 'tickets' } },
          { path: 'events/walk-ins', component: EventsComponent, data: { tab: 'walk-ins' } },
          { path: 'events/abandoned', component: EventsComponent, data: { tab: 'abandoned' } },
          { path: 'events/referrals', component: EventsComponent, data: { tab: 'referrals' } },
          { path: 'events/walk-in', redirectTo: 'events/walk-ins', pathMatch: 'full' },
          { path: 'events/email', component: EventsComponent, data: { tab: 'email' } },
          { path: 'events/listing', component: EventsComponent, data: { tab: 'listing' } },
          { path: 'events/access', component: EventsComponent, data: { tab: 'access' } },
          { path: 'events/custom-ticket', component: CustomTicketComponent },
          { path: 'events/add-ons', component: EventsComponent, data: { tab: 'add-ons' } },
          { path: 'events/wristband-order-review', component: WristbandOrderReviewComponent, canActivate: [adminGuard] },
          // Fundraisers
          { path: 'fundraisers', redirectTo: 'fundraisers/details', pathMatch: 'full' },
          { path: 'fundraisers/new', component: FundraiserFormComponent, canActivate: [adminGuard], canDeactivate: [canDeactivateUnsavedChanges] },
          { path: 'fundraisers/details', component: FundraiserFormComponent, canDeactivate: [canDeactivateUnsavedChanges] },
          { path: 'fundraisers/donations', component: FundraisersComponent, data: { tab: 'donations' } }
        ]
      },

      // Legacy events routes - redirect to campaigns
      { path: 'events', redirectTo: 'campaigns/events', pathMatch: 'full' },
      { path: 'events/dashboard', redirectTo: 'campaigns/dashboard', pathMatch: 'full' },
      { path: 'events/new', redirectTo: 'campaigns/events/new', pathMatch: 'full' },
      { path: 'events/details', redirectTo: 'campaigns/events/details', pathMatch: 'full' },
      { path: 'events/tickets', redirectTo: 'campaigns/events/tickets', pathMatch: 'full' },
      { path: 'events/abandoned', redirectTo: 'campaigns/events/abandoned', pathMatch: 'full' },
      { path: 'events/referrals', redirectTo: 'campaigns/events/referrals', pathMatch: 'full' },
      { path: 'events/email', redirectTo: 'campaigns/events/email', pathMatch: 'full' },
      { path: 'events/listing', redirectTo: 'campaigns/events/listing', pathMatch: 'full' },
      { path: 'events/access', redirectTo: 'campaigns/events/access', pathMatch: 'full' },
      { path: 'events/custom-ticket', redirectTo: 'campaigns/events/custom-ticket', pathMatch: 'full' },

      {
        path: 'admin',
        canActivate: [adminGuard],
        children: [
          { path: '', redirectTo: 'users', pathMatch: 'full' },
          { path: 'settings', redirectTo: '/labels/setup', pathMatch: 'full' },
          { path: 'reports/music-earnings', redirectTo: '/labels/reports/music-earnings', pathMatch: 'full' },
          { path: 'reports/artist-balances', redirectTo: '/labels/reports/artist-balances', pathMatch: 'full' },
          { path: 'reports/payments-royalties', redirectTo: '/labels/reports/payments-royalties', pathMatch: 'full' },
          { path: 'reports/recuperable-expense-balance', redirectTo: '/labels/reports/recuperable-expense-balance', pathMatch: 'full' },
          { path: 'tools/email-logs', component: AdminComponent, data: { tab: 'tools-email-logs' } },
          { path: 'tools/bulk-add-earnings', component: AdminComponent, data: { tab: 'tools-bulk-add-earnings' } },
          { path: 'tools/ai-chat-log', component: AiChatLogComponent, canActivate: [superadminGuard] },
          { path: 'tools/security-log', component: SecurityLogComponent, canActivate: [superadminGuard] },
          { path: 'users', component: AdminComponent, data: { tab: 'users' } },
          { path: 'integrations', component: LabelIntegrationsComponent, canDeactivate: [canDeactivateUnsavedChanges] },
          { path: 'subscription', component: LabelSubscriptionComponent },
          { path: 'plans', component: PlanManagementComponent, canActivate: [superadminGuard] }
        ]
      },

      // Labels workspace
      {
        path: 'labels',
        canActivate: [adminGuard],
        children: [
          { path: '', redirectTo: 'dashboard', pathMatch: 'full' },
          { path: 'dashboard', component: LabelsDashboardComponent },
          { path: 'discography', component: LabelsDiscographyComponent },
          { path: 'earnings', component: LabelsComponent },
          { path: 'sublabels', component: LabelsSubLabelsComponent },
          { path: 'setup', component: LabelSetupComponent, canDeactivate: [canDeactivateUnsavedChanges] },
          { path: 'reports/music-earnings', component: AdminComponent, data: { tab: 'reports-music-earnings' } },
          { path: 'reports/artist-balances', component: AdminComponent, data: { tab: 'reports-artist-balances' } },
          { path: 'reports/payments-royalties', component: AdminComponent, data: { tab: 'reports-payments-royalties' } },
          { path: 'reports/recuperable-expense-balance', component: AdminComponent, data: { tab: 'reports-recuperable-expense-balance' } },
        ]
      },
    ]
  },

  { path: 'domain-not-found', component: DomainNotFoundComponent },
  { path: '**', redirectTo: '/login' }
];
