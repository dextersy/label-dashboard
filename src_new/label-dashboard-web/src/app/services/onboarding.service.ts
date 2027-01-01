import { Injectable } from '@angular/core';
import { Router } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { distinctUntilChanged, skip } from 'rxjs/operators';
import { WorkspaceService, WorkspaceType } from './workspace.service';
import { SidebarService } from './sidebar.service';
import { BrandService } from './brand.service';
import { AuthService } from './auth.service';

export interface OnboardingWizard {
  id: string;
  name: string;
}

/** All wizard IDs that can ever be shown. Used to reset / dismiss all wizards at once. */
const ALL_WIZARD_IDS = ['welcome', 'music', 'merch', 'campaigns', 'labels'] as const;

export interface OnboardingStep {
  id: string;
  wizardId: string;
  title: string;
  description: string;
  targetElement?: string; // CSS selector for the element to highlight
  position?: 'top' | 'bottom' | 'left' | 'right' | 'center';
  showOnMobile?: boolean; // Whether to show this step on mobile
  showOnDesktop?: boolean; // Whether to show this step on desktop
  workspace?: WorkspaceType; // Which workspace to switch to for this step
  delay?: number; // Delay before showing this step (to allow workspace switch)
  requiresSidebar?: boolean; // Whether this step requires the sidebar to be open/expanded
  expandMenu?: string; // Route of a sidebar menu to expand (e.g., '/campaigns/events')
  navigateTo?: string; // Route to navigate to for this step
  clickElement?: string; // CSS selector of an element to programmatically click when this step becomes active (e.g. to open a dropdown)
  graphic?: string; // Optional mini-hero graphic identifier shown above the step title
}

@Injectable({
  providedIn: 'root'
})
export class OnboardingService {
  private showOnboardingSubject = new BehaviorSubject<boolean>(false);
  private currentStepSubject = new BehaviorSubject<number>(0);

  public showOnboarding$ = this.showOnboardingSubject.asObservable();
  public currentStep$ = this.currentStepSubject.asObservable();

  /**
   * True from the moment a wizard is due until nothing is showing or about to show, including the
   * pauses before the first wizard and between the Welcome and workspace wizards, when
   * showOnboarding$ is false. Anything that opens by itself should wait for this to be false.
   */
  private onboardingActiveSubject = new BehaviorSubject<boolean>(false);
  public onboardingActive$ = this.onboardingActiveSubject.pipe(distinctUntilChanged());
  private showTimer?: ReturnType<typeof setTimeout>;

  private steps: OnboardingStep[] = [];
  private wizards: OnboardingWizard[] = [];
  private isMobile = false;
  private availableWorkspaces: WorkspaceType[] = [];
  private isAdmin = false;

  constructor(
    private router: Router,
    private workspaceService: WorkspaceService,
    private sidebarService: SidebarService,
    private brandService: BrandService,
    private authService: AuthService
  ) {
    this.checkMobileView();
    window.addEventListener('resize', () => this.checkMobileView());

    // Lazily trigger workspace wizards when the user switches to a workspace.
    // skip(1) ignores the initial BehaviorSubject emission at subscription time.
    this.workspaceService.currentWorkspace$.pipe(
      distinctUntilChanged(),
      skip(1)
    ).subscribe(workspace => {
      this.maybeStartWorkspaceWizard(workspace);
    });
  }

  private checkMobileView(): void {
    this.isMobile = typeof window !== 'undefined' && window.innerWidth <= 991;
  }

  /**
   * Initialize onboarding for a user.
   * Only shows the Welcome wizard on login; workspace wizards are shown lazily
   * the first time the user opens each workspace.
   */
  initializeOnboarding(workspaces: WorkspaceType[], isAdmin = false): void {
    // Don't restart if the tour is already running — prevents re-init from auth
    // subscription re-emissions (e.g. token refresh) disrupting an in-progress tour.
    if (this.showOnboardingSubject.value) return;

    // Nothing meaningful to show if the user has no workspaces and isn't an admin
    if (workspaces.length === 0 && !isAdmin) return;

    this.availableWorkspaces = workspaces;
    this.isAdmin = isAdmin;
    this.setupWelcomeWizard();

    // Nothing to show — welcome wizard already completed.
    // Still check the current workspace: the subscription uses distinctUntilChanged
    // so if the user is already sitting on a workspace (loaded from localStorage),
    // no new emission fires and maybeStartWorkspaceWizard would never be called.
    if (this.steps.length === 0) {
      this.scheduleWorkspaceWizard();
      return;
    }

    // Open/expand sidebar if the first step requires it
    const firstStep = this.steps[0];
    if (firstStep?.requiresSidebar) {
      this.sidebarService.openSidebar();
    }

    // Small delay to ensure DOM is ready
    this.showAfter(1000);
  }

  /** Show the wizard that was just set up, after a delay */
  private showAfter(delay: number): void {
    this.onboardingActiveSubject.next(true);
    clearTimeout(this.showTimer);
    this.showTimer = setTimeout(() => {
      this.showTimer = undefined;
      // The user may have logged out or moved to another workspace in the meantime
      const wizardId = this.wizards[0]?.id;
      const isElsewhere = wizardId !== 'welcome' && wizardId !== this.workspaceService.currentWorkspace;
      if (!this.authService.isLoggedIn() || isElsewhere) {
        this.closeUnfinished();
        return;
      }
      this.showOnboardingSubject.next(true);
    }, delay);
  }

  /** Open the current workspace's landing page, or the first available workspace's when in admin */
  private goToLandingWorkspace(): void {
    const landingWorkspace = this.workspaceService.currentWorkspace !== 'admin'
      ? this.workspaceService.currentWorkspace
      : (this.availableWorkspaces[0] ?? 'music');
    this.workspaceService.setWorkspace(landingWorkspace);
    this.router.navigate([this.workspaceService.getWorkspaceLandingUrl(landingWorkspace)]);
  }

  /** Close without marking the wizard complete, so that it can be shown another time */
  closeUnfinished(): void {
    this.steps = [];
    this.wizards = [];
    this.showOnboardingSubject.next(false);
    this.currentStepSubject.next(0);
    this.onboardingActiveSubject.next(false);

    if (this.isMobile) {
      this.sidebarService.closeSidebar();
    }
  }

  /** After a pause, start the wizard of the workspace the user is in by then, if they still need it */
  private scheduleWorkspaceWizard(): void {
    this.onboardingActiveSubject.next(true);
    setTimeout(() => {
      this.maybeStartWorkspaceWizard(this.workspaceService.currentWorkspace);
      // Nothing left to show
      if (!this.showOnboardingSubject.value && !this.showTimer) {
        this.onboardingActiveSubject.next(false);
      }
    }, 1500);
  }

  private isWizardComplete(wizardId: string): boolean {
    return localStorage.getItem(`onboarding_wizard_${wizardId}`) === 'true';
  }

  private markWizardComplete(wizardId: string): void {
    localStorage.setItem(`onboarding_wizard_${wizardId}`, 'true');
  }

  /**
   * Build and show the Welcome wizard (runs at login).
   */
  private setupWelcomeWizard(): void {
    this.wizards = [];
    this.steps = [];

    if (this.isWizardComplete('welcome')) return;

    const welcomeSteps: OnboardingStep[] = [];
    welcomeSteps.push({
      id: 'welcome',
      wizardId: 'welcome',
      title: 'Welcome to the New Dashboard!',
      description: 'We\'ve redesigned the interface to make it easier to navigate. Let\'s take a quick tour of the new features.',
      position: 'center',
      graphic: 'welcome',
      showOnMobile: true,
      showOnDesktop: true
    });
    if (this.isAdmin) {
      this.buildAdminSteps('welcome').forEach(s => welcomeSteps.push(s));
    }
    // Only show workspace navigator step if user has multiple workspaces
    if (this.availableWorkspaces.length > 1) {
      welcomeSteps.push({
        id: 'workspace-navigator',
        wizardId: 'welcome',
        title: 'Workspace Navigator',
        description: this.isMobile
          ? 'The bottom navigation bar lets you switch between different workspaces. Each workspace has its own tools and features.'
          : 'The workspace tabs at the top let you switch between different areas. Each workspace has its own tools and features.',
        targetElement: this.isMobile ? '.mobile-bottom-nav' : '.navbar-workspace-selector',
        position: this.isMobile ? 'top' : 'bottom',
        showOnMobile: true,
        showOnDesktop: true
      });
    }

    this.wizards.push({ id: 'welcome', name: 'Welcome' });

    // Filter steps by device
    this.steps = welcomeSteps.filter(s => this.isMobile ? s.showOnMobile : s.showOnDesktop);
  }

  /**
   * Check if a workspace wizard should start and, if so, set it up and show it.
   * Called when the user switches to a workspace (and once after the welcome wizard completes).
   */
  private maybeStartWorkspaceWizard(workspace: WorkspaceType): void {
    // Don't show onboarding to unauthenticated users (e.g. on the login page)
    if (!this.authService.isLoggedIn()) return;
    // Don't interrupt a currently-running wizard
    if (this.showOnboardingSubject.value) return;
    // Don't replace a Welcome wizard that is about to show. The workspace's own wizard follows it.
    if (this.showTimer && this.wizards[0]?.id === 'welcome') return;
    // Admin workspace is covered inside the Welcome wizard — no separate wizard
    if (workspace === 'admin') return;
    // Already seen this workspace wizard
    if (this.isWizardComplete(workspace)) return;

    // availableWorkspaces is populated by initializeOnboarding (login event), but on a
    // page refresh with an existing session that event never fires. Derive on-demand instead.
    if (this.availableWorkspaces.length === 0) {
      this.isAdmin = this.authService.isAdmin();
      this.availableWorkspaces = this.workspaceService.getAvailableWorkspaces(this.isAdmin);
    }
    // Not an available workspace for this user
    if (!this.availableWorkspaces.includes(workspace)) return;

    // Build steps for this workspace wizard
    const steps = this.buildWorkspaceSteps(workspace);
    const filtered = steps.filter(s => this.isMobile ? s.showOnMobile : s.showOnDesktop);

    if (filtered.length === 0) {
      // Nothing meaningful to show — mark as complete silently
      this.markWizardComplete(workspace);
      return;
    }

    // Set up service state
    this.steps = filtered;
    this.wizards = [{ id: workspace, name: this.workspaceService.getWorkspaceLabel(workspace) }];
    this.currentStepSubject.next(0);

    // Open sidebar if first step requires it
    if (filtered[0]?.requiresSidebar) {
      this.sidebarService.openSidebar();
    }

    this.showAfter(600);
  }

  /**
   * Build steps for a specific workspace wizard.
   */
  private buildWorkspaceSteps(workspace: WorkspaceType): OnboardingStep[] {
    const wizardId = workspace;
    const steps: OnboardingStep[] = [];

    switch (workspace) {
      case 'music': {
        const hasArtistProfiles = this.brandService.isFeatureOn('feature_artist_profiles');
        const hasMusicReleases = this.brandService.isFeatureOn('feature_music_releases');

        // Skip music wizard entirely if both sub-features are disabled
        if (!hasArtistProfiles && !hasMusicReleases) return [];

        // Only show workspace intro if user has multiple workspaces
        if (this.availableWorkspaces.length > 1) {
          steps.push({
            id: 'music-workspace',
            wizardId,
            title: 'Music Workspace',
            description: 'The Music workspace is where you manage artists, releases, and royalties.',
            targetElement: this.isMobile ? '.mobile-workspace-btn-music' : '.workspace-tab-music',
            position: this.isMobile ? 'top' : 'bottom',
            graphic: 'music',
            workspace: 'music',
            navigateTo: this.workspaceService.getWorkspaceLandingUrl('music'),
            delay: 500,
            showOnMobile: true,
            showOnDesktop: true
          });
        }
        if (hasArtistProfiles) {
          steps.push({
            id: 'artist-selection',
            wizardId,
            title: 'Artist Selection',
            description: 'Select an artist from the sidebar to view their profile, releases, and financial information. You can switch between artists at any time.',
            targetElement: '.artist-selection-container',
            position: 'right',
            workspace: 'music',
            navigateTo: this.availableWorkspaces.length === 1
              ? this.workspaceService.getWorkspaceLandingUrl('music')
              : undefined,
            delay: 500,
            requiresSidebar: true,
            showOnMobile: true,
            showOnDesktop: true
          });
          steps.push({
            id: 'music-artist',
            wizardId,
            title: 'Artist',
            description: 'View and manage each artist\'s profile, media gallery, and Electronic Press Kit (EPK) — everything needed to represent them professionally.',
            targetElement: '.nav-menu-artist',
            position: 'right',
            workspace: 'music',
            navigateTo: '/artist/profile',
            delay: 500,
            requiresSidebar: true,
            expandMenu: '/artist',
            showOnMobile: true,
            showOnDesktop: true
          });
        }
        if (hasMusicReleases) {
          steps.push({
            id: 'music-releases',
            wizardId,
            title: 'Music',
            description: 'Browse and manage an artist\'s discography — albums, singles, and EPs — along with their release metadata.',
            targetElement: '.nav-menu-music',
            position: 'right',
            workspace: 'music',
            navigateTo: '/music/releases',
            delay: 500,
            requiresSidebar: true,
            expandMenu: '/music',
            showOnMobile: true,
            showOnDesktop: true
          });
          steps.push({
            id: 'music-financial',
            wizardId,
            title: 'Financial',
            description: 'Track earnings, royalties, payouts, and advances for each artist. Full financial transparency in one place.',
            targetElement: '.nav-menu-financial',
            position: 'right',
            workspace: 'music',
            navigateTo: '/financial/summary',
            delay: 500,
            requiresSidebar: true,
            expandMenu: '/financial',
            showOnMobile: true,
            showOnDesktop: true
          });
        }
        if (hasArtistProfiles) {
          steps.push({
            id: 'music-team',
            wizardId,
            title: 'Team',
            description: 'Manage the team members associated with each artist — add collaborators and control their access.',
            targetElement: '.nav-menu-team',
            position: 'right',
            workspace: 'music',
            navigateTo: '/team',
            delay: 500,
            requiresSidebar: true,
            showOnMobile: true,
            showOnDesktop: true
          });
        }
        break;
      }

      case 'merch': {
        // Only show workspace intro if user has multiple workspaces
        if (this.availableWorkspaces.length > 1) {
          steps.push({
            id: 'merch-workspace',
            wizardId,
            title: 'Merch Workspace',
            description: 'The Merch workspace is where you manage your merchandise catalogue, inventory, and sales.',
            targetElement: this.isMobile ? '.mobile-workspace-btn-merch' : '.workspace-tab-merch',
            position: this.isMobile ? 'top' : 'bottom',
            graphic: 'merch',
            workspace: 'merch',
            navigateTo: this.workspaceService.getWorkspaceLandingUrl('merch'),
            delay: 500,
            showOnMobile: true,
            showOnDesktop: true
          });
        }
        steps.push({
          id: 'merch-dashboard',
          wizardId,
          title: 'Merch Dashboard',
          description: 'Get a quick overview of your top-selling products, recent sales activity, and inventory levels.',
          targetElement: '.nav-menu-dashboard',
          position: 'right',
          workspace: 'merch',
          navigateTo: '/merch/dashboard',
          delay: 500,
          requiresSidebar: true,
          showOnMobile: true,
          showOnDesktop: true
        });
        steps.push({
          id: 'merch-products',
          wizardId,
          title: 'Products',
          description: 'Browse and manage your merchandise catalogue — physical products, variants, pricing, images, and inventory.',
          targetElement: '.nav-menu-products',
          position: 'right',
          workspace: 'merch',
          navigateTo: '/merch/products',
          delay: 500,
          requiresSidebar: true,
          showOnMobile: true,
          showOnDesktop: true
        });
        steps.push({
          id: 'merch-finance',
          wizardId,
          title: 'Finance',
          description: 'Track your merchandise revenue, record earnings and expenses, and get a clear picture of your merch financial performance.',
          targetElement: '.nav-menu-sales',
          position: 'right',
          workspace: 'merch',
          navigateTo: '/merch/sales',
          delay: 500,
          requiresSidebar: true,
          showOnMobile: true,
          showOnDesktop: true
        });
        if (this.isAdmin) {
          steps.push({
            id: 'merch-categories',
            wizardId,
            title: 'Categories',
            description: 'Organise your products into categories to make browsing easier and keep your catalogue tidy.',
            targetElement: '.nav-menu-categories',
            position: 'right',
            workspace: 'merch',
            navigateTo: '/merch/categories',
            delay: 500,
            requiresSidebar: true,
            showOnMobile: true,
            showOnDesktop: true
          });
          steps.push({
            id: 'merch-locations',
            wizardId,
            title: 'Locations',
            description: 'Manage the physical or virtual locations where your inventory is stored and tracked.',
            targetElement: '.nav-menu-locations',
            position: 'right',
            workspace: 'merch',
            navigateTo: '/merch/locations',
            delay: 500,
            requiresSidebar: true,
            showOnMobile: true,
            showOnDesktop: true
          });
          steps.push({
            id: 'merch-channels',
            wizardId,
            title: 'Sales Channels',
            description: 'Connect your online store channels — sync products, inventory, and orders between the dashboard and platforms like WooCommerce and Loyverse.',
            targetElement: '.nav-menu-integrations',
            position: 'right',
            workspace: 'merch',
            navigateTo: '/merch/integrations',
            delay: 500,
            requiresSidebar: true,
            showOnMobile: true,
            showOnDesktop: true
          });
        }
        break;
      }

      case 'campaigns': {
        // Only show workspace intro if user has multiple workspaces
        if (this.availableWorkspaces.length > 1) {
          steps.push({
            id: 'campaigns-workspace',
            wizardId,
            title: 'Campaigns Workspace',
            description: 'The Campaigns workspace is where you manage live events, fundraisers, tickets, and donations.',
            targetElement: this.isMobile ? '.mobile-workspace-btn-campaigns' : '.workspace-tab-campaigns',
            position: this.isMobile ? 'top' : 'bottom',
            graphic: 'events',
            workspace: 'campaigns',
            navigateTo: this.workspaceService.getWorkspaceLandingUrl('campaigns'),
            delay: 500,
            showOnMobile: true,
            showOnDesktop: true
          });
        }
        // Collaborators only see the sections shared with them; a step for a missing menu stalls the tour
        if (this.isAdmin ? this.brandService.isFeatureOn('feature_events') : this.authService.hasEventAccess()) {
          steps.push({
            id: 'events-menu',
            wizardId,
            title: 'Events Menu',
            description: 'The Events menu lets you manage your live events, ticket sales, and attendee information.',
            targetElement: '.nav-menu-events',
            position: 'right',
            workspace: 'campaigns',
            delay: 500,
            requiresSidebar: true,
            expandMenu: '/campaigns/events',
            showOnMobile: true,
            showOnDesktop: true
          });
          steps.push({
            id: 'event-selection',
            wizardId,
            title: 'Event Selection',
            description: 'Use the event selector at the top of the Events page to switch between events.' +
              (this.isAdmin ? ' Create your first event using the "New Event" button.' : ''),
            targetElement: '.event-selection-container',
            position: 'bottom',
            workspace: 'campaigns',
            navigateTo: '/campaigns/events/tickets',
            delay: 500,
            showOnMobile: true,
            showOnDesktop: true
          });
        }
        if (this.isAdmin ? this.brandService.isFeatureOn('feature_fundraisers') : this.authService.hasFundraiserAccess()) {
          steps.push({
            id: 'fundraisers-menu',
            wizardId,
            title: 'Fundraisers Menu',
            description: 'The Fundraisers menu lets you manage your fundraising campaigns and track donations.',
            targetElement: '.nav-menu-fundraisers',
            position: 'right',
            workspace: 'campaigns',
            delay: 500,
            requiresSidebar: true,
            expandMenu: '/campaigns/fundraisers',
            showOnMobile: true,
            showOnDesktop: true
          });
          steps.push({
            id: 'fundraiser-selection',
            wizardId,
            title: 'Fundraiser Selection',
            description: 'Use the fundraiser selector at the top of the Fundraisers page to switch between campaigns.' +
              (this.isAdmin ? ' Create your first fundraiser using the "New Fundraiser" button.' : ''),
            targetElement: '.fundraiser-selection-container',
            position: 'bottom',
            workspace: 'campaigns',
            navigateTo: '/campaigns/fundraisers/donations',
            delay: 500,
            showOnMobile: true,
            showOnDesktop: true
          });
        }
        if (this.isAdmin) {
          if (this.brandService.isFeatureOn('feature_sync_licensing')) {
            steps.push({
              id: 'sync-licensing',
              wizardId,
              title: 'Sync Licensing',
              description: 'Manage sync licensing opportunities — track pitches, placements, and licensing deals for your artists\' music.',
              targetElement: '.nav-menu-sync-licensing',
              position: 'right',
              workspace: 'campaigns',
              navigateTo: '/campaigns/sync-licensing',
              delay: 500,
              requiresSidebar: true,
              showOnMobile: true,
              showOnDesktop: true
            });
          }
        }
        if (this.isAdmin ? this.brandService.isFeatureOn('feature_press_campaigns') : this.authService.hasPressCampaignAccess()) {
          steps.push({
            id: 'press-campaigns',
            wizardId,
            title: 'Press Campaigns',
            description: 'Manage press campaigns for your artists — track media coverage, press contacts, and promotional outreach.',
            targetElement: '.nav-menu-press',
            position: 'right',
            workspace: 'campaigns',
            navigateTo: '/campaigns/press',
            delay: 500,
            requiresSidebar: true,
            showOnMobile: true,
            showOnDesktop: true
          });
        }
        break;
      }

      case 'labels': {
        const hasMusicWorkspace = this.brandService.isFeatureOn('feature_music_workspace');
        const hasDiscography = this.brandService.isFeatureOn('feature_music_releases');
        const hasSublabels = this.brandService.isFeatureOn('feature_sublabels');

        steps.push({
          id: 'labels-workspace',
          wizardId,
          title: 'Labels Workspace',
          description: 'The Labels workspace gives you an overview of your label\'s roster, financials, and sublabel structure.',
          targetElement: this.isMobile ? '.mobile-workspace-btn-labels' : '.workspace-tab-labels',
          position: this.isMobile ? 'top' : 'bottom',
          graphic: 'labels',
          workspace: 'labels',
          navigateTo: this.workspaceService.getWorkspaceLandingUrl('labels'),
          delay: 500,
          showOnMobile: true,
          showOnDesktop: true
        });
        if (hasMusicWorkspace) {
          steps.push({
            id: 'labels-dashboard',
            wizardId,
            title: 'Labels Dashboard',
            description: 'Get a high-level overview of all your artists\' activity, earnings, and releases across the label.',
            targetElement: '.nav-menu-dashboard',
            position: 'right',
            workspace: 'labels',
            navigateTo: '/labels/dashboard',
            delay: 500,
            requiresSidebar: true,
            showOnMobile: true,
            showOnDesktop: true
          });
        }
        if (hasDiscography) {
          steps.push({
            id: 'labels-discography',
            wizardId,
            title: 'Discography',
            description: 'Browse the full discography across all artists on the label — albums, singles, and EPs in one place.',
            targetElement: '.nav-menu-discography',
            position: 'right',
            workspace: 'labels',
            navigateTo: '/labels/discography',
            delay: 500,
            requiresSidebar: true,
            showOnMobile: true,
            showOnDesktop: true
          });
        }
        steps.push({
          id: 'labels-earnings',
          wizardId,
          title: 'Label Financials',
          description: 'View earnings and financial summaries across the entire label — track revenue, royalties, and payouts at a glance.',
          targetElement: '.nav-menu-earnings',
          position: 'right',
          workspace: 'labels',
          navigateTo: '/labels/earnings',
          delay: 500,
          requiresSidebar: true,
          showOnMobile: true,
          showOnDesktop: true
        });
        if (this.isAdmin) {
          steps.push({
            id: 'labels-reports',
            wizardId,
            title: 'Reports',
            description: 'Generate detailed financial reports across your label — music earnings, artist balances, payouts, royalties, and recuperable expenses.',
            targetElement: '.nav-menu-reports',
            position: 'right',
            workspace: 'labels',
            navigateTo: '/labels/reports/music-earnings',
            delay: 500,
            requiresSidebar: true,
            showOnMobile: true,
            showOnDesktop: true
          });
        }
        if (hasSublabels) {
          steps.push({
            id: 'labels-sublabels',
            wizardId,
            title: 'Sublabels',
            description: 'Manage sublabels under your main label — configure branding, assign artists, and track finances independently.',
            targetElement: '.nav-menu-sublabels',
            position: 'right',
            workspace: 'labels',
            navigateTo: '/labels/sublabels',
            delay: 500,
            requiresSidebar: true,
            showOnMobile: true,
            showOnDesktop: true
          });
        }
        steps.push({
          id: 'labels-settings',
          wizardId,
          title: 'Label Settings',
          description: 'Configure your label\'s branding, domain, and platform settings.',
          targetElement: '.nav-menu-setup',
          position: 'right',
          workspace: 'labels',
          navigateTo: '/labels/setup',
          delay: 500,
          requiresSidebar: true,
          showOnMobile: true,
          showOnDesktop: true
        });
        break;
      }
    }

    return steps;
  }

  private buildAdminSteps(wizardId: string): OnboardingStep[] {
    return [
      {
        id: 'admin-menu',
        wizardId,
        title: 'Accessing Administration',
        description: 'The Administration workspace is accessed through your user menu in the top-right corner. Click your name to open the menu, then select "Administration".',
        targetElement: '.user-menu',
        clickElement: '.user-menu-trigger',
        position: this.isMobile ? 'bottom' : 'left',
        workspace: 'admin',
        navigateTo: this.workspaceService.getWorkspaceLandingUrl('admin'),
        delay: 500,
        showOnMobile: true,
        showOnDesktop: true
      },
      {
        id: 'admin-workspace',
        wizardId,
        title: 'Admin Workspace',
        description: 'You\'re now in the Admin workspace — your control centre for managing users, integrations, billing, and system tools.',
        position: 'center',
        graphic: 'admin',
        workspace: 'admin',
        delay: 500,
        showOnMobile: true,
        showOnDesktop: true
      },
      {
        id: 'admin-users',
        wizardId,
        title: 'User Management',
        description: 'Manage artists, team members, and admin accounts. Invite new users and control their access levels from here.',
        targetElement: '.nav-menu-users',
        position: 'right',
        workspace: 'admin',
        navigateTo: '/admin/users',
        delay: 500,
        requiresSidebar: true,
        showOnMobile: true,
        showOnDesktop: true
      },
      {
        id: 'admin-integrations',
        wizardId,
        title: 'Integrations',
        description: 'Connect third-party services and configure platform integrations to extend the dashboard\'s capabilities.',
        targetElement: '.nav-menu-integrations',
        position: 'right',
        workspace: 'admin',
        navigateTo: '/admin/integrations',
        delay: 500,
        requiresSidebar: true,
        showOnMobile: true,
        showOnDesktop: true
      },
      {
        id: 'admin-billing',
        wizardId,
        title: 'Billing',
        description: 'View and manage your subscription plan and billing details.',
        targetElement: '.nav-menu-subscription',
        position: 'right',
        workspace: 'admin',
        navigateTo: '/admin/subscription',
        delay: 500,
        requiresSidebar: true,
        showOnMobile: true,
        showOnDesktop: true
      },
      {
        id: 'admin-tools',
        wizardId,
        title: 'Tools',
        description: 'Access platform utilities — review email logs, run bulk operations, and other administrative tools.',
        targetElement: '.nav-menu-tools',
        position: 'right',
        workspace: 'admin',
        navigateTo: '/admin/tools/email-logs',
        delay: 500,
        requiresSidebar: true,
        showOnMobile: true,
        showOnDesktop: true
      }
    ];
  }

  getSteps(): OnboardingStep[] {
    return this.steps;
  }

  getWizards(): OnboardingWizard[] {
    return this.wizards;
  }

  getCurrentStepIndex(): number {
    return this.currentStepSubject.value;
  }

  getCurrentStep(): OnboardingStep | null {
    return this.steps[this.currentStepSubject.value] || null;
  }

  getCurrentWizard(): OnboardingWizard | null {
    const step = this.getCurrentStep();
    if (!step) return null;
    return this.wizards.find(w => w.id === step.wizardId) || null;
  }

  getWizardStepIndex(): number {
    const step = this.getCurrentStep();
    if (!step) return 0;
    return this.steps.filter(s => s.wizardId === step.wizardId).indexOf(step);
  }

  getWizardTotalSteps(): number {
    const step = this.getCurrentStep();
    if (!step) return 0;
    return this.steps.filter(s => s.wizardId === step.wizardId).length;
  }

  isLastStepOfWizard(): boolean {
    return this.getWizardStepIndex() === this.getWizardTotalSteps() - 1;
  }

  isLastWizard(): boolean {
    const wizard = this.getCurrentWizard();
    if (!wizard) return true;
    return this.wizards[this.wizards.length - 1]?.id === wizard.id;
  }

  nextStep(): void {
    const currentIndex = this.currentStepSubject.value;
    const nextIndex = currentIndex + 1;
    const currentStep = this.steps[currentIndex];

    if (nextIndex < this.steps.length) {
      const nextStep = this.steps[nextIndex];

      // Mark wizard complete when crossing a wizard boundary
      if (currentStep?.wizardId && nextStep.wizardId !== currentStep.wizardId) {
        this.markWizardComplete(currentStep.wizardId);
      }

      // Switch workspace if the next step requires a different workspace
      if (nextStep.workspace) {
        this.workspaceService.setWorkspace(nextStep.workspace);
      }
      // Navigate to a specific route if required
      if (nextStep.navigateTo) {
        this.router.navigate([nextStep.navigateTo]);
      }
      // Open/expand or close sidebar based on step requirements
      if (nextStep.requiresSidebar) {
        this.sidebarService.openSidebar();
      } else if (this.isMobile) {
        // Close sidebar on mobile for steps that don't require it
        this.sidebarService.closeSidebar();
      }
      // Expand a specific menu if required - do this BEFORE updating the step
      // so the submenu animation can complete before the highlight is calculated
      if (nextStep.expandMenu) {
        setTimeout(() => {
          this.sidebarService.expandMenu(nextStep.expandMenu!);
        }, 50);
      }

      this.currentStepSubject.next(nextIndex);
    } else {
      this.completeOnboarding();
    }
  }

  previousStep(): void {
    const currentIndex = this.currentStepSubject.value;
    if (currentIndex > 0) {
      const prevStep = this.steps[currentIndex - 1];

      if (prevStep.workspace) {
        this.workspaceService.setWorkspace(prevStep.workspace);
      }
      if (prevStep.navigateTo) {
        this.router.navigate([prevStep.navigateTo]);
      }
      if (prevStep.requiresSidebar) {
        this.sidebarService.openSidebar();
      } else if (this.isMobile) {
        this.sidebarService.closeSidebar();
      }
      if (prevStep.expandMenu) {
        setTimeout(() => {
          this.sidebarService.expandMenu(prevStep.expandMenu!);
        }, 50);
      }

      this.currentStepSubject.next(currentIndex - 1);
    }
  }

  /**
   * Skip the current wizard only. Closes the overlay without marking other workspace
   * wizards complete — they will still appear when the user visits those workspaces.
   */
  skipWizard(): void {
    const currentStep = this.getCurrentStep();
    const skippedWizardId = currentStep?.wizardId;
    if (skippedWizardId) {
      this.markWizardComplete(skippedWizardId);
    }

    this.steps = [];
    this.wizards = [];
    this.showOnboardingSubject.next(false);
    this.currentStepSubject.next(0);

    // Close sidebar on mobile — onboarding may have opened it
    if (this.isMobile) {
      this.sidebarService.closeSidebar();
    }

    // If the user skipped the welcome wizard, still launch the workspace wizard
    // for the current workspace — same behaviour as completing the welcome tour.
    if (skippedWizardId === 'welcome') {
      // The tour itself takes admins to admin pages, which have no wizard of their own
      if (this.workspaceService.currentWorkspace === 'admin') {
        this.goToLandingWorkspace();
      }
      this.scheduleWorkspaceWizard();
    } else {
      this.onboardingActiveSubject.next(false);
    }
  }

  /**
   * X button — permanently dismisses all wizards so none ever re-appear.
   */
  skipOnboarding(): void {
    // Mark every possible wizard complete so workspace wizards don't re-appear later.
    // Use ALL_WIZARD_IDS so this works even on page refresh before initializeOnboarding runs.
    ALL_WIZARD_IDS.forEach(id => this.markWizardComplete(id));

    this.steps = [];
    this.wizards = [];
    this.showOnboardingSubject.next(false);
    this.currentStepSubject.next(0);
    this.onboardingActiveSubject.next(false);

    if (this.isMobile) {
      this.sidebarService.closeSidebar();
    }
  }

  completeOnboarding(): void {
    // Mark the current wizard as complete (last step clicked)
    const currentStep = this.getCurrentStep();
    const completedWizardId = currentStep?.wizardId;
    if (completedWizardId) {
      this.markWizardComplete(completedWizardId);
    }

    this.showOnboardingSubject.next(false);
    this.currentStepSubject.next(0);
    this.steps = [];
    this.wizards = [];

    // Close sidebar on mobile — onboarding may have opened it, leave the UI clean
    if (this.isMobile) {
      this.sidebarService.closeSidebar();
    }

    if (completedWizardId === 'welcome') {
      // Welcome wizard: navigate to the landing workspace and chain its wizard.
      this.goToLandingWorkspace();
      this.scheduleWorkspaceWizard();
      return;
    }

    this.onboardingActiveSubject.next(false);
    if (completedWizardId) {
      // Workspace wizard: return to the workspace's default landing page so the user
      // isn't left on whatever deep page the last step navigated to.
      const workspace = completedWizardId as WorkspaceType;
      this.router.navigate([this.workspaceService.getWorkspaceLandingUrl(workspace)]);
    }
  }

  resetOnboarding(): void {
    // Clear all per-wizard flags (welcome + all workspaces) so the full tour can be replayed
    ALL_WIZARD_IDS.forEach(id => localStorage.removeItem(`onboarding_wizard_${id}`));
    this.currentStepSubject.next(0);
    this.steps = [];
    this.wizards = [];
  }
}
