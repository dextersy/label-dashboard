import { Component, OnInit, OnDestroy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, ActivatedRoute } from '@angular/router';
import { ApiService } from '../../services/api.service';
import { AuthService } from '../../services/auth.service';
import { BrandService } from '../../services/brand.service';
import { Subject, debounceTime, distinctUntilChanged } from 'rxjs';
import { validatePassword } from '../../utils/password-utils';
import { IconComponent } from '../../components/shared/icon/icon.component';

export interface UserProfile {
  id: number;
  username: string;
  email_address: string;
  first_name: string;
  last_name: string;
  is_admin: boolean;
  brand_id: number;
  last_login?: Date;
  created_at?: Date;
}

@Component({
    selector: 'app-set-profile',
    imports: [CommonModule, FormsModule, IconComponent],
    templateUrl: './set-profile.component.html',
    styleUrl: './set-profile.component.scss'
})
export class SetProfileComponent implements OnInit, OnDestroy {
  profile: UserProfile | null = null;
  loading: boolean = false;
  saving: boolean = false;
  message: string = '';
  messageType: 'success' | 'error' | '' = '';
  
  // Password fields (matching setprofile.php)
  password: string = '';
  confirmPassword: string = '';

  // Password visibility toggles
  showPassword: boolean = false;
  showConfirmPassword: boolean = false;

  // Form validation (matching setprofile.php validation)
  errors: any = {};
  
  // Username validation
  usernameExists: boolean = false;
  usernameInvalid: boolean = false;
  usernameValid: boolean = false;
  
  // Real-time validation (matching setprofile.php)
  private usernameSubject = new Subject<string>();
  private destroy$ = new Subject<void>();
  
  // Track if username can be changed (matching setprofile.php logic)
  canChangeUsername: boolean = true;
  
  // Invite handling
  inviteHash: string = '';
  artistAccessId: number | null = null;
  eventInviteHash: string = '';
  pressCampaignInviteHash: string = '';
  fundraiserInviteHash: string = '';

  // Profile completion mode (when user has password but no username)
  isProfileCompletionMode: boolean = false;
  passwordAlreadySet: boolean = false;

  // Brand settings (matching original PHP defaults)
  brandLogo: string = 'assets/img/Your Logo Here.png';
  brandName: string = 'Label Dashboard';
  brandColor: string = '#667eea';
  private brandId: number | null = null;

  constructor(
    private router: Router,
    private route: ActivatedRoute,
    private apiService: ApiService,
    private authService: AuthService,
    private brandService: BrandService
  ) {}

  ngOnInit(): void {
    // Check if this is profile completion mode (temp token exists) or invite mode (hash exists)
    const tempUserData = this.authService.getTempUserData();

    // Get invite hash from query parameters first (to determine if this is a legitimate invite flow)
    let hasInviteHash = false;
    this.route.queryParams.subscribe(params => {
      this.inviteHash = params['hash'];
      this.eventInviteHash = params['event_invite_hash'] || '';
      this.pressCampaignInviteHash = params['press_campaign_invite_hash'] || '';
      this.fundraiserInviteHash = params['fundraiser_invite_hash'] || '';
      hasInviteHash = !!this.inviteHash || !!this.eventInviteHash || !!this.pressCampaignInviteHash || !!this.fundraiserInviteHash;
    });

    // Check if user is already fully authenticated (has full auth token, not just temp)
    // Only skip initialization if there's NO invite hash (route transition case)
    const fullAuthToken = localStorage.getItem('auth_token');
    if (fullAuthToken && !hasInviteHash && !tempUserData) {
      // User is already authenticated and not in invite/profile completion flow
      // This can happen during route transitions - skip initialization
      return;
    }

    if (tempUserData) {
      // Profile completion mode - user has password but no username
      this.isProfileCompletionMode = true;
      this.passwordAlreadySet = true;
      this.profile = {
        id: tempUserData.id,
        username: '',
        email_address: tempUserData.email_address,
        first_name: tempUserData.first_name || '',
        last_name: tempUserData.last_name || '',
        is_admin: false,
        brand_id: tempUserData.brand_id
      };
      this.canChangeUsername = true;
      this.setupUsernameValidation();
      this.loadBrandSettings();
    } else {
      // Original invite flow - check for invite hash
      // Note: Don't call logout here if user is already authenticated (they might be accepting multiple invites)
      if (!fullAuthToken) {
        // Only logout if not authenticated (prevents clearing auth during multi-invite acceptance)
        this.authService.logout();
        // Clear any stale temp auth data from previous incomplete profile attempts
        this.authService.clearTempAuthData();
      }

      if (!this.inviteHash && !this.eventInviteHash && !this.pressCampaignInviteHash && !this.fundraiserInviteHash) {
        this.showMessage('Invalid or expired invitation link', 'error');
        return;
      }

      if (!this.inviteHash && (this.eventInviteHash || this.pressCampaignInviteHash || this.fundraiserInviteHash)) {
        // Collaboration invite path: no artist invite data to load, show a blank account creation form
        this.profile = { id: 0, username: '', email_address: '', first_name: '', last_name: '', is_admin: false, brand_id: 0 };
        this.setupUsernameValidation();
        this.loadBrandSettings();
        return;
      }

      this.loadInviteData();
      this.setupUsernameValidation();
      this.loadBrandSettings();
    }
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  loadBrandSettings(): void {
    this.brandService.loadBrandByDomain().subscribe({
      next: (brandSettings) => {
        this.brandLogo = brandSettings.logo_url || 'assets/img/Your Logo Here.png';
        this.brandName = brandSettings.name;
        this.brandId = brandSettings.id;
        this.brandColor = brandSettings.brand_color;
        
        // Apply brand styling to the page
        BrandService.setCssVars(this.brandColor);
        document.title = `${this.brandName} - Login`;
      },
      error: (error) => {
        console.error('Error loading brand settings:', error);
        const currentUrl = window.location.href;
        this.router.navigate(['/domain-not-found'], { 
          queryParams: { returnUrl: currentUrl } 
        });
      }
    });
  }

  private setupUsernameValidation(): void {
    // Real-time username validation (matching setprofile.php)
    this.usernameSubject.pipe(
      debounceTime(500),
      distinctUntilChanged()
    ).subscribe(username => {
      this.validateUsername(username);
    });
  }

  loadInviteData(): void {
    this.loading = true;
    this.apiService.getInviteData(this.inviteHash).subscribe({
      next: (data) => {
        this.profile = data.user;
        this.artistAccessId = data.artist_access_id;
        // Check if username can be changed (matching setprofile.php logic)
        this.canChangeUsername = !this.profile?.username || this.profile.username === '';
        this.loading = false;
      },
      error: (error) => {
        this.loading = false;
        console.error('Error loading invite data:', error);
        // Use backend error message for all invite errors
        const errorMessage = error.error?.error || 'Invalid or expired invitation';
        this.showMessage(errorMessage, 'error');
      }
    });
  }

  onUsernameChange(username: string): void {
    this.usernameSubject.next(username);
  }

  private validateUsername(username: string): void {
    if (!username || !this.canChangeUsername) return;

    // Reset validation states
    this.usernameExists = false;
    this.usernameInvalid = false;
    this.usernameValid = false;

    // Check username pattern (matching backend validation in authController.ts)
    const pattern = /^[a-zA-Z0-9_-]{3,30}$/;
    if (!pattern.test(username)) {
      this.usernameInvalid = true;
      return;
    }

    // Collaboration invites don't load a profile, so use the brand whose site this is.
    // Without a brand the API would check brand 1; the username is checked again on submit anyway.
    const brandId = this.profile?.brand_id || this.brandId;
    if (!brandId) return;

    // Check if username exists
    this.apiService.checkUsernameExists(username, brandId).subscribe({
      next: (response) => {
        if (response.result === 'true') {
          this.usernameExists = true;
        } else {
          this.usernameValid = true;
        }
      },
      error: (error) => {
        console.error('Error checking username:', error);
      }
    });
  }

  onSubmit(): void {
    if (!this.profile) return;

    this.clearErrors();

    if (!this.validateForm()) {
      return;
    }

    this.saving = true;
    this.message = '';

    if (this.isProfileCompletionMode) {
      // Profile completion mode - call completeProfile API
      this.authService.completeProfile(
        this.profile.username,
        this.profile.first_name || undefined,
        this.profile.last_name || undefined
      ).subscribe({
        next: (response) => {
          this.showMessage('Profile completed successfully!', 'success');
          // Token already stored by authService.completeProfile
          // Keep saving = true to prevent duplicate submissions during navigation delay
          setTimeout(() => {
            this.router.navigate(['/dashboard']).catch((error) => {
              console.error('Navigation error:', error);
              this.saving = false;
              this.showMessage('Redirecting failed. Please click the dashboard link to continue.', 'error');
            });
          }, 1000);
        },
        error: (error) => {
          this.saving = false;
          // Handle validation errors - DO NOT clear temp auth data so user can retry
          if (error.status === 409) {
            this.errors.username = 'This username is already taken. Please choose another.';
          } else if (error.status === 400) {
            this.showMessage(error.error?.error || 'Please check your input and try again', 'error');
          } else if (error.status === 401) {
            // Session expired - clear temp auth data and redirect to login
            this.showMessage('Your session has expired. Please log in again.', 'error');
            this.authService.clearTempAuthData();
            setTimeout(() => {
              this.router.navigate(['/login']);
            }, 2000);
          } else {
            // Other errors - DO NOT clear temp auth data so user can retry
            this.showMessage(error.error?.error || 'Error completing profile', 'error');
          }
        }
      });
    } else if (this.eventInviteHash || this.pressCampaignInviteHash || this.fundraiserInviteHash) {
      // Collaboration invite flow — update the pre-created user and accept the invite in one call
      const sharedProfileFields = {
        first_name: this.profile.first_name,
        last_name: this.profile.last_name,
        username: this.canChangeUsername ? this.profile.username : undefined,
        password: this.password,
      };
      const apiCall = this.eventInviteHash
        ? this.apiService.setupEventInviteProfile({ event_invite_hash: this.eventInviteHash, ...sharedProfileFields })
        : this.pressCampaignInviteHash
          ? this.apiService.setupPressCampaignInviteProfile({ invite_hash: this.pressCampaignInviteHash, ...sharedProfileFields })
          : this.apiService.setupFundraiserInviteProfile({ invite_hash: this.fundraiserInviteHash, ...sharedProfileFields });
      const redirectPath = this.eventInviteHash
        ? '/campaigns/events/tickets'
        : this.pressCampaignInviteHash
          ? '/campaigns/press'
          : '/campaigns/fundraisers';
      apiCall.subscribe({
        next: (response) => {
          if (response.token) {
            localStorage.setItem('auth_token', response.token);
            this.authService.updateUserData(response.user);
            this.router.navigate([redirectPath]);
          }
        },
        error: (error) => {
          this.saving = false;
          if (error.status === 400) {
            if (error.error.errors) {
              this.errors = error.error.errors;
            } else if (error.error.details && Array.isArray(error.error.details)) {
              this.errors.password = error.error.details.join('. ');
            } else {
              this.showMessage(error.error?.error || 'Error setting up profile', 'error');
            }
          } else {
            this.showMessage(error.error?.error || 'Error setting up profile', 'error');
          }
        }
      });
    } else {
      // Artist invite flow - call setupUserProfile API
      const setupData = {
        id: this.profile.id,
        username: this.canChangeUsername ? this.profile.username : undefined,
        first_name: this.profile.first_name,
        last_name: this.profile.last_name,
        password: this.password,
        brand_id: this.profile.brand_id,
        is_admin: this.profile.is_admin,
        invite_hash: this.inviteHash,
        artist_access_id: this.artistAccessId
      };

      this.apiService.setupUserProfile(setupData).subscribe({
        next: (response) => {
          if (response.token) {
            localStorage.setItem('auth_token', response.token);
            this.authService.updateUserData(response.user);
            this.router.navigate(['/dashboard']).catch((error) => {
              console.error('Navigation error:', error);
              this.saving = false;
              this.showMessage('Redirecting failed. Please click the dashboard link to continue.', 'error');
            });
          }
        },
        error: (error) => {
          this.saving = false;
          if (error.status === 400) {
            if (error.error.errors) {
              this.errors = error.error.errors;
            } else if (error.error.details && Array.isArray(error.error.details)) {
              this.errors.password = error.error.details.join('. ');
            } else {
              this.showMessage(error.error?.error || error.error?.message || 'Error setting up profile', 'error');
            }
          } else {
            this.showMessage(error.error?.message || 'Error setting up profile', 'error');
          }
        }
      });
    }
  }


  private validateForm(): boolean {
    const errors: any = {};

    // Username validation (matching setprofile.php)
    if (this.canChangeUsername) {
      if (!this.profile?.username?.trim()) {
        errors.username = 'Username is required';
      } else if (this.usernameInvalid) {
        errors.username = 'Username must be 3-30 characters and contain only letters, numbers, underscores, and hyphens';
      } else if (this.usernameExists) {
        errors.username = 'Sorry, this username is already in use. Please choose another';
      }
    }

    // In profile completion mode, first/last name are optional
    // In invite mode, they are required
    if (!this.isProfileCompletionMode) {
      if (!this.profile?.first_name?.trim()) {
        errors.first_name = 'First name is required';
      }

      if (!this.profile?.last_name?.trim()) {
        errors.last_name = 'Last name is required';
      }
    }

    // Password validation (skip in profile completion mode - password already set)
    if (!this.isProfileCompletionMode) {
      if (!this.password?.trim()) {
        errors.password = 'Password is required';
      } else {
        // Validate password against security requirements
        const validation = validatePassword(this.password);
        if (!validation.isValid) {
          errors.password = validation.errors.join('. ');
        }
      }

      if (!this.confirmPassword?.trim()) {
        errors.confirmPassword = 'Please confirm your chosen password';
      }

      if (this.password && this.confirmPassword && this.password !== this.confirmPassword) {
        errors.passwordMismatch = 'Oops, the passwords did not match. Please check your password again';
      }
    }

    this.errors = errors;
    return Object.keys(errors).length === 0;
  }

  private clearErrors(): void {
    this.errors = {};
    this.message = '';
    this.usernameExists = false;
    this.usernameInvalid = false;
    this.usernameValid = false;
  }

  private showMessage(message: string, type: 'success' | 'error'): void {
    this.message = message;
    this.messageType = type;
  }

  togglePasswordVisibility(): void {
    this.showPassword = !this.showPassword;
  }

  toggleConfirmPasswordVisibility(): void {
    this.showConfirmPassword = !this.showConfirmPassword;
  }

  goToLogin(): void {
    // Clear temp auth data when user explicitly abandons profile completion flow
    // This prevents stale session data but means user must re-authenticate
    this.authService.clearTempAuthData();
    this.router.navigate(['/login']);
  }
}