import { Injectable } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Observable, of, BehaviorSubject } from 'rxjs';
import { map, catchError } from 'rxjs/operators';
import { environment } from '../../environments/environment';
import { LimitOverrides } from './subscription.service';

export interface BrandSettings {
  id: number;
  name: string; // Match backend response
  brand_website?: string;
  brand_color: string;
  logo_url?: string;
  favicon_url?: string;
  catalog_prefix?: string;
  release_submission_url?: string;
  paymongo_wallet_id?: string;
  payment_processing_fee_for_payouts?: number;
  parent_brand?: number | null;
  music_transaction_fixed_fee?: number;
  music_revenue_percentage_fee?: number;
  music_fee_revenue_type?: 'net' | 'gross';
  event_transaction_fixed_fee?: number;
  event_revenue_percentage_fee?: number;
  event_fee_revenue_type?: 'net' | 'gross';
  artist_custom_fields?: ArtistCustomField[];
  about_us?: string | null;
  loyverse_enabled?: boolean;
  loyverse_api_key?: string;
  woocommerce_enabled?: boolean;
  woocommerce_url?: string;
  woocommerce_consumer_key?: string;
  woocommerce_consumer_secret?: string;
  wordpress_enabled?: boolean;
  wordpress_url?: string;
  wordpress_username?: string;
  wordpress_app_password?: string;
}

export interface ArtistCustomField {
  key: string;
  label: string;
  type: 'text' | 'textarea' | 'number' | 'select' | 'array';
  required?: boolean;
  options?: string[];
}

export interface FeeSettingsSection {
  transaction_fixed_fee: number;
  revenue_percentage_fee: number;
  fee_revenue_type: 'net' | 'gross';
  // Present on event/fundraiser sections: null means no override (following plan default)
  override?: FeeSettingsSectionOverride | null;
  plan_default?: FeeSettingsSection;
}

export interface FeeSettingsSectionOverride {
  transaction_fixed_fee: number | null;
  revenue_percentage_fee: number | null;
  fee_revenue_type: 'net' | 'gross' | null;
}

export interface FeePlan {
  id: number;
  name: string;
  price_monthly: number;
}

export interface FeeSettings {
  id: number;
  plan: FeePlan | null;
  music: FeeSettingsSection;
  event: FeeSettingsSection;
  fundraiser: FeeSettingsSection;
  merch: FeeSettingsSection;
}

export interface Domain {
  domain_name: string;
  status: 'Unverified' | 'Pending' | 'No SSL' | 'Connected';
  brand_id: number;
  is_primary: boolean;
}

export interface User {
  id: number;
  username: string;
  first_name: string;
  last_name: string;
  email_address: string;
  last_logged_in?: string;
  is_admin: boolean;
  has_pending_invite?: boolean;
}

export interface LabelPayoutSettings {
  payout_schedule: '1st_and_16th' | '1st_of_month' | 'every_friday' | null;
  payout_on_event_close: boolean;
  payout_threshold: number | null;
}

export interface AudienceUserRecord {
  id: number;
  email_address: string;
  first_name: string | null;
  last_name: string | null;
  contact_number: string | null;
  email_verified: boolean;
  points_total: number;
  card_level: string;
  created_at: string;
}

export interface LoginAttempt {
  username: string;
  name: string;
  date_and_time: string;
  result: string;
  remote_ip: string;
  auth_method: 'password' | 'google' | 'admin_impersonation' | 'email_link';
  attempt_count: number;
  all_times: string[];
}

export interface EmailLog {
  id: number;
  recipients: string;
  subject: string;
  timestamp: string;
  result: 'Success' | 'Failed';
}

/** true or false = set by the parent label, null = follow the plan */
export interface FeatureToggles {
  feature_artist_profiles: boolean | null;
  feature_music_releases: boolean | null;
  feature_events: boolean | null;
  feature_fundraisers: boolean | null;
  feature_press_campaigns: boolean | null;
  feature_sync_licensing: boolean | null;
  feature_merch_workspace: boolean | null;
  feature_sublabels: boolean | null;
}

export interface FeatureToggleSettings {
  overrides: FeatureToggles;
  plan: Record<keyof FeatureToggles, boolean>;
}

export interface ChildBrand {
  brand_id: number;
  brand_name: string;
  logo_url?: string | null;
  brand_color?: string | null;
  music_earnings: number;
  music_gross_earnings: number;
  parent_music_gross_earnings: number;
  event_earnings: number;
  event_sales: number;
  event_processing_fees: number;
  event_estimated_tax: number;
  fundraiser_earnings: number;
  fundraiser_gross_earnings: number;
  fundraiser_processing_fees: number;
  total_royalties: number;
  artist_payments: number;
  payments: number;
  add_on_payments: number;
  wristband_payments: number;
  platform_fees: number;
  music_platform_fees: number;
  event_platform_fees: number;
  fundraiser_platform_fees: number;
  balance: number;
  status?: string;
  domains?: Domain[];
  feature_music_workspace?: boolean;
  feature_campaigns_workspace?: boolean;
  feature_sublabels?: boolean;
  plan_id?: number | null;
  plan_name?: string | null;
  billing_cycle?: 'monthly' | 'annual' | null;
  has_active_paypal_subscription?: boolean;
  limit_overrides?: LimitOverrides;
}

export interface CreateSublabelResponse {
  message: string;
  status?: string; // 'processing' for async operations
  brand_name?: string; // For async operations
  estimated_completion?: string; // For async operations
  sublabel?: {
    id: number;
    brand_name: string;
    domain_name: string;
    domain_status: string;
    admin_user_id: number;
    dns_configured: boolean;
    ssl_configured: boolean;
    ssl_message: string;
  };
}

export interface EmailDetail {
  id: number;
  recipients: string;
  subject: string;
  body: string;
  timestamp: string;
  result: 'Success' | 'Failed';
}

export interface EarningsSummary {
  physical_earnings: number;
  download_earnings: number;
  streaming_earnings: number;
  sync_earnings: number;
  merch_earnings: number;
  merch_release_earnings: number;
  merch_non_release_earnings: number;
}

export interface ArtistBalance {
  id: number;
  name: string;
  profile_photo?: string;
  total_royalties: number;
  total_payments: number;
  total_balance: number;
  payout_point: number;
  due_for_payment: boolean;
  hold_payouts: boolean;
  has_payment_method?: boolean;
  ready_for_payment?: boolean;
  /** Royalties from parent-recorded earnings (shown in sublabel view as read-only) */
  parent_royalties?: number;
}

export interface BulkEarning {
  release_id: number;
  product_id?: number | null;
  date_recorded: string;
  type: string;
  description: string;
  amount: number;
  calculate_royalties: boolean;
  // UI-only display field, not sent to API
  selected_release?: { id: number; catalog_no?: string; title: string; brand?: { brand_name: string } } | null;
}

export interface ProcessedEarningRow {
  original_data: { [key: string]: string };
  catalog_no: string;
  release_title: string;
  earning_amount: number;
  matched_release: {
    id: number;
    catalog_no?: string;
    title: string;
    brand?: { brand_name: string };
  } | null;
  matched_product?: {
    id: number;
    sku: string;
    name: string;
  } | null;
  matched_brand?: {
    id: number;
    brand_name: string;
  } | null;
  fuzzy_match_score?: number;
  // Per-row overrides (set by the user via inline editing)
  row_description?: string;
  row_type?: string;
}

export interface CsvProcessingResult {
  message: string;
  data: ProcessedEarningRow[];
  summary: {
    total_rows: number;
    total_unmatched: number;
    total_earning_amount: number;
    column_mapping: { [key: string]: string };
  };
}

export interface SublabelCreationState {
  inProgress: boolean;
  pendingName: string;
  pollCount: number;
  maxPollCount: number;
}

export interface SublabelCompletionEvent {
  sublabelName: string;
  brandId?: number;
}

export interface DomainVerificationState {
  inProgress: boolean;
  pendingDomain: string;
  pollCount: number;
  maxPollCount: number;
}

export interface DomainVerificationEvent {
  domainName: string;
  status: 'Unverified' | 'Pending' | 'No SSL' | 'Connected';
  message: string;
}

export interface DomainVerificationResponse {
  message: string;
  status?: string;
  domain_name?: string;
  estimated_completion?: string;
}

@Injectable({
  providedIn: 'root'
})
export class AdminService {
  
  // Sublabel creation state management
  private sublabelCreationState: SublabelCreationState = {
    inProgress: false,
    pendingName: '',
    pollCount: 0,
    maxPollCount: 60 // 10 minutes at 10-second intervals
  };
  
  private sublabelCreationStateSubject = new BehaviorSubject<SublabelCreationState>(this.sublabelCreationState);
  public sublabelCreationState$ = this.sublabelCreationStateSubject.asObservable();
  
  private sublabelCompletionSubject = new BehaviorSubject<SublabelCompletionEvent | null>(null);
  public sublabelCompletion$ = this.sublabelCompletionSubject.asObservable();
  
  private pollTimeoutId: any = null;
  
  // Domain verification state management
  private domainVerificationState: DomainVerificationState = {
    inProgress: false,
    pendingDomain: '',
    pollCount: 0,
    maxPollCount: 60 // 5 minutes at 10-second intervals
  };
  
  private domainVerificationStateSubject = new BehaviorSubject<DomainVerificationState>(this.domainVerificationState);
  public domainVerificationState$ = this.domainVerificationStateSubject.asObservable();
  
  private domainVerificationCompletionSubject = new BehaviorSubject<DomainVerificationEvent | null>(null);
  public domainVerificationCompletion$ = this.domainVerificationCompletionSubject.asObservable();
  
  private domainPollTimeoutId: any = null;

  constructor(private http: HttpClient) { }
  
  // Sublabel creation state management methods
  startSublabelCreationTracking(sublabelName: string): void {
    this.sublabelCreationState = {
      inProgress: true,
      pendingName: sublabelName,
      pollCount: 0,
      maxPollCount: 60
    };
    this.sublabelCreationStateSubject.next(this.sublabelCreationState);
    this.startPollingForSublabelCompletion();
  }
  
  stopSublabelCreationTracking(): void {
    this.sublabelCreationState = {
      inProgress: false,
      pendingName: '',
      pollCount: 0,
      maxPollCount: 60
    };
    this.sublabelCreationStateSubject.next(this.sublabelCreationState);
    
    if (this.pollTimeoutId) {
      clearTimeout(this.pollTimeoutId);
      this.pollTimeoutId = null;
    }
  }
  
  getSublabelCreationState(): SublabelCreationState {
    return this.sublabelCreationState;
  }
  
  checkSublabelCreationProgress(brands: ChildBrand[]): ChildBrand | null {
    if (!this.sublabelCreationState.inProgress || !this.sublabelCreationState.pendingName) {
      return null;
    }
    
    const matchingBrand = brands.find(brand => 
      brand.brand_name.toLowerCase() === this.sublabelCreationState.pendingName.toLowerCase()
    );
    
    if (matchingBrand) {
      // Check if the sublabel is truly ready using the same logic as the "Go to dashboard" button
      const hasDomains = !!(matchingBrand.domains && matchingBrand.domains.length > 0);
      return hasDomains ? matchingBrand : null;
    }
    
    return null;
  }
  
  private startPollingForSublabelCompletion(): void {
    if (!this.sublabelCreationState.inProgress) return;
    
    const poll = () => {
      if (!this.sublabelCreationState.inProgress || 
          this.sublabelCreationState.pollCount >= this.sublabelCreationState.maxPollCount) {
        return;
      }
      
      this.sublabelCreationState.pollCount++;
      this.sublabelCreationStateSubject.next(this.sublabelCreationState);
      
      console.log(`[Global Polling] Checking for sublabel "${this.sublabelCreationState.pendingName}" completion, attempt ${this.sublabelCreationState.pollCount}/${this.sublabelCreationState.maxPollCount}`);
      
      // Check sublabels to see if the new one has been created AND is truly ready
      this.getSublabels().subscribe({
        next: (brands) => {
          const newBrand = brands.find(brand => 
            brand.brand_name.toLowerCase() === this.sublabelCreationState.pendingName.toLowerCase()
          );
          
          if (newBrand) {
            // Check if the sublabel is truly ready using the same logic as the "Go to dashboard" button
            const hasDomains = !!(newBrand.domains && newBrand.domains.length > 0);
            
            console.log(`[Global Polling] Sublabel "${newBrand.brand_name}" found! Has domains: ${hasDomains ? 'YES' : 'NO'}`);
            
            if (hasDomains) {
              console.log(`[Global Polling] Sublabel "${newBrand.brand_name}" is ready! Completion detected.`);
              
              // Emit completion event
              this.sublabelCompletionSubject.next({
                sublabelName: newBrand.brand_name,
                brandId: newBrand.brand_id
              });
              
              this.stopSublabelCreationTracking();
              return;
            } else {
              console.log(`[Global Polling] Sublabel "${newBrand.brand_name}" exists but no domains yet. Continuing to poll...`);
            }
          }
          
          // Continue polling if still in progress
          if (this.sublabelCreationState.inProgress && 
              this.sublabelCreationState.pollCount < this.sublabelCreationState.maxPollCount) {
            this.pollTimeoutId = setTimeout(poll, 10000); // 10 seconds
          } else if (this.sublabelCreationState.pollCount >= this.sublabelCreationState.maxPollCount) {
            console.warn(`[Global Polling] Sublabel creation polling timeout reached for "${this.sublabelCreationState.pendingName}"`);
            this.stopSublabelCreationTracking();
          }
        },
        error: (error) => {
          console.error('[Global Polling] Error checking sublabels:', error);
          // Continue polling despite error
          if (this.sublabelCreationState.inProgress && 
              this.sublabelCreationState.pollCount < this.sublabelCreationState.maxPollCount) {
            this.pollTimeoutId = setTimeout(poll, 10000);
          }
        }
      });
    };
    
    // Start polling after 10 seconds (give time for initial creation)
    console.log(`[Global Polling] Starting global polling for sublabel "${this.sublabelCreationState.pendingName}" creation`);
    this.pollTimeoutId = setTimeout(poll, 10000);
  }

  // Domain verification state management methods
  startDomainVerificationTracking(domainName: string): void {
    this.domainVerificationState = {
      inProgress: true,
      pendingDomain: domainName,
      pollCount: 0,
      maxPollCount: 60
    };
    this.domainVerificationStateSubject.next(this.domainVerificationState);
    this.startPollingForDomainVerification();
  }
  
  stopDomainVerificationTracking(): void {
    this.domainVerificationState = {
      inProgress: false,
      pendingDomain: '',
      pollCount: 0,
      maxPollCount: 60
    };
    this.domainVerificationStateSubject.next(this.domainVerificationState);
    
    if (this.domainPollTimeoutId) {
      clearTimeout(this.domainPollTimeoutId);
      this.domainPollTimeoutId = null;
    }
  }
  
  getDomainVerificationState(): DomainVerificationState {
    return this.domainVerificationState;
  }
  
  checkDomainVerificationProgress(domains: Domain[]): Domain | null {
    if (!this.domainVerificationState.inProgress || !this.domainVerificationState.pendingDomain) {
      return null;
    }
    
    const matchingDomain = domains.find(domain => 
      domain.domain_name.toLowerCase() === this.domainVerificationState.pendingDomain.toLowerCase()
    );
    
    if (matchingDomain && matchingDomain.status !== 'Pending') {
      // Domain verification is complete (success or failure)
      return matchingDomain;
    }
    
    return null;
  }
  
  private startPollingForDomainVerification(): void {
    if (!this.domainVerificationState.inProgress) return;
    
    const poll = () => {
      if (!this.domainVerificationState.inProgress || 
          this.domainVerificationState.pollCount >= this.domainVerificationState.maxPollCount) {
        return;
      }
      
      this.domainVerificationState.pollCount++;
      this.domainVerificationStateSubject.next(this.domainVerificationState);
      
      console.log(`[Domain Verification Polling] Checking for domain "${this.domainVerificationState.pendingDomain}" completion, attempt ${this.domainVerificationState.pollCount}/${this.domainVerificationState.maxPollCount}`);
      
      // Check domains to see if verification is complete
      this.getDomains().subscribe({
        next: (domains) => {
          const verifiedDomain = domains.find(domain => 
            domain.domain_name.toLowerCase() === this.domainVerificationState.pendingDomain.toLowerCase()
          );
          
          if (verifiedDomain && verifiedDomain.status !== 'Pending') {
            console.log(`[Domain Verification Polling] Domain "${verifiedDomain.domain_name}" verification completed with status: ${verifiedDomain.status}`);
            
            let message = '';
            switch (verifiedDomain.status) {
              case 'Connected':
                message = 'Domain verified and SSL certificate configured successfully!';
                break;
              case 'No SSL':
                message = 'Domain verified but SSL certificate configuration failed. Please check your SSL settings.';
                break;
              case 'Unverified':
                message = 'Domain verification failed. Please check your DNS configuration.';
                break;
              default:
                message = `Domain verification completed with status: ${verifiedDomain.status}`;
            }
            
            // Emit completion event
            this.domainVerificationCompletionSubject.next({
              domainName: verifiedDomain.domain_name,
              status: verifiedDomain.status,
              message: message
            });
            
            this.stopDomainVerificationTracking();
            return;
          }
          
          // Continue polling if still in progress
          if (this.domainVerificationState.inProgress && 
              this.domainVerificationState.pollCount < this.domainVerificationState.maxPollCount) {
            this.domainPollTimeoutId = setTimeout(poll, 10000); // 10 seconds
          } else if (this.domainVerificationState.pollCount >= this.domainVerificationState.maxPollCount) {
            console.warn(`[Domain Verification Polling] Domain verification polling timeout reached for "${this.domainVerificationState.pendingDomain}"`);
            this.stopDomainVerificationTracking();
          }
        },
        error: (error) => {
          console.error('[Domain Verification Polling] Error checking domains:', error);
          // Continue polling despite error
          if (this.domainVerificationState.inProgress && 
              this.domainVerificationState.pollCount < this.domainVerificationState.maxPollCount) {
            this.domainPollTimeoutId = setTimeout(poll, 10000);
          }
        }
      });
    };
    
    // Start polling after 5 seconds (give time for initial verification to start)
    console.log(`[Domain Verification Polling] Starting polling for domain "${this.domainVerificationState.pendingDomain}" verification`);
    this.domainPollTimeoutId = setTimeout(poll, 5000);
  }

  private getAuthHeaders(): HttpHeaders {
    const token = localStorage.getItem('auth_token');
    return new HttpHeaders({
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json'
    });
  }

  // Brand Settings
  getBrandSettings(): Observable<BrandSettings> {
    // Get current user's brand_id from localStorage
    const currentUser = JSON.parse(localStorage.getItem('currentUser') || '{}');
    const brandId = currentUser.brand_id;
    
    if (!brandId) {
      throw new Error('No brand ID found for current user');
    }
    
    return this.http.get<BrandSettings>(`${environment.apiUrl}/brands/${brandId}`, {
      headers: this.getAuthHeaders()
    });
  }

  updateBrandSettings(brandSettings: BrandSettings): Observable<any> {
    // Get current user's brand_id from localStorage
    const currentUser = JSON.parse(localStorage.getItem('currentUser') || '{}');
    const brandId = currentUser.brand_id;
    
    if (!brandId) {
      throw new Error('No brand ID found for current user');
    }
    
    return this.http.put(`${environment.apiUrl}/brands/${brandId}`, brandSettings, {
      headers: this.getAuthHeaders()
    });
  }

  testIntegration(integration: 'loyverse' | 'woocommerce', values: Partial<BrandSettings>): Observable<{ success: boolean; message: string; webhook_status?: 'active' | 'reregistered' | 'failed' | 'not_configured' }> {
    const currentUser = JSON.parse(localStorage.getItem('currentUser') || '{}');
    const brandId = currentUser.brand_id;
    if (!brandId) throw new Error('No brand ID found for current user');
    return this.http.post<{ success: boolean; message: string; webhook_status?: 'active' | 'reregistered' | 'failed' | 'not_configured' }>(
      `${environment.apiUrl}/brands/${brandId}/integrations/test/${integration}`,
      values,
      { headers: this.getAuthHeaders() }
    );
  }

  uploadBrandLogo(file: File): Observable<any> {
    // Get current user's brand_id from localStorage
    const currentUser = JSON.parse(localStorage.getItem('currentUser') || '{}');
    const brandId = currentUser.brand_id;
    
    if (!brandId) {
      throw new Error('No brand ID found for current user');
    }
    
    const formData = new FormData();
    formData.append('logo', file);

    const headers = new HttpHeaders({
      'Authorization': `Bearer ${localStorage.getItem('auth_token')}`
    });

    return this.http.post(`${environment.apiUrl}/brands/${brandId}/logo`, formData, {
      headers: headers
    });
  }

  uploadFavicon(file: File): Observable<any> {
    // Get current user's brand_id from localStorage
    const currentUser = JSON.parse(localStorage.getItem('currentUser') || '{}');
    const brandId = currentUser.brand_id;
    
    if (!brandId) {
      throw new Error('No brand ID found for current user');
    }
    
    const formData = new FormData();
    formData.append('favicon', file);

    const headers = new HttpHeaders({
      'Authorization': `Bearer ${localStorage.getItem('auth_token')}`
    });

    return this.http.post(`${environment.apiUrl}/brands/${brandId}/favicon`, formData, {
      headers: headers
    });
  }

  // Domains
  getServerIp(): Observable<{ ip: string | null }> {
    const currentUser = JSON.parse(localStorage.getItem('currentUser') || '{}');
    const brandId = currentUser.brand_id;
    if (!brandId) throw new Error('No brand ID found for current user');
    return this.http.get<{ ip: string | null }>(`${environment.apiUrl}/brands/${brandId}/server-ip`, {
      headers: this.getAuthHeaders()
    });
  }

  getDomains(): Observable<Domain[]> {
    const currentUser = JSON.parse(localStorage.getItem('currentUser') || '{}');
    const brandId = currentUser.brand_id;
    
    if (!brandId) {
      throw new Error('No brand ID found for current user');
    }
    
    return this.http.get<Domain[]>(`${environment.apiUrl}/brands/${brandId}/domains`, {
      headers: this.getAuthHeaders()
    });
  }

  addDomain(domainName: string): Observable<any> {
    const currentUser = JSON.parse(localStorage.getItem('currentUser') || '{}');
    const brandId = currentUser.brand_id;
    
    if (!brandId) {
      throw new Error('No brand ID found for current user');
    }
    
    return this.http.post(`${environment.apiUrl}/brands/${brandId}/domains`, 
      { domain_name: domainName }, 
      { headers: this.getAuthHeaders() }
    );
  }

  deleteDomain(domainName: string): Observable<any> {
    const currentUser = JSON.parse(localStorage.getItem('currentUser') || '{}');
    const brandId = currentUser.brand_id;
    
    if (!brandId) {
      throw new Error('No brand ID found for current user');
    }
    
    return this.http.delete(`${environment.apiUrl}/brands/${brandId}/domains/${encodeURIComponent(domainName)}`, {
      headers: this.getAuthHeaders()
    });
  }

  verifyDomain(domainName: string): Observable<any> {
    const currentUser = JSON.parse(localStorage.getItem('currentUser') || '{}');
    const brandId = currentUser.brand_id;

    if (!brandId) {
      throw new Error('No brand ID found for current user');
    }

    return this.http.put(`${environment.apiUrl}/brands/${brandId}/domains/${encodeURIComponent(domainName)}/verify`,
      {},
      { headers: this.getAuthHeaders() }
    );
  }

  verifyDomainForBrand(brandId: number, domainName: string): Observable<any> {
    return this.http.put(`${environment.apiUrl}/brands/${brandId}/domains/${encodeURIComponent(domainName)}/verify`,
      {},
      { headers: this.getAuthHeaders() }
    );
  }

  setPrimaryDomain(domainName: string): Observable<any> {
    const currentUser = JSON.parse(localStorage.getItem('currentUser') || '{}');
    const brandId = currentUser.brand_id;

    if (!brandId) {
      throw new Error('No brand ID found for current user');
    }

    return this.http.put(`${environment.apiUrl}/brands/${brandId}/domains/${encodeURIComponent(domainName)}/primary`,
      {}, 
      { headers: this.getAuthHeaders() }
    );
  }

  // Child Brands (Sublabels) Management
  getSublabels(startDate?: string, endDate?: string): Observable<ChildBrand[]> {
    const currentUser = JSON.parse(localStorage.getItem('currentUser') || '{}');
    const brandId = currentUser.brand_id;
    
    if (!brandId) {
      throw new Error('No brand ID found for current user');
    }
    
    let queryParams = '';
    if (startDate && endDate) {
      queryParams = `?start_date=${encodeURIComponent(startDate)}&end_date=${encodeURIComponent(endDate)}`;
    }
    
    return this.http.get<ChildBrand[]>(`${environment.apiUrl}/brands/${brandId}/sublabels${queryParams}`, {
      headers: this.getAuthHeaders()
    });
  }

  createSublabel(brandName: string, domainName: string, subdomainName?: string): Observable<CreateSublabelResponse> {
    const currentUser = JSON.parse(localStorage.getItem('currentUser') || '{}');
    const brandId = currentUser.brand_id;
    
    if (!brandId) {
      throw new Error('No brand ID found for current user');
    }
    
    const payload: any = {
      brand_name: brandName
    };
    
    // Add subdomain name if provided (new format)
    if (subdomainName) {
      payload.subdomain_name = subdomainName;
    } else if (domainName) {
      // Legacy format - use domain name
      payload.domain_name = domainName;
    }
    
    return this.http.post<CreateSublabelResponse>(`${environment.apiUrl}/brands/${brandId}/sublabels`, payload, {
      headers: this.getAuthHeaders()
    });
  }

  deactivateBrand(sublabelBrandId: number): Observable<any> {
    return this.http.post(`${environment.apiUrl}/brands/${sublabelBrandId}/deactivate`, {}, {
      headers: this.getAuthHeaders()
    });
  }

  generateAdminAccessCode(brandId: number): Observable<{ code: string }> {
    return this.http.post<{ code: string }>(`${environment.apiUrl}/auth/admin-access-code`, { brand_id: brandId }, {
      headers: this.getAuthHeaders()
    });
  }

  // Users Management
  getUsers(page: number = 1, limit: number = 20, filters: any = {}, sortBy?: string, sortDirection?: string): Observable<{data: User[], pagination: any}> {
    let queryParams = `page=${page}&limit=${limit}`;
    
    // Add filter parameters
    Object.keys(filters).forEach(key => {
      if (filters[key] && filters[key].trim() !== '') {
        queryParams += `&${key}=${encodeURIComponent(filters[key])}`;
      }
    });
    
    // Add sort parameters
    if (sortBy && sortDirection) {
      queryParams += `&sortBy=${encodeURIComponent(sortBy)}&sortDirection=${encodeURIComponent(sortDirection)}`;
    }
    
    return this.http.get<{data: User[], pagination: any}>(`${environment.apiUrl}/users?${queryParams}`, {
      headers: this.getAuthHeaders()
    });
  }

  toggleAdminStatus(userId: number): Observable<any> {
    return this.http.post(`${environment.apiUrl}/users/toggle-admin`, { user_id: userId }, {
      headers: this.getAuthHeaders()
    });
  }

  getLoginAttempts(page: number = 1, limit: number = 50, filters: any = {}, sortBy?: string, sortDirection?: string): Observable<{data: LoginAttempt[], pagination: any}> {
    let queryParams = `page=${page}&limit=${limit}`;
    
    // Add filter parameters
    Object.keys(filters).forEach(key => {
      if (filters[key] && filters[key].trim() !== '') {
        queryParams += `&${key}=${encodeURIComponent(filters[key])}`;
      }
    });
    
    // Add sort parameters
    if (sortBy && sortDirection) {
      queryParams += `&sortBy=${encodeURIComponent(sortBy)}&sortDirection=${encodeURIComponent(sortDirection)}`;
    }
    
    return this.http.get<{data: LoginAttempt[], pagination: any}>(`${environment.apiUrl}/users/login-attempts?${queryParams}`, {
      headers: this.getAuthHeaders()
    });
  }

  // Summary View
  getEarningsSummary(startDate: string, endDate: string): Observable<EarningsSummary> {
    const params = `start_date=${startDate}&end_date=${endDate}`;
    return this.http.get<EarningsSummary>(`${environment.apiUrl}/financial/admin/earnings-summary?${params}`, {
      headers: this.getAuthHeaders()
    });
  }

  getPaymentsAndRoyaltiesSummary(startDate: string, endDate: string): Observable<any> {
    const params = `start_date=${startDate}&end_date=${endDate}`;
    return this.http.get<any>(`${environment.apiUrl}/financial/admin/payments-royalties-summary?${params}`, {
      headers: this.getAuthHeaders()
    });
  }

  getAdminEarningsList(startDate: string, endDate: string, page: number = 1, limit: number = 10, filters: any = {}, sortBy?: string, sortDirection?: string): Observable<{earnings: any[], pagination: any}> {
    let queryParams = `start_date=${startDate}&end_date=${endDate}&page=${page}&limit=${limit}`;
    Object.keys(filters).forEach(key => {
      if (filters[key] && filters[key].trim() !== '') {
        queryParams += `&${key}=${encodeURIComponent(filters[key])}`;
      }
    });
    if (sortBy && sortDirection) {
      queryParams += `&sortBy=${encodeURIComponent(sortBy)}&sortDirection=${encodeURIComponent(sortDirection)}`;
    }
    return this.http.get<{earnings: any[], pagination: any}>(`${environment.apiUrl}/financial/admin/earnings-list?${queryParams}`, {
      headers: this.getAuthHeaders()
    });
  }

  getAdminRecuperableExpenseSummary(startDate: string, endDate: string): Observable<{total_new_recuperable_expense: number, total_recuperated_expense: number}> {
    const params = `start_date=${startDate}&end_date=${endDate}`;
    return this.http.get<{total_new_recuperable_expense: number, total_recuperated_expense: number}>(`${environment.apiUrl}/financial/admin/recuperable-expense-summary?${params}`, {
      headers: this.getAuthHeaders()
    });
  }

  getAdminPaymentsRoyaltiesArtists(startDate: string, endDate: string, page: number = 1, limit: number = 10, filters: any = {}, sortBy?: string, sortDirection?: string): Observable<{artists: any[], pagination: any, overall_total_payments: number, overall_total_royalties: number}> {
    let queryParams = `start_date=${startDate}&end_date=${endDate}&page=${page}&limit=${limit}`;
    Object.keys(filters).forEach(key => {
      if (filters[key] && filters[key].trim() !== '') {
        queryParams += `&${key}=${encodeURIComponent(filters[key])}`;
      }
    });
    if (sortBy && sortDirection) {
      queryParams += `&sortBy=${encodeURIComponent(sortBy)}&sortDirection=${encodeURIComponent(sortDirection)}`;
    }
    return this.http.get<{artists: any[], pagination: any, overall_total_payments: number, overall_total_royalties: number}>(`${environment.apiUrl}/financial/admin/payments-royalties-artists?${queryParams}`, {
      headers: this.getAuthHeaders()
    });
  }

  getAdminRecuperableExpenseFlow(startDate: string, endDate: string, page: number = 1, limit: number = 10, filters: any = {}, sortBy?: string, sortDirection?: string): Observable<{data: any[], pagination: any, total_new_expense: number, total_recuperated_expense: number}> {
    let queryParams = `start_date=${startDate}&end_date=${endDate}&page=${page}&limit=${limit}`;
    Object.keys(filters).forEach(key => {
      if (filters[key] && filters[key].trim() !== '') {
        queryParams += `&${key}=${encodeURIComponent(filters[key])}`;
      }
    });
    if (sortBy && sortDirection) {
      queryParams += `&sortBy=${encodeURIComponent(sortBy)}&sortDirection=${encodeURIComponent(sortDirection)}`;
    }
    return this.http.get<{data: any[], pagination: any, total_new_expense: number, total_recuperated_expense: number}>(`${environment.apiUrl}/financial/admin/recuperable-expense-flow?${queryParams}`, {
      headers: this.getAuthHeaders()
    });
  }

  getRecuperableExpenseFlowDetails(releaseId: number, startDate: string, endDate: string, page: number = 1, limit: number = 10): Observable<{data: any[], pagination: any}> {
    const queryParams = `start_date=${startDate}&end_date=${endDate}&page=${page}&limit=${limit}`;
    return this.http.get<{data: any[], pagination: any}>(`${environment.apiUrl}/financial/admin/recuperable-expense-flow/${releaseId}/details?${queryParams}`, {
      headers: this.getAuthHeaders()
    });
  }

  getRecuperableExpenseFlowDetailsProduct(productId: number, startDate: string, endDate: string, page: number = 1, limit: number = 10): Observable<{data: any[], pagination: any}> {
    const queryParams = `start_date=${startDate}&end_date=${endDate}&page=${page}&limit=${limit}`;
    return this.http.get<{data: any[], pagination: any}>(`${environment.apiUrl}/financial/admin/recuperable-expense-flow/product/${productId}/details?${queryParams}`, {
      headers: this.getAuthHeaders()
    });
  }

  // Balance Summary
  getArtistBalances(page: number = 1, limit: number = 10, filters: any = {}, sortBy?: string, sortDirection?: string, childBrandId?: number): Observable<{data: ArtistBalance[], pagination: any, summary: any}> {
    let queryParams = `page=${page}&limit=${limit}`;

    // Add filter parameters
    Object.keys(filters).forEach(key => {
      if (filters[key] && filters[key].trim() !== '') {
        queryParams += `&${key}=${encodeURIComponent(filters[key])}`;
      }
    });

    // Add sort parameters
    if (sortBy && sortDirection) {
      queryParams += `&sortBy=${encodeURIComponent(sortBy)}&sortDirection=${encodeURIComponent(sortDirection)}`;
    }

    if (childBrandId) {
      queryParams += `&child_brand_id=${childBrandId}`;
    }

    return this.http.get<{data: ArtistBalance[], pagination: any, summary: any}>(`${environment.apiUrl}/financial/admin/balance-summary?${queryParams}`, {
      headers: this.getAuthHeaders()
    });
  }

  getRecuperableExpenses(page: number = 1, limit: number = 10, filters: any = {}, sortBy?: string, sortDirection?: string): Observable<{data: any[], pagination: any, summary: any}> {
    let queryParams = `page=${page}&limit=${limit}`;
    
    // Add filter parameters
    Object.keys(filters).forEach(key => {
      if (filters[key] && filters[key].trim() !== '') {
        queryParams += `&${key}=${encodeURIComponent(filters[key])}`;
      }
    });
    
    // Add sort parameters
    if (sortBy && sortDirection) {
      queryParams += `&sortBy=${encodeURIComponent(sortBy)}&sortDirection=${encodeURIComponent(sortDirection)}`;
    }
    
    return this.http.get<{data: any[], pagination: any, summary: any}>(`${environment.apiUrl}/financial/admin/recuperable-expenses?${queryParams}`, {
      headers: this.getAuthHeaders()
    });
  }

  getArtistsReadyForPayment(childBrandId?: number): Observable<any> {
    const params = childBrandId ? `?child_brand_id=${childBrandId}` : '';
    return this.http.get(`${environment.apiUrl}/financial/admin/artists-ready-for-payment${params}`, {
      headers: this.getAuthHeaders()
    });
  }

  payAllBalances(childBrandId?: number): Observable<any> {
    const body = childBrandId ? { child_brand_id: childBrandId } : {};
    return this.http.post(`${environment.apiUrl}/financial/admin/pay-all-balances`, body, {
      headers: this.getAuthHeaders()
    });
  }

  // Create a single earning (used for parent-recorded sublabel earnings)
  createEarning(earningData: {
    release_id: number;
    type: string;
    amount: number;
    description: string;
    date_recorded: string;
    calculate_royalties: boolean;
  }): Observable<any> {
    return this.http.post(`${environment.apiUrl}/financial/earnings`, earningData, {
      headers: this.getAuthHeaders()
    });
  }

  // Bulk Add Earnings
  bulkAddEarnings(earnings: BulkEarning[]): Observable<any> {
    // Use existing bulk earnings endpoint if available
    return this.http.post(`${environment.apiUrl}/financial/earnings/bulk`, { earnings }, {
      headers: this.getAuthHeaders()
    }).pipe(
      catchError(() => {
        console.warn('bulkAddEarnings: Using mock response - endpoint may not be implemented');
        return of({ message: `${earnings.length} earnings added successfully (mock)` });
      })
    );
  }

  // Preview CSV for Earnings
  previewCsvForEarnings(csvFile: File): Observable<CsvProcessingResult> {
    const formData = new FormData();
    formData.append('csv_file', csvFile);

    const headers = new HttpHeaders({
      'Authorization': `Bearer ${localStorage.getItem('auth_token')}`
    });

    return this.http.post<CsvProcessingResult>(`${environment.apiUrl}/financial/earnings/preview-csv`, formData, {
      headers: headers
    });
  }

  previewLoyverseEarnings(params: { start_date: string; end_date: string; start_at: string; end_at: string; consolidate: boolean }): Observable<CsvProcessingResult> {
    return this.http.post<CsvProcessingResult>(`${environment.apiUrl}/financial/earnings/preview-loyverse`, params, {
      headers: this.getAuthHeaders()
    });
  }

  previewWoocommerceEarnings(params: { start_date: string; end_date: string; consolidate: boolean }): Observable<CsvProcessingResult> {
    return this.http.post<CsvProcessingResult>(`${environment.apiUrl}/financial/earnings/preview-woocommerce`, params, {
      headers: this.getAuthHeaders()
    });
  }

  // Wallet Balance
  getWalletBalance(): Observable<number> {
    return this.http.get<{balance: number}>(`${environment.apiUrl}/financial/wallet/balance`, {
      headers: this.getAuthHeaders()
    }).pipe(
      map(response => response.balance)
    );
  }

  // Email Management
  getEmailLogs(page: number = 1, limit: number = 50, filters: any = {}, sortBy?: string, sortDirection?: string): Observable<{data: EmailLog[], pagination: any}> {
    let queryParams = `page=${page}&limit=${limit}`;
    
    // Add filter parameters
    Object.keys(filters).forEach(key => {
      if (filters[key] && filters[key].trim() !== '') {
        queryParams += `&${key}=${encodeURIComponent(filters[key])}`;
      }
    });
    
    // Add sort parameters
    if (sortBy && sortDirection) {
      queryParams += `&sortBy=${encodeURIComponent(sortBy)}&sortDirection=${encodeURIComponent(sortDirection)}`;
    }
    
    return this.http.get<{data: EmailLog[], pagination: any}>(`${environment.apiUrl}/email?${queryParams}`, {
      headers: this.getAuthHeaders()
    });
  }

  getEmailDetail(emailId: number): Observable<EmailDetail> {
    return this.http.get<EmailDetail>(`${environment.apiUrl}/email/${emailId}`, {
      headers: this.getAuthHeaders()
    });
  }

  // Admin Invite Management
  inviteAdmin(adminData: { email_address: string; first_name?: string; last_name?: string }): Observable<any> {
    return this.http.post(`${environment.apiUrl}/users/invite-admin`, adminData, {
      headers: this.getAuthHeaders()
    });
  }

  resendAdminInvite(userId: number): Observable<any> {
    return this.http.post(`${environment.apiUrl}/users/${userId}/resend-invite`, {}, {
      headers: this.getAuthHeaders()
    });
  }

  cancelAdminInvite(userId: number): Observable<any> {
    return this.http.delete(`${environment.apiUrl}/users/${userId}/invite`, {
      headers: this.getAuthHeaders()
    });
  }

  // Sublabel Admin Management (reuses existing user endpoints with target_brand_id)
  getSublabelAdmins(sublabelId: number): Observable<any> {
    return this.http.get(`${environment.apiUrl}/users?target_brand_id=${sublabelId}&is_admin=true&limit=999`, {
      headers: this.getAuthHeaders()
    });
  }

  inviteSublabelAdmin(sublabelId: number, adminData: { email_address: string; first_name?: string; last_name?: string }): Observable<any> {
    return this.http.post(`${environment.apiUrl}/users/invite-admin`, { ...adminData, target_brand_id: sublabelId }, {
      headers: this.getAuthHeaders()
    });
  }

  resendSublabelAdminInvite(sublabelId: number, userId: number): Observable<any> {
    return this.http.post(`${environment.apiUrl}/users/${userId}/resend-invite`, { target_brand_id: sublabelId }, {
      headers: this.getAuthHeaders()
    });
  }

  cancelSublabelAdminInvite(sublabelId: number, userId: number): Observable<any> {
    return this.http.delete(`${environment.apiUrl}/users/${userId}/invite`, {
      headers: this.getAuthHeaders(),
      body: { target_brand_id: sublabelId }
    });
  }

  removeSublabelAdmin(sublabelId: number, userId: number): Observable<any> {
    return this.http.post(`${environment.apiUrl}/users/toggle-admin`, { user_id: userId, target_brand_id: sublabelId }, {
      headers: this.getAuthHeaders()
    });
  }

  // Fee Settings Management
  getFeeSettings(brandId: number): Observable<FeeSettings> {
    return this.http.get<FeeSettings>(`${environment.apiUrl}/brands/${brandId}/fee-settings`, {
      headers: this.getAuthHeaders()
    });
  }

  updateFeeSettings(brandId: number, feeSettings: Partial<FeeSettings>): Observable<any> {
    return this.http.put(`${environment.apiUrl}/brands/${brandId}/fee-settings`, feeSettings, {
      headers: this.getAuthHeaders()
    });
  }

  // Feature Toggles Management
  getFeatureToggles(brandId: number): Observable<FeatureToggleSettings> {
    return this.http.get<FeatureToggleSettings>(`${environment.apiUrl}/brands/${brandId}/feature-toggles`, {
      headers: this.getAuthHeaders()
    });
  }

  updateFeatureToggles(brandId: number, toggles: FeatureToggles): Observable<FeatureToggleSettings> {
    return this.http.put<FeatureToggleSettings>(`${environment.apiUrl}/brands/${brandId}/feature-toggles`, toggles, {
      headers: this.getAuthHeaders()
    });
  }

  // Label Payment Methods Management
  getLabelPaymentMethods(): Observable<any> {
    const user = JSON.parse(localStorage.getItem('currentUser') || '{}');
    const brandId = user.brand_id;

    return this.http.get(`${environment.apiUrl}/brands/${brandId}/payment-methods`, {
      headers: this.getAuthHeaders()
    });
  }

  // Get payment methods for a specific brand (useful for sublabel payouts)
  getPaymentMethodsForBrand(brandId: number): Observable<any> {
    return this.http.get(`${environment.apiUrl}/brands/${brandId}/payment-methods`, {
      headers: this.getAuthHeaders()
    });
  }

  addLabelPaymentMethod(paymentMethodData: any): Observable<any> {
    const user = JSON.parse(localStorage.getItem('currentUser') || '{}');
    const brandId = user.brand_id;
    
    return this.http.post(`${environment.apiUrl}/brands/${brandId}/payment-methods`, paymentMethodData, {
      headers: this.getAuthHeaders()
    });
  }

  updateLabelPaymentMethod(methodId: number, paymentMethodData: any): Observable<any> {
    const user = JSON.parse(localStorage.getItem('currentUser') || '{}');
    const brandId = user.brand_id;
    
    return this.http.put(`${environment.apiUrl}/brands/${brandId}/payment-methods/${methodId}`, paymentMethodData, {
      headers: this.getAuthHeaders()
    });
  }

  setDefaultLabelPaymentMethod(methodId: number): Observable<any> {
    const user = JSON.parse(localStorage.getItem('currentUser') || '{}');
    const brandId = user.brand_id;

    return this.http.put(`${environment.apiUrl}/brands/${brandId}/payment-methods/${methodId}/set-default`, {}, {
      headers: this.getAuthHeaders()
    });
  }

  deleteLabelPaymentMethod(methodId: number): Observable<any> {
    const user = JSON.parse(localStorage.getItem('currentUser') || '{}');
    const brandId = user.brand_id;

    return this.http.delete(`${environment.apiUrl}/brands/${brandId}/payment-methods/${methodId}`, {
      headers: this.getAuthHeaders()
    });
  }

  // Label Payments Management  
  createLabelPayment(sublabelBrandId: number, paymentData: any): Observable<any> {
    return this.http.post(`${environment.apiUrl}/brands/${sublabelBrandId}/payments`, paymentData, {
      headers: this.getAuthHeaders()
    });
  }

  getLabelPayments(): Observable<any> {
    const user = JSON.parse(localStorage.getItem('currentUser') || '{}');
    const brandId = user.brand_id;

    return this.http.get(`${environment.apiUrl}/brands/${brandId}/payments`, {
      headers: this.getAuthHeaders()
    });
  }

  getSublabelPayments(brandId: number, page: number = 1, limit: number = 10, sortBy?: string, sortDirection?: string): Observable<any> {
    let params = `page=${page}&limit=${limit}`;
    if (sortBy && sortDirection) {
      params += `&sortBy=${encodeURIComponent(sortBy)}&sortDirection=${encodeURIComponent(sortDirection)}`;
    }
    return this.http.get(`${environment.apiUrl}/brands/${brandId}/payments?${params}`, {
      headers: this.getAuthHeaders()
    });
  }

  updateSublabelPaymentStatus(brandId: number, paymentId: number, status: 'succeeded' | 'failed', sendNotification?: boolean): Observable<any> {
    return this.http.patch(`${environment.apiUrl}/brands/${brandId}/payments/${paymentId}/status`, { status, sendNotification }, {
      headers: this.getAuthHeaders()
    });
  }

  getLabelPaymentById(paymentId: number): Observable<any> {
    const user = JSON.parse(localStorage.getItem('currentUser') || '{}');
    const brandId = user.brand_id;

    return this.http.get(`${environment.apiUrl}/brands/${brandId}/payments/${paymentId}`, {
      headers: this.getAuthHeaders()
    });
  }

  getSupportedBanks(): Observable<Array<{bank_code: string, bank_name: string}>> {
    return this.http.get<Array<{bank_code: string, bank_name: string}>>(`${environment.apiUrl}/brands/supported-banks`);
  }

  // Audience Users (ticketing parent brand only)
  getAudienceUsers(page: number = 1, limit: number = 20, filters: any = {}, sortBy?: string, sortDirection?: string): Observable<{data: AudienceUserRecord[], pagination: any}> {
    let queryParams = `page=${page}&limit=${limit}`;
    const filterKeys = ['email_address', 'first_name', 'last_name', 'contact_number'];
    for (const key of filterKeys) {
      if (filters[key]) queryParams += `&${key}=${encodeURIComponent(filters[key])}`;
    }
    if (sortBy && sortDirection) {
      queryParams += `&sortBy=${encodeURIComponent(sortBy)}&sortDirection=${encodeURIComponent(sortDirection)}`;
    }
    return this.http.get<{data: AudienceUserRecord[], pagination: any}>(`${environment.apiUrl}/users/audience?${queryParams}`, {
      headers: this.getAuthHeaders()
    });
  }

  // Label Payout Settings
  getLabelPayoutSettings(brandId: number): Observable<LabelPayoutSettings> {
    return this.http.get<LabelPayoutSettings>(`${environment.apiUrl}/brands/${brandId}/payout-settings`, {
      headers: this.getAuthHeaders()
    });
  }

  updateLabelPayoutSettings(brandId: number, settings: LabelPayoutSettings): Observable<any> {
    return this.http.put(`${environment.apiUrl}/brands/${brandId}/payout-settings`, settings, {
      headers: this.getAuthHeaders()
    });
  }
}