import { Component, OnInit, OnDestroy, ElementRef, HostListener, ViewChild, NgZone } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { ProductService } from '../../../services/product.service';
import { Product, ProductCategory, ProductImage } from '../../../models/product.model';
import { PaginatedTableComponent, TableColumn, TableAction, HeaderAction, PaginationInfo } from '../../../components/shared/paginated-table/paginated-table.component';
import { IconComponent } from '../../../components/shared/icon/icon.component';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { ConfirmationService } from '../../../services/confirmation.service';
import { NotificationService } from '../../../services/notification.service';
import { AuthService } from '../../../services/auth.service';
import { WoocommerceSyncService } from '../../../services/woocommerce-sync.service';
import { LoyverseSyncService } from '../../../services/loyverse-sync.service';
import { LazadaSyncService } from '../../../services/lazada-sync.service';
import { firstValueFrom } from 'rxjs';
import { AdminService } from '../../../services/admin.service';
import { PlanLimitService } from '../../../services/plan-limit.service';
import { escapeHtml } from '../../../utils/escape-html';

const VISIBLE_CHIP_COUNT = 4;

@Component({
  selector: 'app-product-list-tab',
  standalone: true,
  imports: [CommonModule, FormsModule, PaginatedTableComponent, IconComponent],
  templateUrl: './product-list-tab.component.html',
  styleUrl: './product-list-tab.component.scss',
})
export class ProductListTabComponent implements OnInit, OnDestroy {
  @ViewChild('categoryMoreWrap') categoryMoreWrap!: ElementRef<HTMLElement>;
  @ViewChild('scannerVideo') scannerVideoRef!: ElementRef<HTMLVideoElement>;

  products: Product[] = [];
  loading = true;
  currentPage = 1;
  searchQuery = '';
  selectedCategoryIds: number[] = [];

  categories: ProductCategory[] = [];
  showCategoryDropdown = false;
  scannerActive = false;
  scannerError: string | null = null;

  private searchTimeout: any;
  private scannerStream: MediaStream | null = null;
  private scannerAnimFrame: number | null = null;

  pagination: PaginationInfo = {
    current_page: 1,
    total_pages: 0,
    total_count: 0,
    per_page: 25,
    has_next: false,
    has_prev: false
  };

  columns: TableColumn[] = [
    {
      key: 'name',
      label: 'Product',
      sortable: true,
      cardHeader: true,
      minWidth: '200px',
      formatter: (item: Product) => {
        const imgs = item.images;
        const img = imgs?.length ? (imgs.find((i: any) => i.is_primary) ?? imgs[0])?.path : undefined;
        const imgFilter = item.locked ? 'filter:grayscale(1);opacity:0.5;' : '';
        const imgHtml = img
          ? `<img src="${escapeHtml(img)}" alt="" style="width:40px;height:40px;object-fit:cover;border-radius:6px;flex-shrink:0;${imgFilter}">`
          : `<div style="width:40px;height:40px;border-radius:6px;background:#f3f4f6;flex-shrink:0;${imgFilter}"></div>`;
        const skuHtml = item.sku
          ? `<div style="font-size:11px;color:#9ca3af;margin-top:1px;font-family:monospace;">${escapeHtml(item.sku)}</div>`
          : '';
        const wooHtml = item.woocommerce_id
          ? `<span class="woo-badge" style="margin-left:6px;" title="Synced to WooCommerce">✓ WC</span>`
          : '';
        const loyHtml = item.loyverse_id
          ? `<span class="loy-badge" style="margin-left:6px;" title="Synced to Loyverse">✓ LV</span>`
          : '';
        const locked = !!item.locked;
        const lockHtml = locked
          ? `<span title="This product is locked — your plan limit has been reached" style="margin-left:5px;cursor:default;display:inline-flex;align-items:center;vertical-align:middle;color:#d97706;">
              <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                <rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect>
                <path d="M7 11V7a5 5 0 0 1 10 0v4"></path>
              </svg>
            </span>`
          : '';
        const nameStyle = locked ? 'font-weight:600;color:#9ca3af;font-style:italic;' : 'font-weight:600;color:#111827;';
        const chipStyle = locked ? 'margin-left:6px;filter:grayscale(1);opacity:0.5;' : 'margin-left:6px;';
        const lockedChipsHtml = item.categories?.length
          ? item.categories.map(c => `<span class="category-chip" style="${chipStyle}">${escapeHtml(c.name)}</span>`).join('')
          : '';
        return this.sanitizer.bypassSecurityTrustHtml(
          `<div style="display:flex;align-items:center;gap:10px;">
            ${imgHtml}
            <div style="min-width:0;">
              <div style="display:flex;align-items:center;flex-wrap:wrap;gap:0;">
                <span style="${nameStyle}">${escapeHtml(item.name)}</span>${lockedChipsHtml}${locked ? '' : wooHtml}${locked ? '' : loyHtml}${lockHtml}
              </div>
              ${skuHtml}
            </div>
          </div>`
        );
      },
      renderHtml: true,
    },
    {
      key: 'linked_to',
      label: 'Linked To',
      renderHtml: true,
      formatter: (item: Product) => {
        const thumbUrl = item.release?.cover_art || item.artist?.profile_photo || null;
        const thumbHtml = thumbUrl
          ? `<img src="${escapeHtml(thumbUrl)}" alt="" style="width:28px;height:28px;object-fit:cover;border-radius:4px;flex-shrink:0;">`
          : '';
        const parts: string[] = [];
        if (item.release?.title) parts.push(escapeHtml(item.release.title));
        if (item.artist?.name) parts.push(escapeHtml(item.artist.name));
        if (!parts.length) return '—';
        return this.sanitizer.bypassSecurityTrustHtml(
          `<div style="display:flex;align-items:center;gap:8px;">
            ${thumbHtml}
            <span>${parts.map(escapeHtml).join(' · ')}</span>
          </div>`
        );
      }
    },
    {
      key: 'price',
      label: 'Price',
      align: 'right',
      formatter: (item: Product) => item.price != null ? `₱${item.price.toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2})}` : '—'
    },
    {
      key: 'status',
      label: 'Status',
      formatter: (item: Product) => {
        if (item.locked) return `<span class="status-badge status-warning">Locked</span>`;
        if (item.status === 'active') return `<span class="status-badge status-success">Active</span>`;
        if (item.status === 'archived') return `<span class="status-badge status-danger">Deleted</span>`;
        return `<span class="status-badge status-secondary">Inactive</span>`;
      },
      renderHtml: true,
    }
  ];

  actions: TableAction[] = [];
  headerActions: HeaderAction[] = [];
  isAdmin = false;

  rowClassGetter = (item: Product): string => item.locked ? 'product-row--locked' : '';

  // Sync-delete modal state
  showSyncDeleteModal = false;
  syncDeleteProduct: Product | null = null;
  deleteFromWoocommerce = false;
  deleteFromLoyverse = false;
  deleteFromLazada = false;
  syncDeleteLoading = false;

  constructor(
    private productService: ProductService,
    public router: Router,
    private sanitizer: DomSanitizer,
    private confirmationService: ConfirmationService,
    private notificationService: NotificationService,
    private authService: AuthService,
    private woocommerceSyncService: WoocommerceSyncService,
    private loyverseSyncService: LoyverseSyncService,
    private lazadaSyncService: LazadaSyncService,
    private ngZone: NgZone,
    private planLimitService: PlanLimitService,
    private adminService: AdminService,
  ) {}

  ngOnInit(): void {
    this.isAdmin = this.authService.isAdmin();
    this.actions = this.isAdmin ? [
      {
        icon: 'eye',
        label: 'View',
        handler: (item: Product) => this.router.navigate(['/merch/products', item.id]),
        primary: true,
      },
      {
        icon: 'pencil',
        label: 'Edit',
        handler: (item: Product) => this.router.navigate(['/merch/products', item.id, 'edit']),
        hidden: (item: Product) => !!item.locked,
      },
      {
        icon: 'coins',
        label: 'Add Earning',
        handler: (item: Product) => this.router.navigate(['/merch/sales'], { queryParams: { add: 'earning', product_id: item.id } }),
        hidden: (item: Product) => !!item.locked,
      },
      {
        icon: 'receipt',
        label: 'Add Expense',
        handler: (item: Product) => this.router.navigate(['/merch/sales'], { queryParams: { add: 'expense', product_id: item.id } }),
        hidden: (item: Product) => !!item.locked,
      },
      {
        icon: 'trash',
        label: 'Delete',
        type: 'danger',
        handler: (item: Product) => this.deleteProduct(item),
        hidden: (item: Product) => item.status === 'archived',
      }
    ] : [
      {
        icon: 'eye',
        label: 'View',
        handler: (item: Product) => this.router.navigate(['/merch/products', item.id]),
        primary: true,
      }
    ];
    this.headerActions = this.isAdmin ? [
      {
        icon: 'plus',
        label: 'New Product',
        type: 'primary',
        handler: () => this.addProduct(),
      }
    ] : [];

    this.productService.getCategories().subscribe({
      next: (cats) => { this.categories = cats; },
    });

    this.loadProducts();
  }

  ngOnDestroy(): void {
    if (this.searchTimeout) clearTimeout(this.searchTimeout);
    this.stopBarcodeScanner();
  }

  get visibleCategories(): ProductCategory[] {
    return this.categories.slice(0, VISIBLE_CHIP_COUNT);
  }

  get hiddenCategories(): ProductCategory[] {
    return this.categories.slice(VISIBLE_CHIP_COUNT);
  }

  get hiddenCategorySelectedCount(): number {
    return this.hiddenCategories.filter(c => this.selectedCategoryIds.includes(c.id)).length;
  }

  isCategorySelected(id: number): boolean {
    return this.selectedCategoryIds.includes(id);
  }

  toggleCategory(id: number): void {
    if (this.selectedCategoryIds.includes(id)) {
      this.selectedCategoryIds = this.selectedCategoryIds.filter(c => c !== id);
    } else {
      this.selectedCategoryIds = [...this.selectedCategoryIds, id];
    }
    this.currentPage = 1;
    this.loadProducts();
  }

  clearCategoryFilter(): void {
    this.selectedCategoryIds = [];
    this.currentPage = 1;
    this.loadProducts();
  }

  toggleCategoryDropdown(): void {
    this.showCategoryDropdown = !this.showCategoryDropdown;
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    if (this.showCategoryDropdown) {
      const wrap = this.categoryMoreWrap?.nativeElement;
      if (wrap && !wrap.contains(event.target as Node)) {
        this.showCategoryDropdown = false;
      }
    }
  }

  onSearchInput(value: string): void {
    this.searchQuery = value;
    if (this.searchTimeout) clearTimeout(this.searchTimeout);
    this.searchTimeout = setTimeout(() => {
      this.currentPage = 1;
      this.tryExactMatchThenSearch(value.trim());
    }, 400);
  }

  private tryExactMatchThenSearch(value: string): void {
    if (!value) {
      this.loadProducts();
      return;
    }
    // Check if the value is an exact SKU or barcode match — if so, navigate directly
    this.productService.getProducts({ barcode: value, page: 1, limit: 2 }).subscribe({
      next: (res) => {
        if (res.products.length === 1) {
          this.router.navigate(['/merch/products', res.products[0].id]);
        } else {
          this.loadProducts();
        }
      },
      error: () => this.loadProducts(),
    });
  }

  async openBarcodeScanner(): Promise<void> {
    this.scannerError = null;
    if (!('BarcodeDetector' in window)) {
      this.scannerError = 'Barcode scanning is not supported in this browser.';
      this.scannerActive = true;
      return;
    }
    try {
      this.scannerStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      this.scannerActive = true;
      setTimeout(() => this.runBarcodeScanner(), 100);
    } catch {
      this.scannerError = 'Could not access the camera. Please check permissions.';
      this.scannerActive = true;
    }
  }

  private async runBarcodeScanner(): Promise<void> {
    const video = this.scannerVideoRef?.nativeElement;
    if (!video || !this.scannerStream) return;
    video.srcObject = this.scannerStream;
    await video.play();

    const detector = new (window as any).BarcodeDetector({
      formats: ['ean_13', 'ean_8', 'code_128', 'code_39', 'upc_a', 'upc_e', 'qr_code'],
    });

    const scan = async () => {
      if (!this.scannerActive) return;
      try {
        const barcodes = await detector.detect(video);
        if (barcodes?.length) {
          const scannedValue: string = barcodes[0].rawValue;
          this.stopBarcodeScanner();
          this.ngZone.run(() => this.applyScannedBarcode(scannedValue));
          return;
        }
      } catch { /* ignore frame errors */ }
      this.scannerAnimFrame = requestAnimationFrame(scan);
    };
    this.scannerAnimFrame = requestAnimationFrame(scan);
  }

  stopBarcodeScanner(): void {
    this.scannerActive = false;
    if (this.scannerAnimFrame != null) {
      cancelAnimationFrame(this.scannerAnimFrame);
      this.scannerAnimFrame = null;
    }
    if (this.scannerStream) {
      this.scannerStream.getTracks().forEach(t => t.stop());
      this.scannerStream = null;
    }
    if (this.scannerVideoRef?.nativeElement) {
      this.scannerVideoRef.nativeElement.srcObject = null;
    }
  }

  private applyScannedBarcode(value: string): void {
    this.productService.getProducts({ barcode: value, page: 1, limit: 2 }).subscribe({
      next: (res) => {
        if (res.products.length === 1) {
          this.router.navigate(['/merch/products', res.products[0].id]);
        } else {
          this.searchQuery = value;
          this.currentPage = 1;
          this.loadProducts();
        }
      },
      error: () => {
        this.searchQuery = value;
        this.currentPage = 1;
        this.loadProducts();
      },
    });
  }

  loadProducts(): void {
    this.loading = true;
    const params: any = {
      page: this.currentPage,
      limit: 25,
    };
    if (this.searchQuery.trim()) params['search'] = this.searchQuery.trim();
    if (this.selectedCategoryIds.length > 0) params['category_ids'] = this.selectedCategoryIds.join(',');

    this.productService.getProducts(params).subscribe({
      next: (res) => {
        this.products = res.products;
        this.pagination = {
          current_page: this.currentPage,
          total_pages: Math.ceil(res.total / 25),
          total_count: res.total,
          per_page: 25,
          has_next: this.currentPage < Math.ceil(res.total / 25),
          has_prev: this.currentPage > 1,
        };
        this.loading = false;
      },
      error: () => {
        this.loading = false;
      }
    });
  }

  onPageChange(page: number): void {
    this.currentPage = page;
    this.loadProducts();
  }

  async addProduct(): Promise<void> {
    const blocked = await this.planLimitService.checkLimit('merch_products');
    if (!blocked) this.router.navigate(['/merch/products/new']);
  }

  async deleteProduct(product: Product): Promise<void> {
    const isSyncedToWoo = !!product.woocommerce_id;
    const isSyncedToLoyverse = !!product.loyverse_id;
    const isSyncedToLazada = !!product.lazada_id;

    if (isSyncedToWoo || isSyncedToLoyverse || isSyncedToLazada) {
      this.syncDeleteProduct = product;
      this.deleteFromWoocommerce = false;
      this.deleteFromLoyverse = false;
      this.deleteFromLazada = false;
      this.showSyncDeleteModal = true;
      return;
    }

    const confirmed = await this.confirmationService.confirm({
      title: 'Delete Product',
      message: `Delete "${product.name}"?`,
      warning: "This cannot be undone. You won't lose any existing sales data.",
      confirmText: 'Delete',
      cancelText: 'Cancel',
      type: 'danger',
    });
    if (!confirmed) return;
    this.productService.deleteProduct(product.id).subscribe({
      next: () => this.loadProducts()
    });
  }

  cancelSyncDeleteModal(): void {
    this.showSyncDeleteModal = false;
    this.syncDeleteProduct = null;
  }

  async confirmSyncDelete(): Promise<void> {
    if (!this.syncDeleteProduct || this.syncDeleteLoading) return;
    const product = this.syncDeleteProduct;
    this.syncDeleteLoading = true;

    const removed: string[] = [];
    try {
      const deleteWoo = this.deleteFromWoocommerce && !!product.woocommerce_id;
      const deleteLoyverse = this.deleteFromLoyverse && !!product.loyverse_id;
      const deleteLazada = this.deleteFromLazada && !!product.lazada_id;

      // A store listing cannot be restored, so check every selected store before deleting from any
      if (deleteWoo || deleteLoyverse) {
        const settings = await firstValueFrom(this.adminService.getBrandSettings());
        const disconnected = [
          deleteWoo && !settings.woocommerce_enabled ? 'WooCommerce' : '',
          deleteLoyverse && !settings.loyverse_enabled ? 'Loyverse' : '',
        ].filter(Boolean);
        if (disconnected.length > 0) {
          this.notificationService.showError(`${disconnected.join(' and ')} is not connected, so nothing was deleted. Turn off "Delete?" for it to continue.`);
          return;
        }
      }

      if (deleteWoo) {
        await firstValueFrom(this.woocommerceSyncService.disableSync(product.id, true));
        removed.push('WooCommerce');
      }
      if (deleteLoyverse) {
        await firstValueFrom(this.loyverseSyncService.disableSync(product.id, true));
        removed.push('Loyverse');
      }
      if (deleteLazada) {
        await firstValueFrom(this.lazadaSyncService.disableSync(product.id, true));
        removed.push('Lazada');
      }
      await firstValueFrom(this.productService.deleteProduct(product.id));

      this.cancelSyncDeleteModal();
      this.loadProducts();
    } catch (error: any) {
      // The product is kept when a step fails, so the delete can be retried
      const reason = error.error?.error || 'Something went wrong.';
      const alreadyRemoved = removed.length > 0
        ? ` Its ${removed.join(' and ')} listing was already deleted and cannot be restored.`
        : '';
      this.notificationService.showError(`${reason} The product was not deleted.${alreadyRemoved}`);
      if (removed.length > 0) {
        this.syncDeleteProduct = {
          ...product,
          woocommerce_id: removed.includes('WooCommerce') ? null : product.woocommerce_id,
          loyverse_id: removed.includes('Loyverse') ? null : product.loyverse_id,
          lazada_id: removed.includes('Lazada') ? null : product.lazada_id,
        };
        this.productService.invalidateProduct(product.id);
        this.loadProducts();
      }
    } finally {
      this.syncDeleteLoading = false;
    }
  }

  getPrimaryImagePath(images: ProductImage[]): string {
    return (images.find(i => i.is_primary) ?? images[0]).path;
  }

  get syncDeletePlatformNames(): string {
    const names: string[] = [];
    if (this.syncDeleteProduct?.woocommerce_id) names.push('WooCommerce');
    if (this.syncDeleteProduct?.loyverse_id) names.push('Loyverse');
    if (this.syncDeleteProduct?.lazada_id) names.push('Lazada');
    return names.join(' and ');
  }
}
