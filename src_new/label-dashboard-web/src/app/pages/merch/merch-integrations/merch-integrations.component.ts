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
  SyncIgnoreEntry,
} from '../../../services/woocommerce-sync.service';
import {
  LoyverseSyncService,
  LoyverseSyncPreview,
  LoyverseSyncOptions,
  LoyverseSyncResults,
  LoyverseSyncIgnoreEntry,
} from '../../../services/loyverse-sync.service';
import { LazadaMatchedProductPair, LazadaSyncService, LazadaSyncPreview, LazadaSyncResults, LazadaWebhookStatus } from '../../../services/lazada-sync.service';
import { NotificationService } from '../../../services/notification.service';
import { ConfirmationService } from '../../../services/confirmation.service';
import { IconComponent } from '../../../components/shared/icon/icon.component';
import { BreadcrumbComponent } from '../../../shared/breadcrumb/breadcrumb.component';
import { VinylSpinnerComponent } from '../../../components/shared/vinyl-spinner/vinyl-spinner.component';

type SyncStep = 'preview' | 'syncing' | 'results';

@Component({
  selector: 'app-merch-integrations',
  standalone: true,
  imports: [CommonModule, RouterLink, IconComponent, BreadcrumbComponent, VinylSpinnerComponent],
  templateUrl: './merch-integrations.component.html',
})
export class MerchIntegrationsComponent implements OnInit {
  loading = true;
  brandSettings: BrandSettings | null = null;

  // -------------------------------------------------------------------------
  // WooCommerce sync modal state
  // -------------------------------------------------------------------------

  showSyncModal = false;
  syncStep: SyncStep = 'preview';
  loadingPreview = false;
  preview: SyncPreview | null = null;
  syncing = false;
  syncResults: SyncResults | null = null;

  selectedMatchedProducts = new Set<number>();
  selectedWcProductsToImport = new Set<number>();
  selectedDashProductsToPush = new Set<number>();

  selectedMatchedCategories = new Set<number>();
  selectedWcCategoriesToImport = new Set<number>();
  selectedDashCategoriesToPush = new Set<number>();

  wcMatchedCatCollapsed = false;
  wcMatchedProdCollapsed = false;
  wcOnlyWcCatCollapsed = false;
  wcOnlyWcProdCollapsed = false;
  wcOnlyDashCatCollapsed = false;
  wcOnlyDashProdCollapsed = false;

  wcShowIgnoredItems = false;
  wcIgnoredCollapsed = true;

  // Pending ignore/unignore state — key format: "source:type:id"
  wcPendingIgnore = new Set<string>();
  wcPendingUnignore = new Set<string>();

  // -------------------------------------------------------------------------
  // Loyverse sync modal state
  // -------------------------------------------------------------------------

  showLoyverseSyncModal = false;
  loyverseSyncStep: SyncStep = 'preview';
  loadingLoyversePreview = false;
  loyversePreview: LoyverseSyncPreview | null = null;
  loyverseSyncing = false;
  loyverseSyncResults: LoyverseSyncResults | null = null;

  selectedLoyverseMatchedProducts = new Set<number>();
  selectedLoyverseProductsToImport = new Set<string>();
  selectedDashProductsToPushToLoyverse = new Set<number>();

  selectedLoyverseMatchedCategories = new Set<number>();
  selectedLoyverseCategoriesToImport = new Set<string>();
  selectedDashCategoriesToPushToLoyverse = new Set<number>();

  lsMatchedCatCollapsed = false;
  lsMatchedProdCollapsed = false;
  lsOnlyLoyverseCatCollapsed = false;
  lsOnlyLoyverseProdCollapsed = false;
  lsOnlyDashCatCollapsed = false;
  lsOnlyDashProdCollapsed = false;

  lsShowIgnoredItems = false;
  lsIgnoredCollapsed = true;

  // Pending ignore/unignore state — key format: "source:type:id"
  lsPendingIgnore = new Set<string>();
  lsPendingUnignore = new Set<string>();

  // -------------------------------------------------------------------------
  // Lazada sync state
  // -------------------------------------------------------------------------

  showLazadaSyncModal = false;
  lazadaSyncStep: SyncStep = 'preview';
  loadingLazadaPreview = false;
  lazadaPreview: LazadaSyncPreview | null = null;
  lazadaSyncing = false;
  lazadaSyncResults: LazadaSyncResults | null = null;

  selectedLazadaMatchedProducts = new Set<number>();
  selectedDashProductsToPushToLazada = new Set<number>();

  lazadaWebhookStatus: LazadaWebhookStatus | null = null;

  constructor(
    private adminService: AdminService,
    private woocommerceSyncService: WoocommerceSyncService,
    private loyverseSyncService: LoyverseSyncService,
    private lazadaSyncService: LazadaSyncService,
    private notificationService: NotificationService,
    private confirmationService: ConfirmationService,
  ) {}

  ngOnInit(): void {
    this.adminService.getBrandSettings().subscribe({
      next: (settings) => {
        this.brandSettings = settings;
        this.loading = false;
        if (this.lazadaConnected) {
          this.loadLazadaWebhookStatus();
        }
      },
      error: () => { this.loading = false; },
    });
  }

  // -------------------------------------------------------------------------
  // WooCommerce
  // -------------------------------------------------------------------------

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
    this.wcMatchedCatCollapsed = false;
    this.wcMatchedProdCollapsed = false;
    this.wcOnlyWcCatCollapsed = false;
    this.wcOnlyWcProdCollapsed = false;
    this.wcOnlyDashCatCollapsed = false;
    this.wcOnlyDashProdCollapsed = false;
    this.wcShowIgnoredItems = false;
    this.wcIgnoredCollapsed = true;
    this.wcPendingIgnore.clear();
    this.wcPendingUnignore.clear();
    this.showSyncModal = true;
    this.loadPreview();
  }

  closeSyncModal(): void {
    this.showSyncModal = false;
  }

  private wcPendingKey(type: 'product' | 'category', source: 'dashboard' | 'external', id: string | number): string {
    return `${source}:${type}:${id}`;
  }

  private lsPendingKey(type: 'product' | 'category', source: 'dashboard' | 'external', id: string | number): string {
    return `${source}:${type}:${id}`;
  }

  private loadPreview(): void {
    this.wcPendingIgnore.clear();
    this.wcPendingUnignore.clear();
    this.loadingPreview = true;
    this.woocommerceSyncService.getSyncPreview(this.wcShowIgnoredItems).subscribe({
      next: (data) => {
        this.preview = data;
        this.loadingPreview = false;
        // Auto-select only non-ignored, non-in-sync items
        data.products.matched.forEach((m) => {
          if (!(m.dashboard_product as any).is_ignored && !this.isMatchInSync(m.field_summary)) this.selectedMatchedProducts.add(m.dashboard_product.id);
        });
        data.products.only_on_woocommerce.forEach((p) => {
          if (!(p as any).is_ignored) this.selectedWcProductsToImport.add(p.id);
        });
        data.products.only_on_dashboard.forEach((p) => {
          if (!(p as any).is_ignored) this.selectedDashProductsToPush.add(p.id);
        });
        data.categories.matched.forEach((m) => {
          if (!(m.dashboard_category as any).is_ignored && !this.isMatchInSync(m.field_summary)) this.selectedMatchedCategories.add(m.dashboard_category.id);
        });
        data.categories.only_on_woocommerce.forEach((c) => {
          if (!(c as any).is_ignored) this.selectedWcCategoriesToImport.add(c.id);
        });
        data.categories.only_on_dashboard.forEach((c) => {
          if (!(c as any).is_ignored) this.selectedDashCategoriesToPush.add(c.id);
        });
        // Auto-collapse sections that have no syncable items.
        // When showing ignored items, also expand sections that contain ignored items.
        const wcHasIgnoredMatchedCat = this.wcShowIgnoredItems && data.categories.matched.some((m) => (m.dashboard_category as any).is_ignored);
        const wcHasIgnoredMatchedProd = this.wcShowIgnoredItems && data.products.matched.some((m) => (m.dashboard_product as any).is_ignored);
        const wcHasIgnoredOnlyWcCat = this.wcShowIgnoredItems && data.categories.only_on_woocommerce.some((c) => (c as any).is_ignored);
        const wcHasIgnoredOnlyWcProd = this.wcShowIgnoredItems && data.products.only_on_woocommerce.some((p) => (p as any).is_ignored);
        const wcHasIgnoredOnlyDashCat = this.wcShowIgnoredItems && data.categories.only_on_dashboard.some((c) => (c as any).is_ignored);
        const wcHasIgnoredOnlyDashProd = this.wcShowIgnoredItems && data.products.only_on_dashboard.some((p) => (p as any).is_ignored);
        this.wcMatchedCatCollapsed = this.syncableMatchedWcCategoriesCount === 0 && !wcHasIgnoredMatchedCat;
        this.wcMatchedProdCollapsed = this.syncableMatchedWcProductsCount === 0 && !wcHasIgnoredMatchedProd;
        this.wcOnlyWcCatCollapsed = this.selectedWcCategoriesToImport.size === 0 && !wcHasIgnoredOnlyWcCat;
        this.wcOnlyWcProdCollapsed = this.selectedWcProductsToImport.size === 0 && !wcHasIgnoredOnlyWcProd;
        this.wcOnlyDashCatCollapsed = this.selectedDashCategoriesToPush.size === 0 && !wcHasIgnoredOnlyDashCat;
        this.wcOnlyDashProdCollapsed = this.selectedDashProductsToPush.size === 0 && !wcHasIgnoredOnlyDashProd;
      },
      error: (err) => {
        this.loadingPreview = false;
        this.closeSyncModal();
        this.notificationService.showError(err?.error?.error ?? 'Failed to load sync preview.');
      },
    });
  }

  async toggleWcShowIgnoredItems(): Promise<void> {
    if (this.wcPendingIgnore.size > 0 || this.wcPendingUnignore.size > 0) {
      const confirmed = await this.confirmationService.confirm({
        title: 'Discard ignore list changes?',
        message: 'You have unsaved ignore list changes. Toggling this will discard them.',
        confirmText: 'Discard',
        type: 'warning',
      });
      if (!confirmed) return;
    }
    this.wcShowIgnoredItems = !this.wcShowIgnoredItems;
    // Reload preview with updated showIgnored flag
    this.selectedMatchedProducts.clear();
    this.selectedWcProductsToImport.clear();
    this.selectedDashProductsToPush.clear();
    this.selectedMatchedCategories.clear();
    this.selectedWcCategoriesToImport.clear();
    this.selectedDashCategoriesToPush.clear();
    this.loadPreview();
  }

  wcIgnoreItem(itemType: 'product' | 'category', source: 'dashboard' | 'external', itemId: string | number): void {
    const key = this.wcPendingKey(itemType, source, itemId);
    this.wcPendingIgnore.add(key);
    this.wcPendingUnignore.delete(key);
    // Remove from selection so it won't be synced
    if (source === 'dashboard') {
      const id = Number(itemId);
      if (itemType === 'product') { this.selectedDashProductsToPush.delete(id); this.selectedMatchedProducts.delete(id); }
      else { this.selectedDashCategoriesToPush.delete(id); this.selectedMatchedCategories.delete(id); }
    } else {
      if (itemType === 'product') this.selectedWcProductsToImport.delete(itemId as number);
      else this.selectedWcCategoriesToImport.delete(itemId as number);
    }
  }

  wcUnignorePending(itemType: 'product' | 'category', source: 'dashboard' | 'external', itemId: string | number): void {
    const key = this.wcPendingKey(itemType, source, itemId);
    this.wcPendingIgnore.delete(key);
  }

  wcIsItemPendingIgnore(itemType: 'product' | 'category', source: 'dashboard' | 'external', itemId: string | number): boolean {
    return this.wcPendingIgnore.has(this.wcPendingKey(itemType, source, itemId));
  }

  wcIsItemPendingUnignore(itemType: 'product' | 'category', source: 'dashboard' | 'external', itemId: string | number): boolean {
    return this.wcPendingUnignore.has(this.wcPendingKey(itemType, source, itemId));
  }

  toggleMatchedProduct(dashId: number): void {
    if (this.selectedMatchedProducts.has(dashId)) this.selectedMatchedProducts.delete(dashId);
    else this.selectedMatchedProducts.add(dashId);
  }

  toggleWcProductImport(wcId: number, item?: any): void {
    if (item?.is_ignored) {
      const key = this.wcPendingKey('product', 'external', wcId);
      this.wcPendingUnignore.add(key);
      this.wcPendingIgnore.delete(key);
      this.selectedWcProductsToImport.add(wcId);
      return;
    }
    if (this.selectedWcProductsToImport.has(wcId)) this.selectedWcProductsToImport.delete(wcId);
    else this.selectedWcProductsToImport.add(wcId);
  }

  toggleDashProductPush(dashId: number, item?: any): void {
    if (item?.is_ignored) {
      const key = this.wcPendingKey('product', 'dashboard', dashId);
      this.wcPendingUnignore.add(key);
      this.wcPendingIgnore.delete(key);
      this.selectedDashProductsToPush.add(dashId);
      return;
    }
    if (this.selectedDashProductsToPush.has(dashId)) this.selectedDashProductsToPush.delete(dashId);
    else this.selectedDashProductsToPush.add(dashId);
  }

  toggleMatchedCategory(dashId: number): void {
    if (this.selectedMatchedCategories.has(dashId)) this.selectedMatchedCategories.delete(dashId);
    else this.selectedMatchedCategories.add(dashId);
  }

  toggleWcCategoryImport(wcId: number, item?: any): void {
    if (item?.is_ignored) {
      const key = this.wcPendingKey('category', 'external', wcId);
      this.wcPendingUnignore.add(key);
      this.wcPendingIgnore.delete(key);
      this.selectedWcCategoriesToImport.add(wcId);
      return;
    }
    if (this.selectedWcCategoriesToImport.has(wcId)) this.selectedWcCategoriesToImport.delete(wcId);
    else this.selectedWcCategoriesToImport.add(wcId);
  }

  toggleDashCategoryPush(dashId: number, item?: any): void {
    if (item?.is_ignored) {
      const key = this.wcPendingKey('category', 'dashboard', dashId);
      this.wcPendingUnignore.add(key);
      this.wcPendingIgnore.delete(key);
      this.selectedDashCategoriesToPush.add(dashId);
      return;
    }
    if (this.selectedDashCategoriesToPush.has(dashId)) this.selectedDashCategoriesToPush.delete(dashId);
    else this.selectedDashCategoriesToPush.add(dashId);
  }

  allMatchedProductsSelected(): boolean {
    if (!this.preview) return false;
    const syncable = this.preview.products.matched.filter((m) => !this.isMatchInSync(m.field_summary));
    return syncable.length > 0 && syncable.every((m) => this.selectedMatchedProducts.has(m.dashboard_product.id));
  }
  toggleAllMatchedProducts(): void {
    if (!this.preview) return;
    const syncable = this.preview.products.matched.filter((m) => !this.isMatchInSync(m.field_summary));
    if (this.allMatchedProductsSelected()) {
      syncable.forEach((m) => this.selectedMatchedProducts.delete(m.dashboard_product.id));
    } else {
      syncable.forEach((m) => this.selectedMatchedProducts.add(m.dashboard_product.id));
    }
  }

  allMatchedCategoriesSelected(): boolean {
    if (!this.preview) return false;
    const syncable = this.preview.categories.matched.filter((m) => !this.isMatchInSync(m.field_summary));
    return syncable.length > 0 && syncable.every((m) => this.selectedMatchedCategories.has(m.dashboard_category.id));
  }
  toggleAllMatchedCategories(): void {
    if (!this.preview) return;
    const syncable = this.preview.categories.matched.filter((m) => !this.isMatchInSync(m.field_summary));
    if (this.allMatchedCategoriesSelected()) {
      syncable.forEach((m) => this.selectedMatchedCategories.delete(m.dashboard_category.id));
    } else {
      syncable.forEach((m) => this.selectedMatchedCategories.add(m.dashboard_category.id));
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

    const parseIgnoreKey = (key: string): SyncIgnoreEntry => {
      const [source, item_type, ...idParts] = key.split(':');
      return { source: source as 'dashboard' | 'external', item_type: item_type as 'product' | 'category', item_id: idParts.join(':') };
    };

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
      itemsToIgnore: Array.from(this.wcPendingIgnore).map(parseIgnoreKey),
      itemsToUnignore: Array.from(this.wcPendingUnignore).map(parseIgnoreKey),
    };

    this.syncStep = 'syncing';
    this.syncing = true;
    this.woocommerceSyncService.executeSync(options).subscribe({
      next: (data) => {
        this.syncResults = data.results;
        this.syncStep = 'results';
        this.syncing = false;
        if (data.ignoreError) {
          this.notificationService.showError(data.ignoreError);
        }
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
      case 'woocommerce_id':
      case 'loyverse_id':
      case 'lazada_id': return 'Linked by ID';
      case 'sku': return 'Matched by SKU';
      case 'name': return 'Matched by name';
      default: return type;
    }
  }

  matchTypeBadgeClass(type: string): string {
    switch (type) {
      case 'woocommerce_id':
      case 'loyverse_id':
      case 'lazada_id': return 'tw-bg-purple-100 tw-text-purple-700';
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

  hasAnySyncableWork(preview: SyncPreview): boolean {
    // When the ignored-items toggle is on, the user is explicitly managing the ignore list — always show the grid.
    if (this.wcShowIgnoredItems) return true;
    return (
      preview.products.matched.some((m) => !this.isMatchInSync(m.field_summary)) ||
      preview.categories.matched.some((m) => !this.isMatchInSync(m.field_summary)) ||
      preview.products.only_on_woocommerce.some((p) => !(p as any).is_ignored) ||
      preview.categories.only_on_woocommerce.some((c) => !(c as any).is_ignored) ||
      preview.products.only_on_dashboard.some((p) => !(p as any).is_ignored) ||
      preview.categories.only_on_dashboard.some((c) => !(c as any).is_ignored)
    );
  }

  isMatchInSync(fs: { conflicts: string[]; fills_to_dashboard: string[]; fills_to_wc?: string[]; fills_to_loyverse?: string[]; fills_to_lazada?: string[] }): boolean {
    const fillsOut = (fs.fills_to_wc ?? fs.fills_to_loyverse ?? fs.fills_to_lazada ?? []).length;
    return fs.conflicts.length === 0 && fs.fills_to_dashboard.length === 0 && fillsOut === 0;
  }

  get syncableMatchedWcCategoriesCount(): number {
    return this.preview?.categories.matched.filter((m) => !this.isMatchInSync(m.field_summary)).length ?? 0;
  }
  get syncableMatchedWcProductsCount(): number {
    return this.preview?.products.matched.filter((m) => !this.isMatchInSync(m.field_summary)).length ?? 0;
  }
  get syncableMatchedLsCategoriesCount(): number {
    return this.loyversePreview?.categories.matched.filter((m) => !this.isMatchInSync(m.field_summary)).length ?? 0;
  }
  get syncableMatchedLsProductsCount(): number {
    return this.loyversePreview?.products.matched.filter((m) => !this.isMatchInSync(m.field_summary)).length ?? 0;
  }

  fieldSummaryText(fs: { conflicts: string[]; fills_to_dashboard: string[]; fills_to_wc?: string[]; fills_to_loyverse?: string[]; fills_to_lazada?: string[] }): string {
    const fillsOut = fs.fills_to_wc?.length ?? fs.fills_to_loyverse?.length ?? fs.fills_to_lazada?.length ?? 0;
    const total = fs.fills_to_dashboard.length + fillsOut;
    const parts: string[] = [];
    if (total > 0) parts.push(`${total} field${total > 1 ? 's' : ''} to fill`);
    if (fs.conflicts.length > 0) parts.push(`${fs.conflicts.length} conflict${fs.conflicts.length > 1 ? 's' : ''}`);
    return parts.length > 0 ? parts.join(' · ') : 'In sync';
  }

  fieldFillTooltip(fs: { fills_to_dashboard: string[]; fills_to_wc?: string[]; fills_to_loyverse?: string[]; fills_to_lazada?: string[] }): string {
    const outLabel = fs.fills_to_wc ? 'WooCommerce' : fs.fills_to_loyverse ? 'Loyverse' : 'Lazada';
    const fillsOut = fs.fills_to_wc ?? fs.fills_to_loyverse ?? fs.fills_to_lazada ?? [];
    const parts: string[] = [
      ...fs.fills_to_dashboard.map((f) => `${f} → Dashboard`),
      ...fillsOut.map((f) => `${f} → ${outLabel}`),
    ];
    return 'Fields to fill: ' + parts.join(', ');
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

  // -------------------------------------------------------------------------
  // Loyverse
  // -------------------------------------------------------------------------

  get loyverseEnabled(): boolean {
    return (this.brandSettings as any)?.loyverse_enabled === true;
  }

  openLoyverseSyncModal(): void {
    this.loyverseSyncStep = 'preview';
    this.loyversePreview = null;
    this.loyverseSyncResults = null;
    this.selectedLoyverseMatchedProducts.clear();
    this.selectedLoyverseProductsToImport.clear();
    this.selectedDashProductsToPushToLoyverse.clear();
    this.selectedLoyverseMatchedCategories.clear();
    this.selectedLoyverseCategoriesToImport.clear();
    this.selectedDashCategoriesToPushToLoyverse.clear();
    this.lsMatchedCatCollapsed = false;
    this.lsMatchedProdCollapsed = false;
    this.lsOnlyLoyverseCatCollapsed = false;
    this.lsOnlyLoyverseProdCollapsed = false;
    this.lsOnlyDashCatCollapsed = false;
    this.lsOnlyDashProdCollapsed = false;
    this.lsShowIgnoredItems = false;
    this.lsIgnoredCollapsed = true;
    this.lsPendingIgnore.clear();
    this.lsPendingUnignore.clear();
    this.showLoyverseSyncModal = true;
    this.loadLoyversePreview();
  }

  closeLoyverseSyncModal(): void {
    this.showLoyverseSyncModal = false;
  }

  private loadLoyversePreview(): void {
    this.lsPendingIgnore.clear();
    this.lsPendingUnignore.clear();
    this.loadingLoyversePreview = true;
    this.loyverseSyncService.getSyncPreview(this.lsShowIgnoredItems).subscribe({
      next: (data) => {
        this.loyversePreview = data;
        this.loadingLoyversePreview = false;
        // Auto-select only non-ignored, non-in-sync items
        data.products.matched.forEach((m) => {
          if (!(m.dashboard_product as any).is_ignored && !this.isMatchInSync(m.field_summary)) this.selectedLoyverseMatchedProducts.add(m.dashboard_product.id);
        });
        data.products.only_on_loyverse.forEach((p) => {
          if (!(p as any).is_ignored) this.selectedLoyverseProductsToImport.add(p.id);
        });
        data.products.only_on_dashboard.forEach((p) => {
          if (!(p as any).is_ignored) this.selectedDashProductsToPushToLoyverse.add(p.id);
        });
        data.categories.matched.forEach((m) => {
          if (!(m.dashboard_category as any).is_ignored && !this.isMatchInSync(m.field_summary)) this.selectedLoyverseMatchedCategories.add(m.dashboard_category.id);
        });
        data.categories.only_on_loyverse.forEach((c) => {
          if (!(c as any).is_ignored) this.selectedLoyverseCategoriesToImport.add(c.id);
        });
        data.categories.only_on_dashboard.forEach((c) => {
          if (!(c as any).is_ignored) this.selectedDashCategoriesToPushToLoyverse.add(c.id);
        });
        // Auto-collapse sections that have no syncable items.
        // When showing ignored items, also expand sections that contain ignored items.
        const lsHasIgnoredMatchedCat = this.lsShowIgnoredItems && data.categories.matched.some((m) => (m.dashboard_category as any).is_ignored);
        const lsHasIgnoredMatchedProd = this.lsShowIgnoredItems && data.products.matched.some((m) => (m.dashboard_product as any).is_ignored);
        const lsHasIgnoredOnlyLsCat = this.lsShowIgnoredItems && data.categories.only_on_loyverse.some((c) => (c as any).is_ignored);
        const lsHasIgnoredOnlyLsProd = this.lsShowIgnoredItems && data.products.only_on_loyverse.some((p) => (p as any).is_ignored);
        const lsHasIgnoredOnlyDashCat = this.lsShowIgnoredItems && data.categories.only_on_dashboard.some((c) => (c as any).is_ignored);
        const lsHasIgnoredOnlyDashProd = this.lsShowIgnoredItems && data.products.only_on_dashboard.some((p) => (p as any).is_ignored);
        this.lsMatchedCatCollapsed = this.syncableMatchedLsCategoriesCount === 0 && !lsHasIgnoredMatchedCat;
        this.lsMatchedProdCollapsed = this.syncableMatchedLsProductsCount === 0 && !lsHasIgnoredMatchedProd;
        this.lsOnlyLoyverseCatCollapsed = this.selectedLoyverseCategoriesToImport.size === 0 && !lsHasIgnoredOnlyLsCat;
        this.lsOnlyLoyverseProdCollapsed = this.selectedLoyverseProductsToImport.size === 0 && !lsHasIgnoredOnlyLsProd;
        this.lsOnlyDashCatCollapsed = this.selectedDashCategoriesToPushToLoyverse.size === 0 && !lsHasIgnoredOnlyDashCat;
        this.lsOnlyDashProdCollapsed = this.selectedDashProductsToPushToLoyverse.size === 0 && !lsHasIgnoredOnlyDashProd;
      },
      error: (err) => {
        this.loadingLoyversePreview = false;
        this.closeLoyverseSyncModal();
        this.notificationService.showError(err?.error?.error ?? 'Failed to load Loyverse sync preview.');
      },
    });
  }

  async toggleLsShowIgnoredItems(): Promise<void> {
    if (this.lsPendingIgnore.size > 0 || this.lsPendingUnignore.size > 0) {
      const confirmed = await this.confirmationService.confirm({
        title: 'Discard ignore list changes?',
        message: 'You have unsaved ignore list changes. Toggling this will discard them.',
        confirmText: 'Discard',
        type: 'warning',
      });
      if (!confirmed) return;
    }
    this.lsShowIgnoredItems = !this.lsShowIgnoredItems;
    this.selectedLoyverseMatchedProducts.clear();
    this.selectedLoyverseProductsToImport.clear();
    this.selectedDashProductsToPushToLoyverse.clear();
    this.selectedLoyverseMatchedCategories.clear();
    this.selectedLoyverseCategoriesToImport.clear();
    this.selectedDashCategoriesToPushToLoyverse.clear();
    this.loadLoyversePreview();
  }

  lsIgnoreItem(itemType: 'product' | 'category', source: 'dashboard' | 'external', itemId: string | number): void {
    const key = this.lsPendingKey(itemType, source, itemId);
    this.lsPendingIgnore.add(key);
    this.lsPendingUnignore.delete(key);
    // Remove from selection so it won't be synced
    if (source === 'dashboard') {
      const id = Number(itemId);
      if (itemType === 'product') { this.selectedDashProductsToPushToLoyverse.delete(id); this.selectedLoyverseMatchedProducts.delete(id); }
      else { this.selectedDashCategoriesToPushToLoyverse.delete(id); this.selectedLoyverseMatchedCategories.delete(id); }
    } else {
      if (itemType === 'product') this.selectedLoyverseProductsToImport.delete(String(itemId));
      else this.selectedLoyverseCategoriesToImport.delete(String(itemId));
    }
  }

  lsUnignorePending(itemType: 'product' | 'category', source: 'dashboard' | 'external', itemId: string | number): void {
    const key = this.lsPendingKey(itemType, source, itemId);
    this.lsPendingIgnore.delete(key);
  }

  lsIsItemPendingIgnore(itemType: 'product' | 'category', source: 'dashboard' | 'external', itemId: string | number): boolean {
    return this.lsPendingIgnore.has(this.lsPendingKey(itemType, source, itemId));
  }

  lsIsItemPendingUnignore(itemType: 'product' | 'category', source: 'dashboard' | 'external', itemId: string | number): boolean {
    return this.lsPendingUnignore.has(this.lsPendingKey(itemType, source, itemId));
  }

  toggleLoyverseMatchedProduct(dashId: number): void {
    if (this.selectedLoyverseMatchedProducts.has(dashId)) this.selectedLoyverseMatchedProducts.delete(dashId);
    else this.selectedLoyverseMatchedProducts.add(dashId);
  }

  toggleLoyverseProductImport(loyId: string, item?: any): void {
    if (item?.is_ignored) {
      const key = this.lsPendingKey('product', 'external', loyId);
      this.lsPendingUnignore.add(key);
      this.lsPendingIgnore.delete(key);
      this.selectedLoyverseProductsToImport.add(loyId);
      return;
    }
    if (this.selectedLoyverseProductsToImport.has(loyId)) this.selectedLoyverseProductsToImport.delete(loyId);
    else this.selectedLoyverseProductsToImport.add(loyId);
  }

  toggleDashProductPushToLoyverse(dashId: number, item?: any): void {
    if (item?.is_ignored) {
      const key = this.lsPendingKey('product', 'dashboard', dashId);
      this.lsPendingUnignore.add(key);
      this.lsPendingIgnore.delete(key);
      this.selectedDashProductsToPushToLoyverse.add(dashId);
      return;
    }
    if (this.selectedDashProductsToPushToLoyverse.has(dashId)) this.selectedDashProductsToPushToLoyverse.delete(dashId);
    else this.selectedDashProductsToPushToLoyverse.add(dashId);
  }

  toggleLoyverseMatchedCategory(dashId: number): void {
    if (this.selectedLoyverseMatchedCategories.has(dashId)) this.selectedLoyverseMatchedCategories.delete(dashId);
    else this.selectedLoyverseMatchedCategories.add(dashId);
  }

  toggleLoyverseCategoryImport(loyId: string, item?: any): void {
    if (item?.is_ignored) {
      const key = this.lsPendingKey('category', 'external', loyId);
      this.lsPendingUnignore.add(key);
      this.lsPendingIgnore.delete(key);
      this.selectedLoyverseCategoriesToImport.add(loyId);
      return;
    }
    if (this.selectedLoyverseCategoriesToImport.has(loyId)) this.selectedLoyverseCategoriesToImport.delete(loyId);
    else this.selectedLoyverseCategoriesToImport.add(loyId);
  }

  toggleDashCategoryPushToLoyverse(dashId: number, item?: any): void {
    if (item?.is_ignored) {
      const key = this.lsPendingKey('category', 'dashboard', dashId);
      this.lsPendingUnignore.add(key);
      this.lsPendingIgnore.delete(key);
      this.selectedDashCategoriesToPushToLoyverse.add(dashId);
      return;
    }
    if (this.selectedDashCategoriesToPushToLoyverse.has(dashId)) this.selectedDashCategoriesToPushToLoyverse.delete(dashId);
    else this.selectedDashCategoriesToPushToLoyverse.add(dashId);
  }

  allLoyverseMatchedProductsSelected(): boolean {
    if (!this.loyversePreview) return false;
    const syncable = this.loyversePreview.products.matched.filter((m) => !this.isMatchInSync(m.field_summary));
    return syncable.length > 0 && syncable.every((m) => this.selectedLoyverseMatchedProducts.has(m.dashboard_product.id));
  }
  toggleAllLoyverseMatchedProducts(): void {
    if (!this.loyversePreview) return;
    const syncable = this.loyversePreview.products.matched.filter((m) => !this.isMatchInSync(m.field_summary));
    if (this.allLoyverseMatchedProductsSelected()) {
      syncable.forEach((m) => this.selectedLoyverseMatchedProducts.delete(m.dashboard_product.id));
    } else {
      syncable.forEach((m) => this.selectedLoyverseMatchedProducts.add(m.dashboard_product.id));
    }
  }

  allLoyverseMatchedCategoriesSelected(): boolean {
    if (!this.loyversePreview) return false;
    const syncable = this.loyversePreview.categories.matched.filter((m) => !this.isMatchInSync(m.field_summary));
    return syncable.length > 0 && syncable.every((m) => this.selectedLoyverseMatchedCategories.has(m.dashboard_category.id));
  }
  toggleAllLoyverseMatchedCategories(): void {
    if (!this.loyversePreview) return;
    const syncable = this.loyversePreview.categories.matched.filter((m) => !this.isMatchInSync(m.field_summary));
    if (this.allLoyverseMatchedCategoriesSelected()) {
      syncable.forEach((m) => this.selectedLoyverseMatchedCategories.delete(m.dashboard_category.id));
    } else {
      syncable.forEach((m) => this.selectedLoyverseMatchedCategories.add(m.dashboard_category.id));
    }
  }

  allLoyverseProductsToImportSelected(): boolean {
    return !!this.loyversePreview && this.loyversePreview.products.only_on_loyverse.length > 0 &&
      this.loyversePreview.products.only_on_loyverse.every((p) => this.selectedLoyverseProductsToImport.has(p.id));
  }
  toggleAllLoyverseProductsToImport(): void {
    if (!this.loyversePreview) return;
    if (this.allLoyverseProductsToImportSelected()) {
      this.loyversePreview.products.only_on_loyverse.forEach((p) => this.selectedLoyverseProductsToImport.delete(p.id));
    } else {
      this.loyversePreview.products.only_on_loyverse.forEach((p) => this.selectedLoyverseProductsToImport.add(p.id));
    }
  }

  allLoyverseCategoriesToImportSelected(): boolean {
    return !!this.loyversePreview && this.loyversePreview.categories.only_on_loyverse.length > 0 &&
      this.loyversePreview.categories.only_on_loyverse.every((c) => this.selectedLoyverseCategoriesToImport.has(c.id));
  }
  toggleAllLoyverseCategoriesToImport(): void {
    if (!this.loyversePreview) return;
    if (this.allLoyverseCategoriesToImportSelected()) {
      this.loyversePreview.categories.only_on_loyverse.forEach((c) => this.selectedLoyverseCategoriesToImport.delete(c.id));
    } else {
      this.loyversePreview.categories.only_on_loyverse.forEach((c) => this.selectedLoyverseCategoriesToImport.add(c.id));
    }
  }

  allDashProductsToPushToLoyverseSelected(): boolean {
    return !!this.loyversePreview && this.loyversePreview.products.only_on_dashboard.length > 0 &&
      this.loyversePreview.products.only_on_dashboard.every((p) => this.selectedDashProductsToPushToLoyverse.has(p.id));
  }
  toggleAllDashProductsToPushToLoyverse(): void {
    if (!this.loyversePreview) return;
    if (this.allDashProductsToPushToLoyverseSelected()) {
      this.loyversePreview.products.only_on_dashboard.forEach((p) => this.selectedDashProductsToPushToLoyverse.delete(p.id));
    } else {
      this.loyversePreview.products.only_on_dashboard.forEach((p) => this.selectedDashProductsToPushToLoyverse.add(p.id));
    }
  }

  allDashCategoriesToPushToLoyverseSelected(): boolean {
    return !!this.loyversePreview && this.loyversePreview.categories.only_on_dashboard.length > 0 &&
      this.loyversePreview.categories.only_on_dashboard.every((c) => this.selectedDashCategoriesToPushToLoyverse.has(c.id));
  }
  toggleAllDashCategoriesToPushToLoyverse(): void {
    if (!this.loyversePreview) return;
    if (this.allDashCategoriesToPushToLoyverseSelected()) {
      this.loyversePreview.categories.only_on_dashboard.forEach((c) => this.selectedDashCategoriesToPushToLoyverse.delete(c.id));
    } else {
      this.loyversePreview.categories.only_on_dashboard.forEach((c) => this.selectedDashCategoriesToPushToLoyverse.add(c.id));
    }
  }

  get loyverseTotalSelected(): number {
    return (
      this.selectedLoyverseMatchedProducts.size +
      this.selectedLoyverseProductsToImport.size +
      this.selectedDashProductsToPushToLoyverse.size +
      this.selectedLoyverseMatchedCategories.size +
      this.selectedLoyverseCategoriesToImport.size +
      this.selectedDashCategoriesToPushToLoyverse.size
    );
  }

  confirmLoyverseSync(): void {
    if (!this.loyversePreview) return;

    const parseLsIgnoreKey = (key: string): LoyverseSyncIgnoreEntry => {
      const [source, item_type, ...idParts] = key.split(':');
      return { source: source as 'dashboard' | 'external', item_type: item_type as 'product' | 'category', item_id: idParts.join(':') };
    };

    const options: LoyverseSyncOptions = {
      matched_products: Array.from(this.selectedLoyverseMatchedProducts).map((dashId) => {
        const match = this.loyversePreview!.products.matched.find((m) => m.dashboard_product.id === dashId)!;
        return { dashboard_product_id: dashId, loyverse_item_id: match.loyverse_item.id };
      }),
      loyverse_products_to_import: Array.from(this.selectedLoyverseProductsToImport),
      dashboard_products_to_push: Array.from(this.selectedDashProductsToPushToLoyverse),
      matched_categories: Array.from(this.selectedLoyverseMatchedCategories).map((dashId) => {
        const match = this.loyversePreview!.categories.matched.find((m) => m.dashboard_category.id === dashId)!;
        return { dashboard_category_id: dashId, loyverse_category_id: match.loyverse_category.id };
      }),
      loyverse_categories_to_import: Array.from(this.selectedLoyverseCategoriesToImport),
      dashboard_categories_to_push: Array.from(this.selectedDashCategoriesToPushToLoyverse),
      itemsToIgnore: Array.from(this.lsPendingIgnore).map(parseLsIgnoreKey),
      itemsToUnignore: Array.from(this.lsPendingUnignore).map(parseLsIgnoreKey),
    };

    this.loyverseSyncStep = 'syncing';
    this.loyverseSyncing = true;
    this.loyverseSyncService.executeSync(options).subscribe({
      next: (data) => {
        this.loyverseSyncResults = data.results;
        this.loyverseSyncStep = 'results';
        this.loyverseSyncing = false;
        if (data.ignoreError) {
          this.notificationService.showError(data.ignoreError);
        }
      },
      error: (err) => {
        this.loyverseSyncing = false;
        // If the API returned partial results alongside the 429, show them in the
        // results view so the user can see what succeeded before the rate limit hit.
        if (err?.status === 429 && err?.error?.results) {
          this.loyverseSyncResults = {
            ...err.error.results,
            rate_limited: true,
            retry_after: err.error.retry_after,
          };
          this.loyverseSyncStep = 'results';
        } else {
          this.loyverseSyncStep = 'preview';
          this.notificationService.showError(err?.error?.error ?? 'Loyverse sync failed. Please try again.');
        }
      },
    });
  }

  hasAnyLoyverseSyncWork(preview: LoyverseSyncPreview): boolean {
    return (
      preview.products.matched.length > 0 ||
      preview.products.only_on_loyverse.length > 0 ||
      preview.products.only_on_dashboard.length > 0 ||
      preview.categories.matched.length > 0 ||
      preview.categories.only_on_loyverse.length > 0 ||
      preview.categories.only_on_dashboard.length > 0
    );
  }

  hasAnyLoyverseSyncableWork(preview: LoyverseSyncPreview): boolean {
    // When the ignored-items toggle is on, the user is explicitly managing the ignore list — always show the grid.
    if (this.lsShowIgnoredItems) return true;
    return (
      preview.products.matched.some((m) => !this.isMatchInSync(m.field_summary)) ||
      preview.categories.matched.some((m) => !this.isMatchInSync(m.field_summary)) ||
      preview.products.only_on_loyverse.some((p) => !(p as any).is_ignored) ||
      preview.categories.only_on_loyverse.some((c) => !(c as any).is_ignored) ||
      preview.products.only_on_dashboard.some((p) => !(p as any).is_ignored) ||
      preview.categories.only_on_dashboard.some((c) => !(c as any).is_ignored)
    );
  }

  get loyverseSyncResultsTotal(): number {
    if (!this.loyverseSyncResults) return 0;
    return (
      this.loyverseSyncResults.products_synced +
      this.loyverseSyncResults.products_imported +
      this.loyverseSyncResults.products_pushed +
      this.loyverseSyncResults.categories_synced +
      this.loyverseSyncResults.categories_imported +
      this.loyverseSyncResults.categories_pushed
    );
  }

  // -------------------------------------------------------------------------
  // Lazada
  // -------------------------------------------------------------------------

  get lazadaConnected(): boolean {
    return !!(this.brandSettings?.lazada_enabled && this.brandSettings?.lazada_connected);
  }

  private loadLazadaWebhookStatus(): void {
    this.lazadaSyncService.getWebhookStatus().subscribe({
      next: (data) => { this.lazadaWebhookStatus = data; },
      error: () => {},
    });
  }

  /** Already linked with nothing to change, so there is no work to select. */
  isLazadaMatchDone(m: LazadaMatchedProductPair): boolean {
    return m.is_linked && this.isMatchInSync(m.field_summary);
  }

  get lazadaSelectionCount(): number {
    return this.selectedLazadaMatchedProducts.size + this.selectedDashProductsToPushToLazada.size;
  }

  openLazadaSyncModal(): void {
    this.lazadaSyncStep = 'preview';
    this.lazadaPreview = null;
    this.lazadaSyncResults = null;
    this.selectedLazadaMatchedProducts.clear();
    this.selectedDashProductsToPushToLazada.clear();
    this.showLazadaSyncModal = true;
    this.loadLazadaPreview();
  }

  closeLazadaSyncModal(): void {
    this.showLazadaSyncModal = false;
  }

  private loadLazadaPreview(): void {
    this.loadingLazadaPreview = true;
    this.lazadaSyncService.getSyncPreview().subscribe({
      next: (data) => {
        this.lazadaPreview = data;
        this.loadingLazadaPreview = false;
        // Name matches are guesses and new listings go public, so both are opt-in.
        data.products.matched
          .filter((m) => m.match_type !== 'name' && !this.isLazadaMatchDone(m))
          .forEach((m) => this.selectedLazadaMatchedProducts.add(m.dashboard_product.id));
      },
      error: (err) => {
        this.loadingLazadaPreview = false;
        this.closeLazadaSyncModal();
        this.notificationService.showError(err?.error?.error ?? 'Failed to load Lazada sync preview.');
      },
    });
  }

  toggleLazadaMatchedProduct(dashId: number): void {
    if (this.selectedLazadaMatchedProducts.has(dashId)) this.selectedLazadaMatchedProducts.delete(dashId);
    else this.selectedLazadaMatchedProducts.add(dashId);
  }

  toggleLazadaDashProduct(dashId: number): void {
    if (this.selectedDashProductsToPushToLazada.has(dashId)) this.selectedDashProductsToPushToLazada.delete(dashId);
    else this.selectedDashProductsToPushToLazada.add(dashId);
  }

  executeLazadaSync(): void {
    if (!this.lazadaPreview) return;
    this.lazadaSyncing = true;
    this.lazadaSyncStep = 'syncing';

    const matchedProducts = this.lazadaPreview.products.matched
      .filter((m) => this.selectedLazadaMatchedProducts.has(m.dashboard_product.id))
      .map((m) => ({ dashboard_product_id: m.dashboard_product.id, lazada_item_id: m.lazada_item.item_id }));

    const dashProductsToPush = Array.from(this.selectedDashProductsToPushToLazada);

    this.lazadaSyncService.executeSync({
      matched_products: matchedProducts,
      dashboard_products_to_push: dashProductsToPush,
    }).subscribe({
      next: (data) => {
        this.lazadaSyncResults = data.results;
        this.lazadaSyncStep = 'results';
        this.lazadaSyncing = false;
      },
      error: (err) => {
        this.lazadaSyncing = false;
        this.lazadaSyncStep = 'preview';
        this.notificationService.showError(err?.error?.error ?? 'Lazada sync failed. Please try again.');
      },
    });
  }
}
