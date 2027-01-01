import { Component, OnInit, OnDestroy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterModule, Router } from '@angular/router';
import { AuthService } from '../../services/auth.service';
import { SidebarService } from '../../services/sidebar.service';
import { ArtistStateService } from '../../services/artist-state.service';
import { WorkspaceService, WorkspaceType } from '../../services/workspace.service';
import { BrandService, BrandSettings } from '../../services/brand.service';
import { Artist } from '../../models/artist.model';
import { Subscription } from 'rxjs';
import { environment } from '../../../environments/environment';
import { IconComponent } from '../../components/shared/icon/icon.component';
import { NotificationBellComponent } from '../notification-bell/notification-bell.component';
import { InAppNotificationService } from '../../services/in-app-notification.service';
import { AiChatService } from '../../services/ai-chat.service';
import { SupportChatService } from '../../services/support-chat.service';

@Component({
    selector: 'app-navbar',
    imports: [CommonModule, RouterModule, IconComponent, NotificationBellComponent],
    templateUrl: './navbar.component.html',
    styleUrl: './navbar.component.scss'
})
export class NavbarComponent implements OnInit, OnDestroy {
  userFirstName: string = 'User';
  isAdmin: boolean = false;
  isSuperadmin: boolean = false;
  selectedArtist: Artist | null = null;
  currentWorkspace: WorkspaceType = 'music';
  availableWorkspaces: WorkspaceType[] = [];
  navbarBg: string = '#333';
  brandLogo: string = '';
  brandWebsite: string = '#';
  userDropdownOpen: boolean = false;
  private authSubscription: Subscription = new Subscription();
  private workspaceSubscription: Subscription = new Subscription();
  private brandSubscription: Subscription = new Subscription();

  isLoggedIn = false;

  constructor(
    private authService: AuthService,
    private router: Router,
    private sidebarService: SidebarService,
    private artistStateService: ArtistStateService,
    private workspaceService: WorkspaceService,
    private brandService: BrandService,
    private inAppNotificationService: InAppNotificationService,
    public aiChatService: AiChatService,
    public supportChatService: SupportChatService
  ) {}

  ngOnInit(): void {
    // Subscribe to current user changes
    this.authSubscription.add(
      this.authService.currentUser.subscribe(user => {
        if (user) {
          this.userFirstName = user.first_name || 'User';
          this.isAdmin = user.is_admin || false;
          this.isSuperadmin = user.is_superadmin || false;
          this.isLoggedIn = true;

          // Note: Workspace is now automatically restored from localStorage by WorkspaceService
          // No need to force it to 'music' here

          this.refreshAvailableWorkspaces();
          // Update body class based on whether mobile nav is shown
          this.updateMobileNavClass();

          // Start polling for notifications
          this.inAppNotificationService.startPolling();
        } else {
          this.userFirstName = 'User';
          this.isAdmin = false;
          this.isSuperadmin = false;
          this.isLoggedIn = false;
          this.inAppNotificationService.stopPolling();
        }
      })
    );

    // Subscribe to selected artist changes
    this.authSubscription.add(
      this.artistStateService.selectedArtist$.subscribe(artist => {
        this.selectedArtist = artist;
      })
    );

    // Subscribe to workspace changes
    this.workspaceSubscription.add(
      this.workspaceService.currentWorkspace$.subscribe(workspace => {
        this.currentWorkspace = workspace;
      })
    );

    // Subscribe to brand settings changes
    this.brandSubscription.add(
      this.brandService.brandSettings$.subscribe(settings => {
        if (settings) {
          this.applyBrandSettings(settings);
          this.refreshAvailableWorkspaces();
          this.updateMobileNavClass();
        }
      })
    );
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

  shouldShowArtistSelection(): boolean {
    const currentRoute = this.router.url;
    return currentRoute.includes('/artist') || 
           currentRoute.includes('/releases') || 
           currentRoute.includes('/financial');
  }

  ngOnDestroy(): void {
    this.authSubscription.unsubscribe();
    this.workspaceSubscription.unsubscribe();
    this.brandSubscription.unsubscribe();
  }

  private applyBrandSettings(settings: BrandSettings): void {
    this.brandLogo = settings.logo_url || '';
    this.brandWebsite = settings.brand_website || '#';
    this.navbarBg = this.darkenColor(settings.brand_color || '#333333', 0.45);
  }

  private darkenColor(hexColor: string, amount: number): string {
    const hex = hexColor.replace('#', '');
    const r = parseInt(hex.substring(0, 2), 16);
    const g = parseInt(hex.substring(2, 4), 16);
    const b = parseInt(hex.substring(4, 6), 16);
    const newR = Math.round(r * (1 - amount));
    const newG = Math.round(g * (1 - amount));
    const newB = Math.round(b * (1 - amount));
    return '#' +
      newR.toString(16).padStart(2, '0') +
      newG.toString(16).padStart(2, '0') +
      newB.toString(16).padStart(2, '0');
  }

  // Get artist profile photo URL, or an empty string if there is none
  getArtistProfilePhoto(): string {
    if (this.selectedArtist?.profilePhotoImage?.path) {
      return this.selectedArtist.profilePhotoImage.path;
    }
    if (this.selectedArtist?.profile_photo) {
      return this.selectedArtist.profile_photo.startsWith('http')
        ? this.selectedArtist.profile_photo
        : `${environment.apiUrl}/uploads/artists/${this.selectedArtist.profile_photo}`;
    }
    return '';
  }

  getArtistInitials(name: string): string {
    return name.split(' ').slice(0, 2).map(w => w[0]).join('').toUpperCase();
  }

  // Workspace methods
  selectWorkspace(workspace: WorkspaceType): void {
    this.workspaceService.setWorkspace(workspace);

    // Navigate to the default page for the selected workspace
    switch (workspace) {
      case 'music':
        this.router.navigate(['/dashboard']);
        break;
      case 'campaigns':
        this.router.navigate([this.workspaceService.getWorkspaceLandingUrl('campaigns')]);
        break;
      case 'labels':
        const labelsSettings = this.brandService.getCurrentBrandSettings();
        const labelsDefault = labelsSettings?.feature_music_workspace !== false ? '/labels/dashboard' : '/labels/earnings';
        this.router.navigate([labelsDefault]);
        break;
      case 'merch':
        this.router.navigate(['/merch/products']);
        break;
      case 'admin':
        this.router.navigate(['/admin/users']);
        break;
      default:
        this.router.navigate([this.workspaceService.getWorkspaceLandingUrl(workspace)]);
        break;
    }
  }

  getWorkspaceLabel(workspace: WorkspaceType): string {
    return this.workspaceService.getWorkspaceLabel(workspace);
  }

  getWorkspaceIcon(workspace: WorkspaceType): string {
    return this.workspaceService.getWorkspaceIcon(workspace);
  }

  private refreshAvailableWorkspaces(): void {
    this.availableWorkspaces = this.workspaceService.getAvailableWorkspaces(this.isAdmin);
  }

  logout(): void {
    this.authService.logout();
    this.router.navigate(['/login']);
  }

  openArtistModal(): void {
    this.artistStateService.triggerOpenModal();
  }

  toggleSidebar(): void {
    this.sidebarService.toggleSidebar();
  }

  toggleAiChat(): void {
    this.aiChatService.toggleChat();
  }

  toggleUserDropdown(): void {
    this.userDropdownOpen = !this.userDropdownOpen;
  }

  closeUserDropdown(): void {
    this.userDropdownOpen = false;
  }

  private updateMobileNavClass(): void {
    // Add class to document root when mobile nav is visible (multiple workspaces)
    if (this.availableWorkspaces.length > 1) {
      document.documentElement.classList.add('has-mobile-nav');
    } else {
      document.documentElement.classList.remove('has-mobile-nav');
    }
  }
}
