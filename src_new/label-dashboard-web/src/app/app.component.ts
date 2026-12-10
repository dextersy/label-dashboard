import { Component, OnInit, OnDestroy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterOutlet, Router, NavigationEnd } from '@angular/router';
import { Subscription } from 'rxjs';
import { SidebarComponent } from './shared/sidebar/sidebar.component';
import { NavbarComponent } from './shared/navbar/navbar.component';
import { GlobalNotificationComponent } from './components/global-notification/global-notification.component';
import { ConnectionOverlayComponent } from './components/connection-overlay/connection-overlay.component';
import { AppNotificationBannerComponent } from './components/shared/app-notification-banner/app-notification-banner.component';
import { ConfirmationDialogComponent } from './components/shared/confirmation-dialog/confirmation-dialog.component';
import { EventPublishedModalComponent } from './components/shared/event-published-modal/event-published-modal.component';
import { ReleaseSubmittedModalComponent } from './components/shared/release-submitted-modal/release-submitted-modal.component';
import { AudioPlayerPopupComponent } from './components/shared/audio-player-popup/audio-player-popup.component';
import { OnboardingComponent } from './components/onboarding/onboarding.component';
import { AiChatComponent } from './components/ai-chat/ai-chat.component';
import { UpgradePlanModalComponent } from './components/shared/upgrade-plan-modal/upgrade-plan-modal.component';
import { VinylSpinnerComponent } from './components/shared/vinyl-spinner/vinyl-spinner.component';
import { BrandService } from './services/brand.service';
import { AuthService } from './services/auth.service';
import { AdminService, SublabelCompletionEvent } from './services/admin.service';
import { NotificationService } from './services/notification.service';
import { SidebarService } from './services/sidebar.service';
import { ConnectionMonitorService } from './services/connection-monitor.service';
import { AppNotificationService } from './services/app-notification.service';
import { OnboardingService } from './services/onboarding.service';
import { WorkspaceService, WorkspaceType } from './services/workspace.service';
import { PendingInviteNotificationProvider } from './services/notification-providers/pending-invite-notification.provider';
import { filter } from 'rxjs/operators';

@Component({
    selector: 'app-root',
    imports: [CommonModule, RouterOutlet, SidebarComponent, NavbarComponent, GlobalNotificationComponent, ConnectionOverlayComponent, AppNotificationBannerComponent, ConfirmationDialogComponent, EventPublishedModalComponent, ReleaseSubmittedModalComponent, AudioPlayerPopupComponent, OnboardingComponent, UpgradePlanModalComponent, VinylSpinnerComponent, AiChatComponent],
    templateUrl: './app.component.html',
    styleUrl: './app.component.scss'
})
export class AppComponent implements OnInit, OnDestroy {
  title = 'label-dashboard-web';
  currentRoute = '';
  brandLoaded = false;
  sidebarOpen = false;
  private subscriptions: Subscription[] = [];

  constructor(
    private router: Router,
    private brandService: BrandService,
    public authService: AuthService,
    private adminService: AdminService,
    private notificationService: NotificationService,
    private sidebarService: SidebarService,
    private connectionMonitor: ConnectionMonitorService,
    private appNotificationService: AppNotificationService,
    private onboardingService: OnboardingService,
    private workspaceService: WorkspaceService,
    private pendingInviteProvider: PendingInviteNotificationProvider
  ) {
    // Register notification providers
    this.appNotificationService.registerProvider(this.pendingInviteProvider);
  }

  ngOnInit(): void {
    // Handle auth_token from unified login redirect (spindly.app SSO handoff).
    // Must run before Angular routing so the token isn't lost when '' redirects to /login.
    const urlParams = new URLSearchParams(window.location.search);
    const ssoToken = urlParams.get('auth_token');
    if (ssoToken) {
      localStorage.setItem('auth_token', ssoToken);
      // Remove token from URL immediately to keep it out of browser history
      history.replaceState({}, '', window.location.pathname);
    }

    // Initialize brand information before anything else
    this.brandService.loadBrandByDomain().subscribe({
      next: (brandSettings) => {
        this.applyBrandStyling(brandSettings);
        this.brandLoaded = true;
      },
      error: (error) => {
        console.error('Failed to load brand settings:', error);
        this.brandLoaded = true; // Allow rendering even on error to show error page

        // Check if this is a connection error vs a domain configuration error
        if (this.connectionMonitor.isConnectionError(error)) {
          // This is a connection issue - let connection monitor handle it
          this.connectionMonitor.handleConnectionError();
          // Don't redirect to domain-not-found for connection errors
        } else {
          // This is likely a real domain configuration issue
          // Don't redirect if on standalone/public pages that should work without brand settings
          const standalonePages = ['/domain-not-found', '/invite', '/admin-invite', '/admin-setup', '/public', '/press'];
          const isStandalonePage = standalonePages.some(page => window.location.pathname.startsWith(page));

          if (!isStandalonePage) {
            if (!window.location.pathname.includes('/domain-not-found')) {
              // First time redirecting to domain-not-found, capture current URL
              const currentUrl = window.location.href;
              this.router.navigate(['/domain-not-found'], {
                queryParams: { returnUrl: currentUrl }
              });
            } else {
              // Already on domain-not-found, preserve existing returnUrl
              const urlParams = new URLSearchParams(window.location.search);
              const existingReturnUrl = urlParams.get('returnUrl');
              if (existingReturnUrl) {
                this.router.navigate(['/domain-not-found'], {
                  queryParams: { returnUrl: existingReturnUrl }
                });
              } else {
                this.router.navigate(['/domain-not-found']);
              }
            }
          }
        }
      }
    });

    // Subscribe to brand settings changes for dynamic updates
    this.subscriptions.push(
      this.brandService.brandSettings$.subscribe(brandSettings => {
        if (brandSettings) {
          this.applyBrandStyling(brandSettings);
        }
      })
    );

    this.subscriptions.push(
      this.router.events
        .pipe(filter(event => event instanceof NavigationEnd))
        .subscribe((event) => {
          const url = (event as NavigationEnd).url;
          this.currentRoute = url;
          const workspace = this.getWorkspaceFromUrl(url);
          if (workspace !== null && workspace !== this.workspaceService.currentWorkspace) {
            this.workspaceService.setWorkspace(workspace);
          }
        })
    );
    
    // Global sublabel completion listener - works regardless of current page
    const completionSubscription = this.adminService.sublabelCompletion$.subscribe(
      (event: SublabelCompletionEvent | null) => {
        if (event && this.authService.isLoggedIn()) {
          this.notificationService.showSuccess(`Your new label "${event.sublabelName}" is ready!`);
        }
      }
    );
    this.subscriptions.push(completionSubscription);
    
    // Subscribe to sidebar state for wrapper class binding
    const sidebarSubscription = this.sidebarService.isOpen$.subscribe(isOpen => {
      this.sidebarOpen = isOpen;
    });
    this.subscriptions.push(sidebarSubscription);

    // Initialize onboarding on actual login events only — not on app startup.
    // loginSuccess$ is a plain Subject (not a BehaviorSubject) so it never replays
    // a stored value, meaning it won't fire while the user is still on the login page.
    const authSubscription = this.authService.loginSuccess$.subscribe(user => {
      const currentBrandId = this.brandService.getCurrentBrandSettings()?.id;
      if (currentBrandId && user.brand_id === currentBrandId) {
        const availableWorkspaces = this.workspaceService.getAvailableWorkspaces(user.is_admin);
        this.onboardingService.initializeOnboarding(availableWorkspaces, user.is_admin);
      }
    });
    this.subscriptions.push(authSubscription);
  }
  
  ngOnDestroy(): void {
    this.subscriptions.forEach(sub => sub.unsubscribe());
  }

  private applyBrandStyling(brandSettings: any): void {
    // Apply brand color as CSS custom property
    if (brandSettings.brand_color) {
      BrandService.setCssVars(brandSettings.brand_color);
    }

    // Update page title
    if (brandSettings.name) {
      document.title = `${brandSettings.name} - Label Dashboard`;
    }

    // Update favicon if provided
    if (brandSettings.favicon_url) {
      // Check if favicon link exists, if not create it
      let favicon = document.querySelector('link[rel="icon"]') as HTMLLinkElement;
      if (!favicon) {
        favicon = document.createElement('link');
        favicon.rel = 'icon';
        document.head.appendChild(favicon);
      }
      favicon.href = brandSettings.favicon_url;
      
      // Also update shortcut icon if it exists
      const shortcutIcon = document.querySelector('link[rel="shortcut icon"]') as HTMLLinkElement;
      if (shortcutIcon) {
        shortcutIcon.href = brandSettings.favicon_url;
      }
    }
  }

  private getWorkspaceFromUrl(url: string): WorkspaceType | null {
    const path = url.split('?')[0];
    if (path.startsWith('/admin')) return 'admin';
    if (path.startsWith('/campaigns')) return 'campaigns';
    if (path.startsWith('/labels')) return 'labels';
    if (path.startsWith('/merch')) return 'merch';
    // Routes that belong to the music workspace
    if (path === '/dashboard' || path.startsWith('/artist') || path.startsWith('/releases') || path.startsWith('/financial') || path.startsWith('/events') || path.startsWith('/team')) return 'music';
    // Routes that are workspace-agnostic (e.g. /profile) — preserve current workspace
    return null;
  }

  isStandalonePage(): boolean {
    const standaloneRoutes = ['/login', '/domain-not-found', '/forgot-password', '/reset-password', '/set-profile'];
    const standaloneRoutePrefixes = ['/invite', '/public', '/artist/epk/preview', '/press'];

    // Strip query params before matching
    const urlPath = this.router.url.split('?')[0];

    // Check exact matches
    if (standaloneRoutes.includes(urlPath) || urlPath === '/') {
      return true;
    }

    // Check route prefixes (for routes like /invite/accept and /public)
    if (standaloneRoutePrefixes.some(prefix => urlPath.startsWith(prefix))) {
      return true;
    }

    // Check auth status
    return !this.authService.isLoggedIn();
  }
}
