import { Component, OnInit, OnDestroy, HostListener } from '@angular/core';
import { Router, RouterModule, NavigationEnd } from '@angular/router';
import { CommonModule } from '@angular/common';
import { BrandService, BrandSettings } from '../../services/brand.service';
import { SidebarService } from '../../services/sidebar.service';
import { AuthService } from '../../services/auth.service';
import { ArtistStateService } from '../../services/artist-state.service';
import { WorkspaceService, WorkspaceType, WorkspaceInfo } from '../../services/workspace.service';
import { ArtistSelectionComponent } from '../../components/shared/artist-selection/artist-selection.component';
import { ModalToBodyDirective } from '../../directives/modal-to-body.directive';
import { Artist } from '../../models/artist.model';
import { Subscription } from 'rxjs';
import { filter } from 'rxjs/operators';
import { environment } from '../../../environments/environment';
import { IconComponent } from '../../components/shared/icon/icon.component';

interface MenuItem {
  route: string;
  icon?: string;
  title: string;
  adminOnly: boolean;
  superadminOnly?: boolean;
  /** If true, visible to any event-access collaborator (non-admin viewer or manager) */
  eventAccessVisible?: boolean;
  /** If true, visible to any press campaign collaborator (non-admin viewer or manager) */
  pressAccessVisible?: boolean;
  fundraiserAccessVisible?: boolean;
  children?: MenuItem[];
  /** Additional routes that should mark this item as active */
  activeRoutes?: string[];
}

interface MenuSection {
  id: string;
  adminOnly?: boolean;
  showArtistIndicator?: boolean;
  items: MenuItem[];
}

@Component({
    selector: 'app-sidebar',
    imports: [CommonModule, RouterModule, ArtistSelectionComponent, ModalToBodyDirective, IconComponent],
    templateUrl: './sidebar.component.html',
    styleUrl: './sidebar.component.scss'
})
export class SidebarComponent implements OnInit, OnDestroy {
  brandLogo: string = 'assets/img/Your Logo Here.png';
  brandWebsite: string = '#';
  brandColor: string = '#667eea';
  textColor: string = '#ffffff';
  iconColor: string = '#a9afbb';
  activeColor: string = '#ffffff';
  isAdmin: boolean = false;
  hasEventAccess: boolean = false;
  hasPressCampaignAccess: boolean = false;
  hasFundraiserAccess: boolean = false;
  currentRoute: string = '';
  isOpen: boolean = false;
  isCollapsed: boolean = false; // Start expanded on desktop
  isMobileView: boolean = false; // New: track if we're on mobile
  expandedMenus: Set<string> = new Set();
  collapsedMenus: Set<string> = new Set();
  
  // Flyout menu state
  flyoutMenu: MenuItem | null = null;
  flyoutTop: number = 0;
  
  // Selected artist state
  selectedArtist: Artist | null = null;

  // Current workspace
  currentWorkspace: WorkspaceType = 'music';
  visibleSections: MenuSection[] = [];
  isInitialized = false;
  availableWorkspaceInfos: WorkspaceInfo[] = [];

  // Feature toggle state (from brand settings)
  featureSublabels: boolean = false;
  featureMusicWorkspace: boolean = false;
  featureArtistProfiles: boolean = false;
  featureMusicReleases: boolean = false;
  // Only applies to admins: others see what was shared with them, which can be another label's
  private hiddenCampaignRoutes = new Set(['/campaigns/events', '/campaigns/fundraisers', '/campaigns/press', '/campaigns/sync-licensing']);

  // Workspace switch modal
  showWorkspaceSwitchModal = false;
  
  private brandSubscription: Subscription = new Subscription();
  private sidebarSubscription: Subscription = new Subscription();
  private authSubscription: Subscription = new Subscription();
  private artistSubscription: Subscription = new Subscription();
  private workspaceSubscription: Subscription = new Subscription();
  private expandMenuSubscription: Subscription = new Subscription();

  // Menu sections with nested items and indicator flags
  sections: MenuSection[] = [
    {
      id: 'dashboard',
      items: [
        { route: '/dashboard', icon: 'chart-bar', title: 'Dashboard', adminOnly: false }
      ]
    },
    {
      id: 'artist-music-financial',
      showArtistIndicator: true,
      items: [
        {
          route: '/artist',
          icon: 'headphones',
          title: 'Artist',
          adminOnly: false,
          children: [
            { route: '/artist/profile', title: 'Profile', adminOnly: false },
            { route: '/artist/gallery', title: 'Media Gallery', adminOnly: false },
            { route: '/artist/epk', title: 'Electronic Press Kit (EPK)', adminOnly: false }
          ]
        },
        {
          route: '/music',
          icon: 'music',
          title: 'Music',
          adminOnly: false,
          children: [
            { route: '/music/releases', title: 'Releases', adminOnly: false }
          ]
        },
        {
          route: '/financial',
          icon: 'currency',
          title: 'Financial',
          adminOnly: false,
          children: [
            { route: '/financial/summary', title: 'Summary', adminOnly: false },
            { route: '/financial/documents', title: 'Documents', adminOnly: false },
            { route: '/financial/earnings', title: 'Earnings', adminOnly: false },
            { route: '/financial/royalties', title: 'Royalties', adminOnly: false },
            { route: '/financial/payments', title: 'Payouts and Advances', adminOnly: false },
            { route: '/financial/release', title: 'Release Information', adminOnly: false }
          ]
        },
        { route: '/team', icon: 'users', title: 'Team', adminOnly: false }
      ]
    },
    {
      id: 'merch',
      adminOnly: false,
      items: [
        {
          route: '/merch/dashboard',
          icon: 'chart-bar',
          title: 'Dashboard',
          adminOnly: false,
        },
        {
          route: '/merch/products',
          icon: 'shopping-bag',
          title: 'Products',
          adminOnly: false,
        },
        {
          route: '/merch/sales',
          icon: 'currency',
          title: 'Finance',
          adminOnly: false,
        },
        {
          route: '/merch/categories',
          icon: 'tag',
          title: 'Categories',
          adminOnly: true,
        },
        {
          route: '/merch/locations',
          icon: 'map-pin',
          title: 'Locations',
          adminOnly: true,
        },
        {
          route: '/merch/integrations',
          icon: 'link',
          title: 'Channels',
          adminOnly: true,
        },
      ]
    },
    {
      id: 'campaigns',
      adminOnly: true,
      items: [
        {
          route: '/campaigns/events',
          icon: 'ticket',
          title: 'Events',
          adminOnly: true,
          eventAccessVisible: true,
          children: [
            { route: '/campaigns/events/details', title: 'Manage Event', adminOnly: true, eventAccessVisible: true, activeRoutes: ['/campaigns/events/listing', '/campaigns/events/access', '/campaigns/events/new'] },
            { route: '/campaigns/events/tickets', title: 'View Sales', adminOnly: true, eventAccessVisible: true, activeRoutes: ['/campaigns/events/walk-ins', '/campaigns/events/abandoned', '/campaigns/events/referrals'] },
            { route: '/campaigns/events/email', title: 'Email Attendees', adminOnly: true, eventAccessVisible: true },
            { route: '/campaigns/events/add-ons', title: 'Order Add-ons', adminOnly: true, eventAccessVisible: true },
          ]
        },
        {
          route: '/campaigns/fundraisers',
          icon: 'heart',
          title: 'Fundraisers',
          adminOnly: true,
          fundraiserAccessVisible: true,
          children: [
            { route: '/campaigns/fundraisers/details', title: 'Manage fundraisers', adminOnly: true, fundraiserAccessVisible: true },
            { route: '/campaigns/fundraisers/donations', title: 'Donations', adminOnly: true, fundraiserAccessVisible: true }
          ]
        },
        { route: '/campaigns/sync-licensing', icon: 'film', title: 'Sync Licensing', adminOnly: true },
        { route: '/campaigns/press', icon: 'newspaper', title: 'Press Campaigns', adminOnly: true, pressAccessVisible: true }
      ]
    },
    {
      id: 'labels',
      adminOnly: true,
      items: [
        {
          route: '/labels',
          icon: 'tags',
          title: 'Labels',
          adminOnly: true,
          children: [
            { route: '/labels/dashboard', title: 'Dashboard', adminOnly: true },
            { route: '/labels/discography', title: 'Discography', adminOnly: true },
            { route: '/labels/setup', title: 'Settings', adminOnly: true },
            { route: '/labels/earnings', title: 'Financials', adminOnly: true },
            { route: '/labels/sublabels', title: 'Sublabels', adminOnly: true }
          ]
        }
      ]
    },
    {
      id: 'admin',
      adminOnly: true,
      items: [
        {
          route: '/admin',
          icon: 'settings',
          title: 'Admin',
          adminOnly: true,
          children: [
            {
              route: '/labels/reports',
              title: 'Reports',
              adminOnly: true,
              children: [
                { route: '/labels/reports/music-earnings', title: 'Earnings', adminOnly: true },
                { route: '/labels/reports/artist-balances', title: 'Artist Balances', adminOnly: true },
                { route: '/labels/reports/payments-royalties', title: 'Payouts & Royalties', adminOnly: true },
                { route: '/labels/reports/recuperable-expense-balance', title: 'Recuperable Expenses', adminOnly: true }
              ]
            },
            { route: '/admin/subscription', title: 'Billing', adminOnly: true },
            { route: '/admin/integrations', title: 'Integrations', adminOnly: true },
            { route: '/admin/users', title: 'Users', adminOnly: true },
            {
              route: '/admin/tools',
              title: 'Tools',
              adminOnly: true,
              children: [
                { route: '/admin/tools/email-logs', title: 'Email Logs', adminOnly: true },
                { route: '/admin/tools/bulk-add-earnings', title: 'Bulk Add Earnings', adminOnly: true },
                { route: '/admin/tools/ai-chat-log', title: 'Ask Spindly Log', adminOnly: true, superadminOnly: true },
                { route: '/admin/tools/security-log', title: 'Security Log', adminOnly: true, superadminOnly: true }
              ]
            }
          ]
        }
      ]
    }
  ];

  // Combined array for internal use (methods that need to search across all items)
  get allMenuItems(): MenuItem[] {
    return this.sections.flatMap(section => section.items);
  }

  // Update visible sections based on current workspace
  private updateVisibleSections(): void {
    switch (this.currentWorkspace) {
      case 'music':
        // Dashboard item appears after the artist selector, within the artist-music-financial section
        const dashboardItem: MenuItem = { route: '/dashboard', icon: 'chart-bar', title: 'Dashboard', adminOnly: false };
        const musicSection = this.sections.find(section => section.id === 'artist-music-financial');
        if (musicSection) {
          const filteredItems = musicSection.items.filter(item => {
            if ((item.route === '/artist' || item.route === '/team') && !this.featureArtistProfiles) return false;
            if ((item.route === '/music' || item.route === '/financial') && !this.featureMusicReleases) return false;
            return true;
          });
          this.visibleSections = [{
            ...musicSection,
            items: [dashboardItem, ...filteredItems]
          }];
        } else {
          this.visibleSections = [];
        }
        break;
      case 'merch': {
        const merchSection = this.sections.find(section => section.id === 'merch');
        if (merchSection) {
          this.visibleSections = [{
            id: 'merch-top-level',
            items: merchSection.items
              .filter(item => !item.adminOnly || this.isAdmin)
              .map(item => ({ ...item, icon: item.icon || 'shopping-bag' }))
          }];
        } else {
          this.visibleSections = [];
        }
        break;
      }
      case 'campaigns':
        // For campaigns workspace, show dashboard first, then events and fundraisers menu items
        const campaignsSection = this.sections.find(section => section.id === 'campaigns');
        const campaignsDashboardItem = { route: '/campaigns/dashboard', icon: 'chart-bar', title: 'Dashboard', adminOnly: true };
        if (campaignsSection && campaignsSection.items.length > 0) {
          this.visibleSections = [
            {
              id: 'campaigns-dashboard',
              items: this.isAdmin ? [campaignsDashboardItem] : []
            },
            {
              id: 'campaigns-top-level',
              items: campaignsSection.items
                .filter(item => {
                  if (this.isAdmin && this.hiddenCampaignRoutes.has(item.route)) return false;
                  // Non-admins only see items shared with them through collaboration
                  return this.shouldShowMenuItem(item);
                })
                .map(item => {
                // Assign appropriate icons based on the route
                let icon = item.icon || 'bullhorn';
                return {
                  ...item,
                  icon: icon
                };
              })
            }
          ];
        } else {
          this.visibleSections = [];
        }
        break;
      case 'labels':
        // For labels workspace, show labels submenu items as top-level items
        const labelsSection = this.sections.find(section => section.id === 'labels');
        if (labelsSection && labelsSection.items.length > 0) {
          const labelsItem = labelsSection.items[0];
          const labelsCoreItems = (labelsItem.children || [])
            .filter(child => {
              if (child.route === '/labels/dashboard' && !this.featureMusicWorkspace) return false;
              if (child.route === '/labels/discography' && !this.featureMusicReleases) return false;
              if (child.route === '/labels/sublabels' && !this.featureSublabels) return false;
              return true;
            })
            .map(child => {
              let icon = 'tags';
              switch (child.route) {
                case '/labels/dashboard':    icon = 'chart-bar'; break;
                case '/labels/discography': icon = 'music';    break;
                case '/labels/earnings':    icon = 'coins';    break;
                case '/labels/sublabels':   icon = 'layers';   break;
                case '/labels/setup':         icon = 'settings';    break;
              }
              return { ...child, icon };
            });

          this.visibleSections = [{ id: 'labels-top-level', items: labelsCoreItems }];

          // Reports — shown only when Music Releases feature is enabled
          if (this.featureMusicReleases) {
            const adminSection = this.sections.find(s => s.id === 'admin');
            const reportsChild = adminSection?.items[0]?.children?.find(c => c.route === '/labels/reports');
            if (reportsChild) {
              this.visibleSections.push({
                id: 'labels-reports',
                items: [{
                  ...reportsChild,
                  icon: 'chart-line',
                  title: 'Reports'
                }]
              });
            }
          }
        } else {
          this.visibleSections = [];
        }
        break;
      case 'admin':
        // For admin workspace, show admin submenu items as top-level items
        const adminSection = this.sections.find(section => section.id === 'admin');
        if (adminSection && adminSection.items.length > 0) {
          const adminItem = adminSection.items[0];
          this.visibleSections = [
            {
              id: 'admin-top-level',
              items: (adminItem.children || []).filter(child => child.route !== '/labels/reports').map(child => {
                // Assign appropriate icons based on the route
                let icon = 'settings'; // default
                switch (child.route) {
                  case '/admin/tools':
                    icon = 'wrench';
                    break;
                  case '/admin/users':
                    icon = 'users';
                    break;
                  case '/admin/subscription':
                    icon = 'credit-card';
                    break;
                  case '/admin/integrations':
                    icon = 'link';
                    break;
                }
                return {
                  ...child,
                  icon: icon
                };
              }) || []
            }
          ];
        } else {
          this.visibleSections = [];
        }
        break;
      default:
        this.visibleSections = this.sections;
        break;
    }
  }

  constructor(
    private router: Router,
    private brandService: BrandService,
    private sidebarService: SidebarService,
    private authService: AuthService,
    private artistStateService: ArtistStateService,
    private workspaceService: WorkspaceService,
  ) {}

  ngOnInit(): void {
    this.loadBrandSettings();
    this.currentRoute = this.router.url;
    this.checkMobileView();
    
    this.sidebarSubscription.add(
      this.router.events.subscribe(() => {
        this.currentRoute = this.router.url;
      })
    );

    // Subscribe to sidebar state changes
    this.sidebarSubscription.add(
      this.sidebarService.isOpen$.subscribe(isOpen => {
        this.isOpen = isOpen;
        // On desktop, toggle collapsed state; on mobile, toggle visibility
        if (!this.isMobileView) {
          this.isCollapsed = !isOpen;
        }
      })
    );

    // Subscribe to auth state changes
    this.authSubscription.add(
      this.authService.currentUser.subscribe(user => {
        this.isAdmin = user ? user.is_admin : false;
        this.hasEventAccess = user ? this.authService.hasEventAccess() : false;
        this.hasPressCampaignAccess = user ? this.authService.hasPressCampaignAccess() : false;
        this.hasFundraiserAccess = user ? this.authService.hasFundraiserAccess() : false;
        this.availableWorkspaceInfos = this.workspaceService.getAvailableWorkspaceInfos(this.isAdmin);
        this.updateVisibleSections();
      })
    );

    // Subscribe to selected artist changes
    this.artistSubscription.add(
      this.artistStateService.selectedArtist$.subscribe(artist => {
        this.selectedArtist = artist;
      })
    );

    // Subscribe to workspace changes
    this.workspaceSubscription.add(
      this.workspaceService.currentWorkspace$.subscribe(workspace => {
        this.currentWorkspace = workspace;
        this.updateVisibleSections();
      })
    );

    // Subscribe to expand menu requests (from onboarding)
    this.expandMenuSubscription.add(
      this.sidebarService.expandMenu$.subscribe(route => {
        if (route) {
          this.expandMenuByRoute(route);
        }
      })
    );

    // Initialize visible sections
    this.updateVisibleSections();
    this.isInitialized = true;
  }

  @HostListener('window:resize')
  onResize(): void {
    this.checkMobileView();
  }

  private checkMobileView(): void {
    this.isMobileView = typeof window !== 'undefined' && window.innerWidth <= 991;
    if (this.isMobileView) {
      this.closeFlyout();
    }
  }

  ngOnDestroy(): void {
    this.brandSubscription.unsubscribe();
    this.sidebarSubscription.unsubscribe();
    this.authSubscription.unsubscribe();
    this.artistSubscription.unsubscribe();
    this.workspaceSubscription.unsubscribe();
    this.expandMenuSubscription.unsubscribe();
  }

  /**
   * Programmatically expand a menu by its route (used by onboarding)
   */
  expandMenuByRoute(route: string): void {
    // Close all other expanded menus first
    this.allMenuItems.forEach((item: MenuItem) => {
      if (item.children && item.route !== route) {
        this.expandedMenus.delete(item.route);
        this.collapsedMenus.add(item.route);
      }
    });

    // Expand the specified menu
    this.expandedMenus.add(route);
    this.collapsedMenus.delete(route);
  }

  /**
   * Get a CSS class name from a menu item route for targeting in onboarding
   */
  getMenuItemClass(route: string): string {
    // Convert route to a class name, e.g., '/campaigns/events' -> 'nav-menu-events'
    const parts = route.split('/').filter(p => p);
    const lastPart = parts[parts.length - 1] || '';
    return `nav-menu-${lastPart}`;
  }


  loadBrandSettings(): void {
    // First try to get cached brand settings
    const cachedSettings = this.brandService.getCurrentBrandSettings();
    if (cachedSettings) {
      this.applyBrandSettings(cachedSettings);
    }

    // Subscribe to brand settings changes
    this.brandSubscription.add(
      this.brandService.brandSettings$.subscribe((settings: BrandSettings | null) => {
        if (settings) {
          this.applyBrandSettings(settings);
        }
      })
    );

    // Load brand settings based on current domain
    this.brandService.loadBrandByDomain().subscribe({
      next: (settings: BrandSettings) => {
        this.applyBrandSettings(settings);
      },
      error: (error) => {
        console.error('Error loading brand settings:', error);
        // Keep default values on error
      }
    });

    // Initial admin status will be set via auth subscription
  }

  private applyBrandSettings(settings: BrandSettings): void {
    this.brandLogo = settings.logo_url || 'assets/img/Your Logo Here.png';
    this.brandWebsite = settings.brand_website || '#';
    this.brandColor = '#e8ecef'; // Fixed light gray sidebar background
    this.textColor = '#495057';
    this.iconColor = '#6c757d';
    // Brand color for active item highlighting; fall back to gray if too light for the sidebar
    const hex = (settings.brand_color || '#3b82f6').replace('#', '');
    const lum = (0.299 * parseInt(hex.substring(0, 2), 16)
              + 0.587 * parseInt(hex.substring(2, 4), 16)
              + 0.114 * parseInt(hex.substring(4, 6), 16)) / 255;
    this.activeColor = lum > 0.85 ? '#6b7280' : settings.brand_color;

    // Apply feature flags
    this.featureSublabels = this.brandService.isFeatureOn('feature_sublabels');
    this.featureMusicWorkspace = this.brandService.isFeatureOn('feature_music_workspace');
    this.featureArtistProfiles = this.brandService.isFeatureOn('feature_artist_profiles');
    this.featureMusicReleases = this.brandService.isFeatureOn('feature_music_releases');
    this.hiddenCampaignRoutes = new Set([
      !this.brandService.isFeatureOn('feature_events') ? '/campaigns/events' : '',
      !this.brandService.isFeatureOn('feature_fundraisers') ? '/campaigns/fundraisers' : '',
      !this.brandService.isFeatureOn('feature_press_campaigns') ? '/campaigns/press' : '',
      !this.brandService.isFeatureOn('feature_sync_licensing') ? '/campaigns/sync-licensing' : ''
    ]);

    // Refresh available workspaces (feature flags may affect which workspaces are visible)
    this.availableWorkspaceInfos = this.workspaceService.getAvailableWorkspaceInfos(this.isAdmin);

    // If current workspace is no longer available, fall back to first available
    // Note: 'admin' workspace is always available to admins but not in the toolbar list
    const available = this.workspaceService.getAvailableWorkspaces(this.isAdmin);
    if (this.currentWorkspace !== 'admin' && !available.includes(this.currentWorkspace) && available.length > 0) {
      this.workspaceService.setWorkspace(available[0]);
    }

    // Re-render visible sections with updated feature flags
    this.updateVisibleSections();
  }

  private updateTextColorsBasedOnBrightness(): void {
    const isLight = this.isColorLight(this.brandColor);
    
    if (isLight) {
      // Use dark colors for light backgrounds
      this.textColor = '#333333';
      this.iconColor = '#666666';
      this.activeColor = this.darkenColor(this.brandColor, 0.3); // Darker contrast for active items
    } else {
      // Use light colors for dark backgrounds (default)
      this.textColor = '#ffffff';
      this.iconColor = '#a9afbb';
      this.activeColor = this.lightenColor(this.brandColor, 0.3); // Lighter contrast for active items
    }
  }

  private isColorLight(hexColor: string): boolean {
    // Remove # if present
    const hex = hexColor.replace('#', '');
    
    // Parse RGB values
    const r = parseInt(hex.substring(0, 2), 16);
    const g = parseInt(hex.substring(2, 4), 16);
    const b = parseInt(hex.substring(4, 6), 16);
    
    // Calculate relative luminance using the formula from WCAG
    // https://www.w3.org/TR/WCAG20/#relativeluminancedef
    const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    
    // Return true if the color is light (luminance > 0.5)
    return luminance > 0.5;
  }

  private darkenColor(hexColor: string, amount: number): string {
    // Remove # if present
    const hex = hexColor.replace('#', '');
    
    // Parse RGB values
    const r = parseInt(hex.substring(0, 2), 16);
    const g = parseInt(hex.substring(2, 4), 16);
    const b = parseInt(hex.substring(4, 6), 16);
    
    // Darken each component
    const newR = Math.round(r * (1 - amount));
    const newG = Math.round(g * (1 - amount));
    const newB = Math.round(b * (1 - amount));
    
    // Convert back to hex
    return '#' + 
      newR.toString(16).padStart(2, '0') +
      newG.toString(16).padStart(2, '0') +
      newB.toString(16).padStart(2, '0');
  }

  private lightenColor(hexColor: string, amount: number): string {
    // Remove # if present
    const hex = hexColor.replace('#', '');
    
    // Parse RGB values
    const r = parseInt(hex.substring(0, 2), 16);
    const g = parseInt(hex.substring(2, 4), 16);
    const b = parseInt(hex.substring(4, 6), 16);
    
    // Lighten each component
    const newR = Math.round(r + (255 - r) * amount);
    const newG = Math.round(g + (255 - g) * amount);
    const newB = Math.round(b + (255 - b) * amount);
    
    // Convert back to hex
    return '#' + 
      newR.toString(16).padStart(2, '0') +
      newG.toString(16).padStart(2, '0') +
      newB.toString(16).padStart(2, '0');
  }

  // Removed mapColorToDataColor method - no longer needed

  isActiveRoute(route: string, item?: MenuItem): boolean {
    if (this.currentRoute === route) return true;
    if (item?.activeRoutes) return item.activeRoutes.includes(this.currentRoute);
    return false;
  }

  isActiveParentRoute(parentRoute: string): boolean {
    // Check if current route is a top-level menu item (not a child of any parent)
    const currentIsTopLevel = this.allMenuItems.some((item: MenuItem) =>
      item.route === this.currentRoute && !item.children
    );

    // If current route is a top-level item, only highlight it if it exactly matches
    if (currentIsTopLevel && this.currentRoute !== parentRoute) {
      return false;
    }

    // First check if current route starts with parent route (for child pages)
    if (this.currentRoute.startsWith(parentRoute + '/') || this.currentRoute === parentRoute) {
      return true;
    }

    // Also check if any child route matches the current route
    // This handles cases like Music menu with /music/releases as child
    const menuItem = this.allMenuItems.find((item: MenuItem) => item.route === parentRoute);
    if (menuItem && menuItem.children) {
      return menuItem.children.some((child: MenuItem) =>
        this.currentRoute === child.route || this.currentRoute.startsWith(child.route + '/')
      );
    }

    return false;
  }

  toggleSubmenu(route: string): void {
    if (this.expandedMenus.has(route)) {
      this.expandedMenus.delete(route);
      this.collapsedMenus.add(route); // Mark as explicitly collapsed
    } else {
      // Close all other expanded menus first - mark them as explicitly collapsed
      // to override any auto-expansion from active routes
      this.allMenuItems.forEach((item: MenuItem) => {
        if (item.children && item.route !== route) {
          this.expandedMenus.delete(item.route);
          this.collapsedMenus.add(item.route);
        }
      });
      
      // Then expand the clicked menu
      this.expandedMenus.add(route);
      this.collapsedMenus.delete(route); // Remove from collapsed list
    }
  }

  onParentMenuClick(event: MouseEvent, item: MenuItem): void {
    if (this.isCollapsed && !this.isMobileView) {
      // In collapsed mode on desktop, show flyout
      this.showFlyout(event, item);
    } else {
      // In expanded mode or mobile, toggle submenu
      this.toggleSubmenu(item.route);
    }
  }

  showFlyout(event: MouseEvent, item: MenuItem): void {
    const target = event.currentTarget as HTMLElement;
    const rect = target.getBoundingClientRect();
    this.flyoutTop = rect.top;
    this.flyoutMenu = item;
  }

  closeFlyout(): void {
    this.flyoutMenu = null;
  }

  isSubmenuExpanded(route: string): boolean {
    // If explicitly collapsed by user, stay collapsed even with active child route
    if (this.collapsedMenus.has(route)) {
      return false;
    }
    // Expand if explicitly toggled OR if there's an active child route
    return this.expandedMenus.has(route) || this.isActiveParentRoute(route);
  }

  hasChildren(item: any): boolean {
    return item.children && item.children.length > 0;
  }

  shouldShowMenuItem(item: any): boolean {
    if (item.superadminOnly && !this.authService.isSuperadmin()) return false;
    if (!item.adminOnly) return true;
    if (this.isAdmin) return true;
    // Non-admin event collaborators (any role) can see items flagged as eventAccessVisible
    if (item.eventAccessVisible && this.hasEventAccess) return true;
    if (item.pressAccessVisible && this.hasPressCampaignAccess) return true;
    if (item.fundraiserAccessVisible && this.hasFundraiserAccess) return true;
    return false;
  }

  shouldShowSection(section: MenuSection): boolean {
    // Don't show admin-only sections for non-admin users unless something in the campaigns workspace was shared with them
    if (section.adminOnly && !this.isAdmin && !this.hasEventAccess && !this.hasPressCampaignAccess && !this.hasFundraiserAccess) {
      return false;
    }

    // Show if section has artist indicator
    if (section.showArtistIndicator) {
      return true;
    }

    // Show if section has any visible menu items
    return section.items.some(item => this.shouldShowMenuItem(item));
  }

  logout(): void {
    this.authService.logout();
    this.router.navigate(['/login']);
  }

  trackBySectionId(index: number, section: MenuSection): string {
    return section.id;
  }

  onArtistSelected(event: {artist: Artist, userInitiated: boolean}): void {
    this.artistStateService.setSelectedArtist(event.artist);

    // Only redirect when user actually changes the selection, not during initialization
    if (event.userInitiated) {
      const currentRoute = this.router.url;
      if (currentRoute.includes('/artist')) {
        this.router.navigate(['/artist/profile']);
      } else if (currentRoute.includes('/financial')) {
        this.router.navigate(['/financial/summary']);
      }

      // Close sidebar on mobile after selection
      this.sidebarService.closeOnMobileNavigation();
    }
  }

  onMenuItemClick(item?: any): void {
    // Close sidebar on mobile when menu item is clicked
    this.sidebarService.closeOnMobileNavigation();
  }

  getWorkspaceInfo(workspace: WorkspaceType): WorkspaceInfo {
    return this.workspaceService.getWorkspaceInfo(workspace);
  }

  onWorkspaceIndicatorClick(): void {
    if (this.isCollapsed && !this.isMobileView && this.availableWorkspaceInfos.length > 1) {
      this.openWorkspaceSwitchModal();
    }
  }

  openWorkspaceSwitchModal(): void {
    this.showWorkspaceSwitchModal = true;
  }

  closeWorkspaceSwitchModal(): void {
    this.showWorkspaceSwitchModal = false;
  }

  switchWorkspace(workspace: WorkspaceType): void {
    this.workspaceService.setWorkspace(workspace);
    this.closeWorkspaceSwitchModal();
    this.sidebarService.closeOnMobileNavigation();
    this.router.navigate([this.workspaceService.getWorkspaceLandingUrl(workspace)]);
  }
}
