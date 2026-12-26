import { Component, OnInit, ViewChild, ElementRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, ActivatedRoute } from '@angular/router';
import { ApiService } from '../../services/api.service';
import { BrandService } from '../../services/brand.service';
import { AuthService } from '../../services/auth.service';
import { WorkspaceService, WorkspaceType } from '../../services/workspace.service';
import { IconComponent } from '../../components/shared/icon/icon.component';
import { environment } from '../../../environments/environment';

@Component({
    selector: 'app-login',
    imports: [CommonModule, FormsModule, IconComponent],
    templateUrl: './login.component.html',
    styleUrl: './login.component.scss'
})
export class LoginComponent implements OnInit {
  @ViewChild('passwordField', { static: false }) passwordField!: ElementRef<HTMLInputElement>;
  
  loginField: string = '';
  password: string = '';
  loading: boolean = false;
  errorMessage: string = '';
  errorType: string = '';
  redirectUrl: string = '';
  showResetSuccess: boolean = false;
  lockTimeMinutes: number = 0;

  googleAuthEnabled: boolean = environment.googleAuthEnabled;

  // Password visibility toggle
  showPassword: boolean = false;
  
  // Brand settings (matching original PHP defaults)
  brandLogo: string = '';
  brandName: string = 'Label Dashboard';
  brandColor: string = '#667eea';
  brandId: number | null = null;

  get hasBrandLogo(): boolean {
    return !!this.brandLogo;
  }

  get brandInitials(): string {
    return this.brandName.split(' ').slice(0, 2).map((w: string) => w[0]).join('').toUpperCase();
  }

  constructor(
    private router: Router,
    private route: ActivatedRoute,
    private apiService: ApiService,
    private brandService: BrandService,
    private authService: AuthService,
    private workspaceService: WorkspaceService
  ) {}

  ngOnInit(): void {
    // Check for query parameters
    this.route.queryParams.subscribe(params => {
      // Handle reset password success
      if (params['resetpass'] === '1') {
        this.showResetSuccess = true;
      }

      // Handle redirect URL
      if (params['url']) {
        this.redirectUrl = params['url'];
      }

      // Handle Google OAuth errors
      const googleError = params['error'];
      if (googleError === 'google_account_not_found') {
        this.errorMessage = 'No account found for that Google account. Please contact your label admin.';
      } else if (googleError === 'google_cancelled') {
        this.errorMessage = 'Google sign-in was cancelled.';
      } else if (googleError === 'google_unverified_email') {
        this.errorMessage = 'Your Google account email is not verified.';
      } else if (googleError === 'google_auth_failed' || googleError === 'invalid_state' || googleError === 'missing_code') {
        this.errorMessage = 'Google sign-in failed. Please try again.';
      }
    });

    // Check if user is already logged in (similar to original PHP check)
    const loggedInUser = localStorage.getItem('auth_token');
    if (loggedInUser) {
      this.navigateToDefaultPage(this.authService.isAdmin());
    }

    this.loadBrandSettings();
    this.setupLoadingOverlay();
  }

  loadBrandSettings(): void {
    // First check if brand settings are already loaded (from app component)
    const currentBrandSettings = this.brandService.getCurrentBrandSettings();
    if (currentBrandSettings) {
      this.setBrandSettings(currentBrandSettings);
      return;
    }

    // Subscribe to brand settings changes (will be triggered when app component loads brand)
    this.brandService.brandSettings$.subscribe(brandSettings => {
      if (brandSettings) {
        this.setBrandSettings(brandSettings);
      }
    });
  }

  private setBrandSettings(brandSettings: any): void {
    this.brandLogo = brandSettings.logo_url || '';
    this.brandName = brandSettings.name;
    this.brandColor = brandSettings.brand_color;
    this.brandId = brandSettings.id;
    
    // Apply brand styling to the page
    BrandService.setCssVars(this.brandColor);
    document.title = `${this.brandName} - Login`;
  }

  private setupLoadingOverlay(): void {
    // Set up beforeunload event (matching original JavaScript)
    window.addEventListener('beforeunload', () => {
      this.showLoadingOverlay();
    });
  }

  private showLoadingOverlay(): void {
    const loadingOverlay = document.getElementById('loadingOverlay');
    if (loadingOverlay) {
      loadingOverlay.style.display = 'flex';
    }
  }

  private hideLoadingOverlay(): void {
    const loadingOverlay = document.getElementById('loadingOverlay');
    if (loadingOverlay) {
      loadingOverlay.style.display = 'none';
    }
  }

  onSubmit(): void {
    if (!this.loginField || !this.password) {
      this.errorMessage = 'Please fill in all fields';
      return;
    }

    if (this.brandId === null) {
      this.errorMessage = 'Brand information not loaded. Please refresh the page.';
      return;
    }

    this.loading = true;
    this.errorMessage = '';
    this.errorType = '';

    // Show loading overlay (matching original behavior)
    this.showLoadingOverlay();

    this.authService.login(this.loginField, this.password, this.brandId).subscribe({
      next: (response) => {
        this.loading = false;
        this.hideLoadingOverlay();

        // Check if profile is incomplete
        if (response.status === 'profile_incomplete') {
          // Redirect to set-profile page (reused for profile completion)
          this.router.navigate(['/set-profile']);
          return;
        }

        // Normal login - redirect to workspace default page or specified URL
        if (response.token) {
          if (this.redirectUrl) {
            this.router.navigateByUrl(this.redirectUrl);
          } else {
            this.navigateToDefaultPage(response.user?.is_admin ?? false);
          }
        }
      },
      error: (error) => {
        this.loading = false;
        this.hideLoadingOverlay();

        // Handle authentication errors with generic messaging to prevent user enumeration
        if (error.status === 401) {
          // Use backend error message or fallback to generic message
          this.errorMessage = error.error?.error || 'Invalid username or password';
          this.errorType = ''; // Clear any specific error type

          // Clear password field and focus it for authentication failure
          this.password = '';
          setTimeout(() => {
            if (this.passwordField) {
              this.passwordField.nativeElement.focus();
            }
          }, 100);
        } else if (error.status === 423) {
          // Account locked - this is safe to be specific about
          this.errorType = 'lock';
          // Extract lock time from backend error message if available
          const lockTimeMatch = error.error?.error?.match(/(\d+)\s+minutes?/);
          this.lockTimeMinutes = lockTimeMatch ? parseInt(lockTimeMatch[1]) : 2;
        } else {
          // Generic error for other cases
          this.errorMessage = error.error?.error || 'Login failed. Please try again.';
          this.errorType = '';
        }
      }
    });
  }

  googleSignIn(): void {
    if (this.brandId === null) return;
    window.location.href = `${environment.apiUrl}/auth/dashboard/google?brand_id=${this.brandId}`;
  }

  togglePasswordVisibility(): void {
    this.showPassword = !this.showPassword;
  }

  private navigateToDefaultPage(isAdmin: boolean): void {
    const page = this.getDefaultPageForWorkspace(isAdmin);
    if (page === '/domain-not-found') {
      this.router.navigate([page], { queryParams: { reason: 'no-workspace' } });
    } else {
      this.router.navigate([page]);
    }
  }

  private getDefaultPageForWorkspace(isAdmin: boolean = false): string {
    // Non-admin users with event or press campaign access are allowed in the campaigns workspace
    const hasCampaignsAccess = this.authService.hasCampaignsAccess();

    // If the stored workspace requires admin access but the user isn't admin (and has no campaigns access), reset to music
    const strictlyAdminWorkspaces: WorkspaceType[] = ['labels', 'admin'];
    const campaignsRequiresAdmin = !hasCampaignsAccess;
    const blockedFromCampaigns = !isAdmin && campaignsRequiresAdmin && this.workspaceService.currentWorkspace === 'campaigns';
    if (!isAdmin && (strictlyAdminWorkspaces.includes(this.workspaceService.currentWorkspace) || blockedFromCampaigns)) {
      this.workspaceService.setWorkspace('music');
    }

    // If collaborator-only user (no music workspace needed), default them to campaigns
    if (!isAdmin && hasCampaignsAccess) {
      const settings = this.brandService.getCurrentBrandSettings();
      if (settings?.feature_music_workspace === false || this.workspaceService.currentWorkspace === 'campaigns') {
        return this.workspaceService.getWorkspaceLandingUrl('campaigns');
      }
    }

    const settings = this.brandService.getCurrentBrandSettings();

    // For non-admin users, check if the music workspace is enabled
    if (!isAdmin && settings?.feature_music_workspace === false) {
      return '/domain-not-found';
    }

    // If the current workspace is music but music is disabled, switch to the first available workspace
    if (this.workspaceService.currentWorkspace === 'music' && settings?.feature_music_workspace === false) {
      const availableWorkspaces = this.workspaceService.getAvailableWorkspaces(isAdmin);
      if (availableWorkspaces.length > 0) {
        this.workspaceService.setWorkspace(availableWorkspaces[0]);
      }
    }

    switch (this.workspaceService.currentWorkspace) {
      case 'music':
        return '/dashboard';
      case 'campaigns':
        return '/campaigns/dashboard';
      case 'labels':
        return '/labels/dashboard';
      case 'admin':
        return '/admin/users';
      default:
        return '/dashboard';
    }
  }
}
