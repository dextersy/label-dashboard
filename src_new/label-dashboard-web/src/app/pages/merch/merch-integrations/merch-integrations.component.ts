import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { AdminService, BrandSettings } from '../../../services/admin.service';
import { WoocommerceSyncService, SyncPreview, SyncMatchedPair, SyncOptions, SyncResults } from '../../../services/woocommerce-sync.service';
import { NotificationService } from '../../../services/notification.service';
import { IconComponent } from '../../../components/shared/icon/icon.component';
import { BreadcrumbComponent } from '../../../shared/breadcrumb/breadcrumb.component';

type SyncStep = 'options' | 'preview' | 'syncing' | 'results';

@Component({
  selector: 'app-merch-integrations',
  standalone: true,
  imports: [CommonModule, FormsModule, IconComponent, BreadcrumbComponent],
  templateUrl: './merch-integrations.component.html',
})
export class MerchIntegrationsComponent implements OnInit {
  loading = true;
  brandSettings: BrandSettings | null = null;

  // Sync modal state
  showSyncModal = false;
  syncStep: SyncStep = 'options';
  syncPull = true;
  syncPush = true;
  loadingPreview = false;
  preview: SyncPreview | null = null;
  syncing = false;
  syncResults: SyncResults | null = null;

  // User selections in preview step
  selectedWcToImport = new Set<number>();       // wc product ids to import into dashboard
  selectedDashboardToPush = new Set<number>();  // dashboard product ids to push to wc
  confirmedMatches: SyncMatchedPair[] = [];     // matched pairs to sync bidirectionally

  constructor(
    private adminService: AdminService,
    private woocommerceSyncService: WoocommerceSyncService,
    private notificationService: NotificationService,
  ) {}

  ngOnInit(): void {
    this.adminService.getBrandSettings().subscribe({
      next: (settings) => {
        this.brandSettings = settings;
        this.loading = false;
      },
      error: () => { this.loading = false; },
    });
  }

  get wcEnabled(): boolean {
    return this.brandSettings?.woocommerce_enabled === true;
  }

  openSyncModal(): void {
    this.syncStep = 'options';
    this.syncPull = true;
    this.syncPush = true;
    this.preview = null;
    this.syncResults = null;
    this.selectedWcToImport.clear();
    this.selectedDashboardToPush.clear();
    this.confirmedMatches = [];
    this.showSyncModal = true;
  }

  closeSyncModal(): void {
    this.showSyncModal = false;
  }

  proceedFromOptions(): void {
    if (!this.syncPull && !this.syncPush) {
      this.notificationService.showError('Select at least one sync direction.');
      return;
    }
    this.loadingPreview = true;
    this.syncStep = 'preview';
    this.woocommerceSyncService.getSyncPreview().subscribe({
      next: (data) => {
        this.preview = data;
        this.loadingPreview = false;

        // Pre-select everything by default
        if (this.syncPull) {
          data.only_on_woocommerce.forEach((p) => this.selectedWcToImport.add(p.id));
        }
        if (this.syncPush) {
          data.only_on_dashboard.forEach((p) => this.selectedDashboardToPush.add(p.id));
        }
        this.confirmedMatches = [...data.matched];
      },
      error: (err) => {
        this.loadingPreview = false;
        this.syncStep = 'options';
        this.notificationService.showError(err?.error?.error ?? 'Failed to load sync preview.');
      },
    });
  }

  toggleWcImport(id: number): void {
    if (this.selectedWcToImport.has(id)) {
      this.selectedWcToImport.delete(id);
    } else {
      this.selectedWcToImport.add(id);
    }
  }

  toggleDashboardPush(id: number): void {
    if (this.selectedDashboardToPush.has(id)) {
      this.selectedDashboardToPush.delete(id);
    } else {
      this.selectedDashboardToPush.add(id);
    }
  }

  toggleMatch(match: SyncMatchedPair): void {
    const idx = this.confirmedMatches.findIndex(
      (m) => m.dashboard_product.id === match.dashboard_product.id,
    );
    if (idx >= 0) {
      this.confirmedMatches.splice(idx, 1);
    } else {
      this.confirmedMatches.push(match);
    }
  }

  isMatchSelected(match: SyncMatchedPair): boolean {
    return this.confirmedMatches.some((m) => m.dashboard_product.id === match.dashboard_product.id);
  }

  confirmSync(): void {
    const options: SyncOptions = {
      pull: this.syncPull,
      push: this.syncPush,
      wc_products_to_import: this.syncPull ? Array.from(this.selectedWcToImport) : [],
      wc_to_dashboard_matches: this.syncPull
        ? this.confirmedMatches.map((m) => ({
            dashboard_product_id: m.dashboard_product.id,
            wc_product_id: m.wc_product.id,
          }))
        : [],
      dashboard_products_to_push: this.syncPush ? Array.from(this.selectedDashboardToPush) : [],
      dashboard_to_wc_matches: this.syncPush
        ? this.confirmedMatches.map((m) => ({
            dashboard_product_id: m.dashboard_product.id,
            wc_product_id: m.wc_product.id,
          }))
        : [],
    };

    this.syncStep = 'syncing';
    this.syncing = true;
    this.woocommerceSyncService.executeSync(options).subscribe({
      next: (data) => {
        this.syncResults = data.results;
        this.syncStep = 'results';
        this.syncing = false;
      },
      error: (err) => {
        this.syncing = false;
        this.syncStep = 'preview';
        this.notificationService.showError(err?.error?.error ?? 'Sync failed. Please try again.');
      },
    });
  }

  matchTypeLabel(type: string): string {
    switch (type) {
      case 'woocommerce_id': return 'Linked by ID';
      case 'sku': return 'Matched by SKU';
      case 'name': return 'Matched by name';
      default: return type;
    }
  }

  matchTypeBadgeClass(type: string): string {
    switch (type) {
      case 'woocommerce_id': return 'tw-bg-purple-100 tw-text-purple-700';
      case 'sku': return 'tw-bg-blue-100 tw-text-blue-700';
      case 'name': return 'tw-bg-yellow-100 tw-text-yellow-700';
      default: return 'tw-bg-gray-100 tw-text-gray-700';
    }
  }
}
