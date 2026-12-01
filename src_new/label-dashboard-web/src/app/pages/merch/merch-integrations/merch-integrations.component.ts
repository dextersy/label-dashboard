import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterLink } from '@angular/router';
import { AdminService, BrandSettings } from '../../../services/admin.service';
import {
  WoocommerceSyncService,
  SyncPreview,
  SyncMatchedProductPair,
  SyncMatchedCategoryPair,
  SyncOptions,
  SyncResults,
} from '../../../services/woocommerce-sync.service';
import { NotificationService } from '../../../services/notification.service';
import { IconComponent } from '../../../components/shared/icon/icon.component';
import { BreadcrumbComponent } from '../../../shared/breadcrumb/breadcrumb.component';

type SyncStep = 'preview' | 'syncing' | 'results';

@Component({
  selector: 'app-merch-integrations',
  standalone: true,
  imports: [CommonModule, RouterLink, IconComponent, BreadcrumbComponent],
  templateUrl: './merch-integrations.component.html',
})
export class MerchIntegrationsComponent implements OnInit {
  loading = true;
  brandSettings: BrandSettings | null = null;

  // Sync modal state
  showSyncModal = false;
  syncStep: SyncStep = 'preview';
  loadingPreview = false;
  preview: SyncPreview | null = null;
  syncing = false;
  syncResults: SyncResults | null = null;

  // Product selections
  selectedMatchedProducts = new Set<number>();       // dashboard_product_id
  selectedWcProductsToImport = new Set<number>();    // wc_product_id
  selectedDashProductsToPush = new Set<number>();    // dashboard_product_id

  // Category selections
  selectedMatchedCategories = new Set<number>();     // dashboard_category_id
  selectedWcCategoriesToImport = new Set<number>();  // wc_category_id
  selectedDashCategoriesToPush = new Set<number>();  // dashboard_category_id

  constructor(
    private adminService: AdminService,
    private woocommerceSyncService: WoocommerceSyncService,
    private notificationService: NotificationService,
  ) {}

  ngOnInit(): void {
    this.adminService.getBrandSettings().subscribe({
      next: (settings) => { this.brandSettings = settings; this.loading = false; },
      error: () => { this.loading = false; },
    });
  }

  get wcEnabled(): boolean {
    return this.brandSettings?.woocommerce_enabled === true;
  }

  openSyncModal(): void {
    this.syncStep = 'preview';
    this.preview = null;
    this.syncResults = null;
    this.selectedMatchedProducts.clear();
    this.selectedWcProductsToImport.clear();
    this.selectedDashProductsToPush.clear();
    this.selectedMatchedCategories.clear();
    this.selectedWcCategoriesToImport.clear();
    this.selectedDashCategoriesToPush.clear();
    this.showSyncModal = true;
    this.loadPreview();
  }

  closeSyncModal(): void {
    this.showSyncModal = false;
  }

  private loadPreview(): void {
    this.loadingPreview = true;
    this.woocommerceSyncService.getSyncPreview().subscribe({
      next: (data) => {
        this.preview = data;
        this.loadingPreview = false;
        // Pre-select matched items, WC-only imports, and dashboard-only items
        // (dashboard-only items appear in the modal because sync_to_woocommerce is already true for them)
        data.products.matched.forEach((m) => this.selectedMatchedProducts.add(m.dashboard_product.id));
        data.products.only_on_woocommerce.forEach((p) => this.selectedWcProductsToImport.add(p.id));
        data.products.only_on_dashboard.forEach((p) => this.selectedDashProductsToPush.add(p.id));
        data.categories.matched.forEach((m) => this.selectedMatchedCategories.add(m.dashboard_category.id));
        data.categories.only_on_woocommerce.forEach((c) => this.selectedWcCategoriesToImport.add(c.id));
        data.categories.only_on_dashboard.forEach((c) => this.selectedDashCategoriesToPush.add(c.id));
      },
      error: (err) => {
        this.loadingPreview = false;
        this.closeSyncModal();
        this.notificationService.showError(err?.error?.error ?? 'Failed to load sync preview.');
      },
    });
  }

  toggleMatchedProduct(dashId: number): void {
    if (this.selectedMatchedProducts.has(dashId)) this.selectedMatchedProducts.delete(dashId);
    else this.selectedMatchedProducts.add(dashId);
  }

  toggleWcProductImport(wcId: number): void {
    if (this.selectedWcProductsToImport.has(wcId)) this.selectedWcProductsToImport.delete(wcId);
    else this.selectedWcProductsToImport.add(wcId);
  }

  toggleDashProductPush(dashId: number): void {
    if (this.selectedDashProductsToPush.has(dashId)) this.selectedDashProductsToPush.delete(dashId);
    else this.selectedDashProductsToPush.add(dashId);
  }

  toggleMatchedCategory(dashId: number): void {
    if (this.selectedMatchedCategories.has(dashId)) this.selectedMatchedCategories.delete(dashId);
    else this.selectedMatchedCategories.add(dashId);
  }

  toggleWcCategoryImport(wcId: number): void {
    if (this.selectedWcCategoriesToImport.has(wcId)) this.selectedWcCategoriesToImport.delete(wcId);
    else this.selectedWcCategoriesToImport.add(wcId);
  }

  toggleDashCategoryPush(dashId: number): void {
    if (this.selectedDashCategoriesToPush.has(dashId)) this.selectedDashCategoriesToPush.delete(dashId);
    else this.selectedDashCategoriesToPush.add(dashId);
  }

  // ---------------------------------------------------------------------------
  // Select-all / unselect-all helpers (one pair per section)
  // ---------------------------------------------------------------------------

  allMatchedProductsSelected(): boolean {
    return !!this.preview && this.preview.products.matched.length > 0 &&
      this.preview.products.matched.every((m) => this.selectedMatchedProducts.has(m.dashboard_product.id));
  }
  toggleAllMatchedProducts(): void {
    if (!this.preview) return;
    if (this.allMatchedProductsSelected()) {
      this.preview.products.matched.forEach((m) => this.selectedMatchedProducts.delete(m.dashboard_product.id));
    } else {
      this.preview.products.matched.forEach((m) => this.selectedMatchedProducts.add(m.dashboard_product.id));
    }
  }

  allMatchedCategoriesSelected(): boolean {
    return !!this.preview && this.preview.categories.matched.length > 0 &&
      this.preview.categories.matched.every((m) => this.selectedMatchedCategories.has(m.dashboard_category.id));
  }
  toggleAllMatchedCategories(): void {
    if (!this.preview) return;
    if (this.allMatchedCategoriesSelected()) {
      this.preview.categories.matched.forEach((m) => this.selectedMatchedCategories.delete(m.dashboard_category.id));
    } else {
      this.preview.categories.matched.forEach((m) => this.selectedMatchedCategories.add(m.dashboard_category.id));
    }
  }

  allWcProductsToImportSelected(): boolean {
    return !!this.preview && this.preview.products.only_on_woocommerce.length > 0 &&
      this.preview.products.only_on_woocommerce.every((p) => this.selectedWcProductsToImport.has(p.id));
  }
  toggleAllWcProductsToImport(): void {
    if (!this.preview) return;
    if (this.allWcProductsToImportSelected()) {
      this.preview.products.only_on_woocommerce.forEach((p) => this.selectedWcProductsToImport.delete(p.id));
    } else {
      this.preview.products.only_on_woocommerce.forEach((p) => this.selectedWcProductsToImport.add(p.id));
    }
  }

  allWcCategoriesToImportSelected(): boolean {
    return !!this.preview && this.preview.categories.only_on_woocommerce.length > 0 &&
      this.preview.categories.only_on_woocommerce.every((c) => this.selectedWcCategoriesToImport.has(c.id));
  }
  toggleAllWcCategoriesToImport(): void {
    if (!this.preview) return;
    if (this.allWcCategoriesToImportSelected()) {
      this.preview.categories.only_on_woocommerce.forEach((c) => this.selectedWcCategoriesToImport.delete(c.id));
    } else {
      this.preview.categories.only_on_woocommerce.forEach((c) => this.selectedWcCategoriesToImport.add(c.id));
    }
  }

  allDashProductsToPushSelected(): boolean {
    return !!this.preview && this.preview.products.only_on_dashboard.length > 0 &&
      this.preview.products.only_on_dashboard.every((p) => this.selectedDashProductsToPush.has(p.id));
  }
  toggleAllDashProductsToPush(): void {
    if (!this.preview) return;
    if (this.allDashProductsToPushSelected()) {
      this.preview.products.only_on_dashboard.forEach((p) => this.selectedDashProductsToPush.delete(p.id));
    } else {
      this.preview.products.only_on_dashboard.forEach((p) => this.selectedDashProductsToPush.add(p.id));
    }
  }

  allDashCategoriesToPushSelected(): boolean {
    return !!this.preview && this.preview.categories.only_on_dashboard.length > 0 &&
      this.preview.categories.only_on_dashboard.every((c) => this.selectedDashCategoriesToPush.has(c.id));
  }
  toggleAllDashCategoriesToPush(): void {
    if (!this.preview) return;
    if (this.allDashCategoriesToPushSelected()) {
      this.preview.categories.only_on_dashboard.forEach((c) => this.selectedDashCategoriesToPush.delete(c.id));
    } else {
      this.preview.categories.only_on_dashboard.forEach((c) => this.selectedDashCategoriesToPush.add(c.id));
    }
  }

  get totalSelected(): number {
    return (
      this.selectedMatchedProducts.size +
      this.selectedWcProductsToImport.size +
      this.selectedDashProductsToPush.size +
      this.selectedMatchedCategories.size +
      this.selectedWcCategoriesToImport.size +
      this.selectedDashCategoriesToPush.size
    );
  }

  confirmSync(): void {
    if (!this.preview) return;

    const options: SyncOptions = {
      matched_products: Array.from(this.selectedMatchedProducts).map((dashId) => {
        const match = this.preview!.products.matched.find((m) => m.dashboard_product.id === dashId)!;
        return { dashboard_product_id: dashId, wc_product_id: match.wc_product.id };
      }),
      wc_products_to_import: Array.from(this.selectedWcProductsToImport),
      dashboard_products_to_push: Array.from(this.selectedDashProductsToPush),
      matched_categories: Array.from(this.selectedMatchedCategories).map((dashId) => {
        const match = this.preview!.categories.matched.find((m) => m.dashboard_category.id === dashId)!;
        return { dashboard_category_id: dashId, wc_category_id: match.wc_category.id };
      }),
      wc_categories_to_import: Array.from(this.selectedWcCategoriesToImport),
      dashboard_categories_to_push: Array.from(this.selectedDashCategoriesToPush),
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

  hasAnySyncWork(preview: SyncPreview): boolean {
    return (
      preview.products.matched.length > 0 ||
      preview.products.only_on_woocommerce.length > 0 ||
      preview.products.only_on_dashboard.length > 0 ||
      preview.categories.matched.length > 0 ||
      preview.categories.only_on_woocommerce.length > 0 ||
      preview.categories.only_on_dashboard.length > 0
    );
  }

  fieldSummaryText(fs: { conflicts: string[]; fills_to_dashboard: string[]; fills_to_wc: string[] }): string {
    const parts: string[] = [];
    const total = fs.fills_to_dashboard.length + fs.fills_to_wc.length;
    if (total > 0) parts.push(`${total} field${total > 1 ? 's' : ''} to fill`);
    if (fs.conflicts.length > 0) parts.push(`${fs.conflicts.length} conflict${fs.conflicts.length > 1 ? 's' : ''}`);
    return parts.length > 0 ? parts.join(' · ') : 'In sync';
  }

  get syncResultsTotal(): number {
    if (!this.syncResults) return 0;
    return (
      this.syncResults.products_synced +
      this.syncResults.products_imported +
      this.syncResults.products_pushed +
      this.syncResults.categories_synced +
      this.syncResults.categories_imported +
      this.syncResults.categories_pushed
    );
  }
}
