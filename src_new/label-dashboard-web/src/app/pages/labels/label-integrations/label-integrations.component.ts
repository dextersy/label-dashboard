import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { AdminService, BrandSettings } from '../../../services/admin.service';
import { HasUnsavedChanges } from '../../../guards/unsaved-changes.guard';
import { NotificationService } from '../../../services/notification.service';
import { BreadcrumbComponent } from '../../../shared/breadcrumb/breadcrumb.component';
import { FloatingActionBarComponent } from '../../../components/shared/floating-action-bar/floating-action-bar.component';
import { IconComponent } from '../../../components/shared/icon/icon.component';
import { VinylSpinnerComponent } from '../../../components/shared/vinyl-spinner/vinyl-spinner.component';
import { WoocommerceSyncService } from '../../../services/woocommerce-sync.service';
import { LoyverseSyncService } from '../../../services/loyverse-sync.service';
import { ConfirmationService } from '../../../services/confirmation.service';
import { LazadaSyncService, LazadaWebhookStatus } from '../../../services/lazada-sync.service';

@Component({
  selector: 'app-label-integrations',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    BreadcrumbComponent,
    FloatingActionBarComponent,
    IconComponent,
    VinylSpinnerComponent
  ],
  templateUrl: './label-integrations.component.html',
  styleUrls: []
})
export class LabelIntegrationsComponent implements OnInit, HasUnsavedChanges {
  loading = false;
  saving = false;
  brandSettings: BrandSettings | null = null;
  editingSettings: any = {};
  private savedSettings: any = null;
  editingFields: Set<string> = new Set();
  dirtyFields: Set<string> = new Set();
  private fieldOriginals: Map<string, any> = new Map();

  showPaymongoWalletId = false;
  showLoyverseApiKey = false;
  showWoocommerceConsumerKey = false;
  showWoocommerceConsumerSecret = false;
  showWordpressAppPassword = false;

  testingIntegration: 'loyverse' | 'woocommerce' | null = null;
  testResults: Record<string, { success: boolean; message: string; store_id?: string | null; webhook_status?: 'active' | 'reregistered' | 'failed' | 'not_configured' } | null> = {
    loyverse: null,
    woocommerce: null,
  };

  webhookStatus: { registered: boolean; webhook_id: number | null } | null = null;
  webhookRegistering = false;

  loyverseWebhookStatus: { registered: boolean; webhook_id: string | null } | null = null;
  loyverseWebhookRegistering = false;

  showLazadaAppSecret = false;
  lazadaWebhookStatus: LazadaWebhookStatus | null = null;
  lazadaAuthenticating = false;

  constructor(
    private adminService: AdminService,
    private notificationService: NotificationService,
    private woocommerceSyncService: WoocommerceSyncService,
    private loyverseSyncService: LoyverseSyncService,
    private lazadaSyncService: LazadaSyncService,
    private confirmationService: ConfirmationService,
    private route: ActivatedRoute,
    private router: Router,
  ) {}

  ngOnInit(): void {
    this.showLazadaAuthResult();
    this.loadSettings();
  }

  private loadSettings(): void {
    this.loading = true;
    this.adminService.getBrandSettings().subscribe({
      next: (settings) => {
        this.brandSettings = settings;
        this.editingSettings = { ...settings };
        this.savedSettings = { ...settings };
        this.dirtyFields.clear();
        this.editingFields.clear();
        this.fieldOriginals.clear();
        this.loading = false;
        if (settings.woocommerce_enabled) {
          this.loadWebhookStatus();
        }
        if ((settings as any).loyverse_enabled) {
          this.loadLoyverseWebhookStatus();
        }
        if (settings.lazada_connected) {
          this.loadLazadaWebhookStatus();
        }
      },
      error: () => {
        this.notificationService.showError('Error loading settings');
        this.loading = false;
      }
    });
  }

  private loadWebhookStatus(): void {
    this.woocommerceSyncService.getWebhookStatus().subscribe({
      next: (status) => { this.webhookStatus = status; },
      error: () => { this.webhookStatus = null; },
    });
  }

  private loadLoyverseWebhookStatus(): void {
    this.loyverseSyncService.getWebhookStatus().subscribe({
      next: (status) => { this.loyverseWebhookStatus = status; },
      error: () => { this.loyverseWebhookStatus = null; },
    });
  }

  private loadLazadaWebhookStatus(): void {
    this.lazadaSyncService.getWebhookStatus().subscribe({
      next: (status) => { this.lazadaWebhookStatus = status; },
      error: () => { this.lazadaWebhookStatus = null; },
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
    return this.dirtyFields.size > 0;
  }

  isFormDirty(): boolean {
    return this.hasDirtyFields();
  }

  save(): void {
    if (!this.brandSettings) return;
    this.saving = true;

    const wcFieldsDirty = ['woocommerce_enabled', 'woocommerce_url', 'woocommerce_consumer_key', 'woocommerce_consumer_secret']
      .some(f => this.dirtyFields.has(f));
    const loyverseFieldsDirty = ['loyverse_enabled', 'loyverse_api_key']
      .some(f => this.dirtyFields.has(f));

    const formData = { ...this.brandSettings, ...this.editingSettings };
    this.adminService.updateBrandSettings(formData).subscribe({
      next: (response) => {
        if (response.brand) {
          this.brandSettings = response.brand;
          this.editingSettings = { ...response.brand };
          this.savedSettings = { ...response.brand };
        }
        this.dirtyFields.clear();
        this.editingFields.clear();
        this.fieldOriginals.clear();
        this.notificationService.showSuccess('Integrations saved successfully');
        this.saving = false;

        if (wcFieldsDirty) {
          this.syncWebhookAfterSave();
        }
        if (loyverseFieldsDirty) {
          this.syncLoyverseWebhookAfterSave();
        }
      },
      error: (err) => {
        const message = err?.error?.error || 'Error saving integrations';
        this.notificationService.showError(message);
        this.saving = false;
      }
    });
  }

  private syncWebhookAfterSave(): void {
    const wcEnabled = this.editingSettings.woocommerce_enabled;
    if (wcEnabled) {
      // Register (or re-register if credentials changed)
      this.webhookRegistering = true;
      this.woocommerceSyncService.registerWebhook().subscribe({
        next: (result) => {
          this.webhookStatus = { registered: true, webhook_id: result.webhook_id };
          this.webhookRegistering = false;
        },
        error: () => {
          this.webhookStatus = { registered: false, webhook_id: null };
          this.webhookRegistering = false;
          this.notificationService.showError('WooCommerce settings saved, but webhook registration failed. Try re-saving.');
        },
      });
    } else {
      // Unregister
      this.webhookStatus = null;
      this.woocommerceSyncService.unregisterWebhook().subscribe({ error: () => {} });
    }
  }

  private syncLoyverseWebhookAfterSave(): void {
    const loyverseEnabled = this.editingSettings.loyverse_enabled;
    if (loyverseEnabled) {
      this.loyverseWebhookRegistering = true;
      this.loyverseSyncService.registerWebhook().subscribe({
        next: (result) => {
          this.loyverseWebhookStatus = { registered: true, webhook_id: result.webhook_id };
          this.loyverseWebhookRegistering = false;
        },
        error: () => {
          this.loyverseWebhookStatus = { registered: false, webhook_id: null };
          this.loyverseWebhookRegistering = false;
          this.notificationService.showError('Loyverse settings saved, but webhook registration failed. Try re-saving.');
        },
      });
    } else {
      this.loyverseWebhookStatus = null;
      this.loyverseSyncService.unregisterWebhook().subscribe({ error: () => {} });
    }
  }

  /** Connecting uses the saved credentials, so unsaved edits must be saved first. */
  get lazadaHasUnsavedChanges(): boolean {
    return ['lazada_enabled', 'lazada_app_key', 'lazada_app_secret'].some((f) => this.dirtyFields.has(f) || this.editingFields.has(f));
  }

  connectLazada(): void {
    this.lazadaAuthenticating = true;
    this.lazadaSyncService.initiateAuth().subscribe({
      next: (data) => { window.location.href = data.auth_url; },
      error: (err) => {
        this.lazadaAuthenticating = false;
        this.notificationService.showError(err?.error?.error ?? 'Failed to start Lazada authorization.');
      },
    });
  }

  async disconnectLazada(): Promise<void> {
    const confirmed = await this.confirmationService.confirm({
      title: 'Disconnect Lazada',
      message: 'Products and stock will stop syncing with your Lazada shop. Listings stay on Lazada, and reconnecting the same shop restores the links.',
      confirmText: 'Disconnect',
      type: 'warning',
    });
    if (!confirmed) return;

    this.lazadaSyncService.disconnect().subscribe({
      next: () => {
        this.lazadaWebhookStatus = null;
        // Update in place: reloading would discard unsaved edits to other integrations.
        if (this.brandSettings) this.brandSettings.lazada_connected = false;
        this.editingSettings.lazada_connected = false;
        this.notificationService.showSuccess('Lazada disconnected.');
      },
      error: () => { this.notificationService.showError('Failed to disconnect Lazada.'); },
    });
  }

  copyLazadaCallbackUrl(): void {
    const url = this.lazadaWebhookStatus?.callback_url;
    if (!url) return;
    navigator.clipboard.writeText(url).then(
      () => this.notificationService.showSuccess('Callback URL copied.'),
      () => this.notificationService.showError('Could not copy the URL.'),
    );
  }

  /** Lazada sends the user back here with ?lazada=connected|failed after authorizing. */
  private showLazadaAuthResult(): void {
    const result = this.route.snapshot.queryParamMap.get('lazada');
    if (!result) return;
    if (result === 'connected') this.notificationService.showSuccess('Lazada connected.');
    else this.notificationService.showError('Could not connect Lazada. Check your App Key and App Secret, then try again.');
    this.router.navigate([], { relativeTo: this.route, queryParams: { lazada: null }, queryParamsHandling: 'merge', replaceUrl: true });
  }

  testConnection(integration: 'loyverse' | 'woocommerce'): void {
    // Commit any open inline edits so their values are included in the test
    const fieldsPerIntegration: Record<string, string[]> = {
      loyverse: ['loyverse_api_key'],
      woocommerce: ['woocommerce_url', 'woocommerce_consumer_key', 'woocommerce_consumer_secret'],
    };
    for (const field of fieldsPerIntegration[integration]) {
      if (this.isEditing(field)) this.stopEditing(field);
    }

    const valueKeys: Record<string, (keyof typeof this.editingSettings)[]> = {
      loyverse: ['loyverse_api_key'],
      woocommerce: ['woocommerce_url', 'woocommerce_consumer_key', 'woocommerce_consumer_secret'],
    };
    const values: any = {};
    for (const key of valueKeys[integration]) {
      values[key] = this.editingSettings[key];
    }

    this.testingIntegration = integration;
    this.testResults[integration] = null;
    this.adminService.testIntegration(integration, values).subscribe({
      next: (result) => {
        this.testResults[integration] = result;
        this.testingIntegration = null;
        if (integration === 'woocommerce' && result.success && result.webhook_status) {
          if (result.webhook_status === 'active' || result.webhook_status === 'reregistered') {
            this.loadWebhookStatus();
          } else if (result.webhook_status === 'failed') {
            this.webhookStatus = { registered: false, webhook_id: null };
          }
        }
        if (integration === 'loyverse' && result.success && result.webhook_status) {
          if (result.webhook_status === 'active' || result.webhook_status === 'reregistered') {
            this.loadLoyverseWebhookStatus();
          } else if (result.webhook_status === 'failed') {
            this.loyverseWebhookStatus = { registered: false, webhook_id: null };
          }
        }
      },
      error: () => {
        this.testResults[integration] = { success: false, message: 'Unexpected error while testing connection.' };
        this.testingIntegration = null;
      }
    });
  }

  toggleVisibility(field: 'paymongo_wallet_id' | 'loyverse_api_key' | 'woocommerce_consumer_key' | 'woocommerce_consumer_secret' | 'wordpress_app_password' | 'lazada_app_secret'): void {
    switch (field) {
      case 'paymongo_wallet_id': this.showPaymongoWalletId = !this.showPaymongoWalletId; break;
      case 'loyverse_api_key': this.showLoyverseApiKey = !this.showLoyverseApiKey; break;
      case 'woocommerce_consumer_key': this.showWoocommerceConsumerKey = !this.showWoocommerceConsumerKey; break;
      case 'woocommerce_consumer_secret': this.showWoocommerceConsumerSecret = !this.showWoocommerceConsumerSecret; break;
      case 'wordpress_app_password': this.showWordpressAppPassword = !this.showWordpressAppPassword; break;
      case 'lazada_app_secret': this.showLazadaAppSecret = !this.showLazadaAppSecret; break;
    }
  }

  isVisible(field: 'paymongo_wallet_id' | 'loyverse_api_key' | 'woocommerce_consumer_key' | 'woocommerce_consumer_secret' | 'wordpress_app_password' | 'lazada_app_secret'): boolean {
    switch (field) {
      case 'paymongo_wallet_id': return this.showPaymongoWalletId;
      case 'loyverse_api_key': return this.showLoyverseApiKey;
      case 'woocommerce_consumer_key': return this.showWoocommerceConsumerKey;
      case 'woocommerce_consumer_secret': return this.showWoocommerceConsumerSecret;
      case 'wordpress_app_password': return this.showWordpressAppPassword;
      case 'lazada_app_secret': return this.showLazadaAppSecret;
    }
  }
}
