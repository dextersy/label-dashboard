import { Component, OnInit, OnDestroy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subscription } from 'rxjs';
import { AdminService, BrandSettings, Domain, DomainVerificationState, DomainVerificationEvent, SublabelCreationState, ArtistCustomField } from '../../../services/admin.service';
import { HasUnsavedChanges } from '../../../guards/unsaved-changes.guard';
import { NotificationService } from '../../../services/notification.service';
import { BrandService } from '../../../services/brand.service';
import { ConfirmationService } from '../../../services/confirmation.service';
import { InPageNavComponent, InPageNavTab } from '../../../components/shared/in-page-nav/in-page-nav.component';
import { FloatingActionBarComponent } from '../../../components/shared/floating-action-bar/floating-action-bar.component';
import { BreadcrumbComponent } from '../../../shared/breadcrumb/breadcrumb.component';
import { FeatureTogglesModalComponent } from '../../admin/components/feature-toggles-modal/feature-toggles-modal.component';
import { IconComponent } from '../../../components/shared/icon/icon.component';

@Component({
  selector: 'app-label-setup',
  imports: [
    CommonModule,
    FormsModule,
    InPageNavComponent,
    FloatingActionBarComponent,
    BreadcrumbComponent,
    FeatureTogglesModalComponent,
    IconComponent
  ],
  templateUrl: './label-setup.component.html',
  styleUrls: []
})
export class LabelSetupComponent implements OnInit, OnDestroy, HasUnsavedChanges {
  loading: boolean = false;
  saving: boolean = false;
  brandSettings: BrandSettings | null = null;
  editingSettings: any = {};
  private savedSettings: any = null;
  editingFields: Set<string> = new Set();
  dirtyFields: Set<string> = new Set();
  private fieldOriginals: Map<string, any> = new Map();
  domains: Domain[] = [];
  newDomainName: string = '';
  showPaymongoWalletId: boolean = false;
  canToggleFeatures = false;
  showFeatureTogglesModal = false;
  domainVerificationState: DomainVerificationState = { inProgress: false, pendingDomain: '', pollCount: 0, maxPollCount: 60 };
  sublabelCreationState: SublabelCreationState = { inProgress: false, pendingName: '', pollCount: 0, maxPollCount: 60 };
  activeSection: 'brand-settings' | 'domains' = 'brand-settings';
  serverIp: string | null = null;
  customFields: ArtistCustomField[] = [];
  customFieldsDirty = false;
  private subscriptions: Subscription[] = [];

  get navTabs(): InPageNavTab[] {
    return [
      { id: 'brand-settings', label: 'Brand Settings', icon: 'palette' },
      { id: 'domains', label: 'Domains', icon: 'globe' }
    ];
  }

  onTabChange(id: string): void {
    this.activeSection = id as 'brand-settings' | 'domains';
  }

  constructor(
    private adminService: AdminService,
    private notificationService: NotificationService,
    private brandService: BrandService,
    private confirmationService: ConfirmationService
  ) {}

  ngOnInit(): void {
    this.loadBrandSettings();

    const verificationStateSubscription = this.adminService.domainVerificationState$.subscribe(
      (state) => {
        this.domainVerificationState = state;
      }
    );
    this.subscriptions.push(verificationStateSubscription);

    const sublabelStateSubscription = this.adminService.sublabelCreationState$.subscribe(
      (state) => {
        this.sublabelCreationState = state;
      }
    );
    this.subscriptions.push(sublabelStateSubscription);

    const verificationCompletionSubscription = this.adminService.domainVerificationCompletion$.subscribe(
      (event: DomainVerificationEvent | null) => {
        if (event) {
          this.loadDomains();
          switch (event.status) {
            case 'Connected':
              this.notificationService.showSuccess(event.message);
              break;
            case 'No SSL':
              this.notificationService.showWarning(event.message);
              break;
            case 'Unverified':
              this.notificationService.showError(event.message);
              break;
            default:
              this.notificationService.showInfo(event.message);
          }
        }
      }
    );
    this.subscriptions.push(verificationCompletionSubscription);
  }

  ngOnDestroy(): void {
    this.subscriptions.forEach(sub => sub.unsubscribe());
  }

  onFeatureTogglesSaved(): void {
    this.showFeatureTogglesModal = false;
    // Updates the menus
    this.brandService.refreshBrandSettings().subscribe({ error: () => {} });
  }

  private loadBrandSettings(): void {
    this.loading = true;
    this.adminService.getBrandSettings().subscribe({
      next: (settings) => {
        this.brandSettings = settings;
        this.canToggleFeatures = settings.parent_brand === null;
        this.editingSettings = { ...settings };
        this.savedSettings = { ...settings };
        this.customFields = settings.artist_custom_fields ? [...settings.artist_custom_fields] : [];
        this.customFieldsDirty = false;
        this.dirtyFields.clear();
        this.editingFields.clear();
        this.fieldOriginals.clear();
        this.loadDomains();
      },
      error: () => {
        this.notificationService.showError('Error loading brand settings');
        this.loading = false;
      }
    });
  }

  private loadDomains(): void {
    this.adminService.getDomains().subscribe({
      next: (domains) => {
        this.domains = domains;
        this.loading = false;
      },
      error: () => {
        this.notificationService.showError('Error loading domains');
        this.loading = false;
      }
    });
    this.adminService.getServerIp().subscribe({
      next: (result) => { this.serverIp = result.ip; },
      error: () => { this.serverIp = null; }
    });
  }

  startEditing(field: string): void {
    this.fieldOriginals.set(field, this.editingSettings[field]);
    this.editingFields.add(field);
  }

  stopEditing(field: string): void {
    this.fieldOriginals.delete(field);
    this.editingFields.delete(field);
    const savedValue = this.savedSettings ? this.savedSettings[field] : undefined;
    if (this.editingSettings[field] !== savedValue) {
      this.dirtyFields.add(field);
    } else {
      this.dirtyFields.delete(field);
    }
  }

  cancelEditing(field: string): void {
    if (this.fieldOriginals.has(field)) {
      this.editingSettings[field] = this.fieldOriginals.get(field);
      this.fieldOriginals.delete(field);
    }
    this.editingFields.delete(field);
    const savedValue = this.savedSettings ? this.savedSettings[field] : undefined;
    if (this.editingSettings[field] !== savedValue) {
      this.dirtyFields.add(field);
    } else {
      this.dirtyFields.delete(field);
    }
  }

  isEditing(field: string): boolean {
    return this.editingFields.has(field);
  }

  hasDirtyFields(): boolean {
    return this.dirtyFields.size > 0 || this.customFieldsDirty;
  }

  isFormDirty(): boolean {
    return this.hasDirtyFields();
  }

  saveBrandSettings(): void {
    if (!this.editingSettings.name?.trim()) {
      this.notificationService.showError('Brand name is required');
      return;
    }
    if ((this.editingSettings.about_us || '').length > 5000) {
      this.notificationService.showError('About Us must be 5,000 characters or fewer');
      return;
    }
    if (this.brandSettings) {
      this.saving = true;
      const formData = { ...this.brandSettings, ...this.editingSettings, artist_custom_fields: this.customFields };

      this.adminService.updateBrandSettings(formData).subscribe({
        next: (response) => {
          if (response.brand) {
            this.brandSettings = response.brand;
            this.editingSettings = { ...response.brand };
            this.savedSettings = { ...response.brand };
            const brandServiceSettings = {
              id: response.brand.id,
              name: response.brand.name,
              logo_url: response.brand.logo_url,
              brand_color: response.brand.brand_color,
              brand_website: response.brand.brand_website,
              favicon_url: response.brand.favicon_url,
              domain: this.brandService.getCurrentBrandSettings()?.domain,
              release_submission_url: response.brand.release_submission_url,
              catalog_prefix: response.brand.catalog_prefix
            };
            this.brandService.updateBrandSettings(brandServiceSettings);
          }
          if (response.brand?.artist_custom_fields !== undefined) {
            this.customFields = response.brand.artist_custom_fields || [];
          }
          this.dirtyFields.clear();
          this.editingFields.clear();
          this.fieldOriginals.clear();
          this.customFieldsDirty = false;
          this.notificationService.showSuccess('Brand settings saved successfully');
          this.saving = false;
        },
        error: (err) => {
          const message = err?.error?.error || 'Error saving brand settings';
          this.notificationService.showError(message);
          this.saving = false;
        }
      });
    }
  }

  onLogoFileSelected(event: any): void {
    const file = event.target.files[0];
    if (file) {
      if (!['image/jpeg', 'image/png'].includes(file.type)) {
        this.notificationService.showError('Only JPG and PNG files are allowed for logo.');
        event.target.value = '';
        return;
      }
      this.loading = true;
      this.adminService.uploadBrandLogo(file).subscribe({
        next: (response) => {
          if (this.brandSettings) {
            this.brandSettings.logo_url = response.logo_url;
            this.editingSettings.logo_url = response.logo_url;
            if (this.savedSettings) this.savedSettings.logo_url = response.logo_url;
            const brandServiceSettings = {
              id: this.brandSettings.id,
              name: this.brandSettings.name,
              logo_url: response.logo_url,
              brand_color: this.brandSettings.brand_color,
              brand_website: this.brandSettings.brand_website,
              favicon_url: this.brandSettings.favicon_url,
              domain: this.brandService.getCurrentBrandSettings()?.domain,
              release_submission_url: this.brandSettings.release_submission_url,
              catalog_prefix: this.brandSettings.catalog_prefix
            };
            this.brandService.updateBrandSettings(brandServiceSettings);
          }
          this.notificationService.showSuccess('Logo uploaded successfully');
          this.loading = false;
        },
        error: () => {
          this.notificationService.showError('Error uploading logo');
          this.loading = false;
        }
      });
    }
  }

  onFaviconFileSelected(event: any): void {
    const file = event.target.files[0];
    if (file) {
      if (file.type !== 'image/png') {
        this.notificationService.showError('Only PNG files are allowed for favicon.');
        event.target.value = '';
        return;
      }
      this.loading = true;
      this.adminService.uploadFavicon(file).subscribe({
        next: (response) => {
          if (this.brandSettings) {
            this.brandSettings.favicon_url = response.favicon_url;
            this.editingSettings.favicon_url = response.favicon_url;
            if (this.savedSettings) this.savedSettings.favicon_url = response.favicon_url;
            const brandServiceSettings = {
              id: this.brandSettings.id,
              name: this.brandSettings.name,
              logo_url: this.brandSettings.logo_url,
              brand_color: this.brandSettings.brand_color,
              brand_website: this.brandSettings.brand_website,
              favicon_url: response.favicon_url,
              domain: this.brandService.getCurrentBrandSettings()?.domain,
              release_submission_url: this.brandSettings.release_submission_url,
              catalog_prefix: this.brandSettings.catalog_prefix
            };
            this.brandService.updateBrandSettings(brandServiceSettings);
          }
          this.notificationService.showSuccess('Favicon uploaded successfully');
          this.loading = false;
        },
        error: () => {
          this.notificationService.showError('Error uploading favicon');
          this.loading = false;
        }
      });
    }
  }

  onHexColorChange(event: any): void {
    const hexValue = event.target.value;
    const hexPattern = /^#[0-9A-Fa-f]{6}$/;
    if (hexPattern.test(hexValue)) {
      this.editingSettings.brand_color = hexValue.toLowerCase();
    }
  }

  togglePaymongoWalletIdVisibility(): void {
    this.showPaymongoWalletId = !this.showPaymongoWalletId;
  }

  addDomain(): void {
    if (this.newDomainName.trim()) {
      this.loading = true;
      this.adminService.addDomain(this.newDomainName.trim()).subscribe({
        next: () => {
          this.newDomainName = '';
          this.loadDomains();
          this.notificationService.showSuccess('Domain added successfully');
        },
        error: () => {
          this.notificationService.showError('Error adding domain');
          this.loading = false;
        }
      });
    }
  }

  async deleteDomain(domainName: string): Promise<void> {
    const confirmed = await this.confirmationService.confirm({
      title: 'Delete Domain',
      message: `Are you sure you want to delete domain "${domainName}"?`,
      confirmText: 'Delete',
      cancelText: 'Cancel',
      type: 'danger'
    });

    if (!confirmed) return;

    this.loading = true;
    this.adminService.deleteDomain(domainName).subscribe({
      next: () => {
        this.loadDomains();
        this.notificationService.showSuccess('Domain deleted successfully');
      },
      error: () => {
        this.notificationService.showError('Error deleting domain');
        this.loading = false;
      }
    });
  }

  setPrimaryDomain(domainName: string): void {
    this.adminService.setPrimaryDomain(domainName).subscribe({
      next: () => {
        this.domains.forEach(d => d.is_primary = d.domain_name === domainName);
        this.notificationService.showSuccess(`"${domainName}" set as primary domain`);
      },
      error: () => {
        this.notificationService.showError('Error setting primary domain');
      }
    });
  }

  verifyDomain(domainName: string): void {
    if (this.domainVerificationState.inProgress && this.domainVerificationState.pendingDomain === domainName) {
      return;
    }

    const domainIndex = this.domains.findIndex(d => d.domain_name === domainName);
    if (domainIndex !== -1) {
      this.domains[domainIndex].status = 'Pending';
    }

    this.adminService.verifyDomain(domainName).subscribe({
      next: (response) => {
        if (response.status === 'processing') {
          this.adminService.startDomainVerificationTracking(domainName);
          this.notificationService.showInfo(
            `Domain verification started! This may take a few minutes. We'll notify you when it's complete.`
          );
          return;
        }

        const idx = this.domains.findIndex(d => d.domain_name === domainName);
        if (idx !== -1) {
          this.domains[idx].status = response.status;
        }
        switch (response.status) {
          case 'Connected':
            this.notificationService.showSuccess('Domain verified and connected successfully!');
            break;
          case 'No SSL':
            this.notificationService.showWarning('Domain DNS is correct but SSL certificate is pending.');
            break;
          default:
            this.notificationService.showInfo(response.message || 'Domain verification complete.');
        }
      },
      error: (error) => {
        const idx = this.domains.findIndex(d => d.domain_name === domainName);
        if (idx !== -1) {
          this.domains[idx].status = error.error?.status || 'Unverified';
        }

        const errorMessage = error.error?.error || 'Domain verification failed';
        this.notificationService.showError(errorMessage);
      }
    });
  }

  getStatusIcon(status: string): string {
    switch (status) {
      case 'Connected': return 'check-circle';
      case 'No SSL': return 'warning';
      case 'Pending': return 'clock';
      case 'Unverified':
      default: return 'x-circle';
    }
  }

  get dnsRecordName(): string {
    const domain = (this.newDomainName || '').trim().toLowerCase().replace(/^https?:\/\//, '');
    const parts = domain.split('.').filter(p => p.length > 0);
    return parts.length > 2 ? parts.slice(0, parts.length - 2).join('.') : '@';
  }

  getStatusTooltip(status: string): string {
    switch (status) {
      case 'Connected': return 'Domain is fully connected - DNS points to our server and SSL certificate is configured';
      case 'No SSL': return 'Domain DNS is correct but SSL certificate needs to be updated';
      case 'Pending': return 'Domain is being configured - DNS records or SSL certificate are being processed';
      case 'Unverified':
      default: return 'Domain not verified - Click to verify DNS configuration';
    }
  }

  shouldShowVerifyButton(status: string): boolean {
    return status !== 'Pending';
  }

  isDomainVerificationInProgress(domainName: string): boolean {
    return this.domainVerificationState.inProgress && this.domainVerificationState.pendingDomain === domainName;
  }

  isAnyPollingInProgress(): boolean {
    return this.domainVerificationState.inProgress || this.sublabelCreationState.inProgress;
  }

  isVerifyButtonDisabled(domainName: string, status: string): boolean {
    return status === 'Pending' || this.isAnyPollingInProgress();
  }

  getVerifyButtonTooltip(domainName: string, status: string): string {
    if (status === 'Pending') return 'Domain verification in progress...';
    if (this.domainVerificationState.inProgress) {
      return `Please wait - domain verification in progress for "${this.domainVerificationState.pendingDomain}"`;
    }
    if (this.sublabelCreationState.inProgress) {
      return `Please wait - sublabel creation in progress for "${this.sublabelCreationState.pendingName}"`;
    }
    switch (status) {
      case 'Connected': return 'Recheck domain configuration';
      case 'No SSL': return 'Retry SSL certificate configuration';
      case 'Unverified':
      default: return 'Verify domain configuration';
    }
  }

  getVerifyButtonText(status: string): string {
    switch (status) {
      case 'Connected': return 'Recheck';
      case 'No SSL': return 'Retry SSL';
      case 'Unverified':
      default: return 'Verify';
    }
  }

  addCustomField(): void {
    this.customFields = [...this.customFields, { key: '', label: '', type: 'text', required: false }];
    this.customFieldsDirty = true;
  }

  removeCustomField(index: number): void {
    this.customFields = this.customFields.filter((_, i) => i !== index);
    this.customFieldsDirty = true;
  }

  onCustomFieldsChanged(): void {
    this.customFieldsDirty = true;
  }

  onSelectOptionsChanged(index: number, value: string): void {
    this.customFields[index].options = value.split(',').map(s => s.trim()).filter(s => s.length > 0);
    this.customFieldsDirty = true;
  }
}
