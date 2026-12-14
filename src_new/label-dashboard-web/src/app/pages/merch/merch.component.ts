import { Component, OnInit, OnDestroy, ElementRef, HostListener, ViewChild, NgZone } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { ProductListTabComponent } from './components/product-list-tab.component';
import { ProductDetailTabComponent } from './components/product-detail-tab.component';
import { ProductGalleryTabComponent } from './components/product-gallery-tab.component';
import { ProductSalesTabComponent } from './components/product-sales-tab.component';
import { ProductInventoryTabComponent } from './components/product-inventory-tab.component';
import { ProductVariantsTabComponent } from './components/product-variants-tab.component';
import { ProductIntegrationsTabComponent } from './components/product-integrations-tab.component';
import { InPageNavComponent, InPageNavTab } from '../../components/shared/in-page-nav/in-page-nav.component';
import { BreadcrumbComponent } from '../../shared/breadcrumb/breadcrumb.component';
import { IconComponent } from '../../components/shared/icon/icon.component';
import { AuthService } from '../../services/auth.service';
import { ProductService } from '../../services/product.service';
import { Product, ProductImage } from '../../models/product.model';

@Component({
  selector: 'app-merch',
  standalone: true,
  imports: [CommonModule, FormsModule, ProductListTabComponent, ProductDetailTabComponent, ProductGalleryTabComponent, ProductSalesTabComponent, ProductInventoryTabComponent, ProductVariantsTabComponent, ProductIntegrationsTabComponent, InPageNavComponent, BreadcrumbComponent, IconComponent],
  templateUrl: './merch.component.html',
  styleUrl: './merch.component.scss',
})
export class MerchComponent implements OnInit, OnDestroy {
  @ViewChild('switcherContainer') switcherContainerRef!: ElementRef<HTMLElement>;
  @ViewChild('switcherVideo') switcherVideoRef!: ElementRef<HTMLVideoElement>;

  activeTab: string = 'products';
  productId: number | null = null;
  isAdmin = false;
  currentProduct: Product | null = null;
  loadingProduct = false;

  // Switcher state
  switcherOpen = false;
  switcherQuery = '';
  switcherProducts: Product[] = [];
  switcherLoading = false;
  switcherScannerActive = false;
  switcherScannerError: string | null = null;

  private switcherSearchTimeout: any;
  private switcherStream: MediaStream | null = null;
  private switcherAnimFrame: number | null = null;

  get productNavTabs(): InPageNavTab[] {
    const tabs: InPageNavTab[] = [
      { id: 'product-detail', label: 'Details', icon: 'info' },
      { id: 'product-gallery', label: 'Gallery', icon: 'images' },
      { id: 'product-variants', label: 'Variants', icon: 'layers' },
      { id: 'product-inventory', label: 'Inventory', icon: 'package' },
    ];
    if (this.isAdmin) {
      tabs.push({ id: 'product-integrations', label: 'Channels', icon: 'link' });
    }
    return tabs;
  }

  constructor(
    private route: ActivatedRoute,
    private router: Router,
    private authService: AuthService,
    private productService: ProductService,
    private ngZone: NgZone,
  ) {}

  ngOnInit(): void {
    this.isAdmin = this.authService.isAdmin();
    this.route.data.subscribe(data => {
      this.activeTab = data['tab'] || 'products';
    });
    this.route.params.subscribe(params => {
      if (params['id']) {
        const newId = parseInt(params['id'] as string, 10);
        if (newId !== this.productId) {
          this.productId = newId;
          this.loadProductHeader();
        } else {
          this.productId = newId;
        }
      } else {
        this.productId = null;
        this.currentProduct = null;
      }
      this.closeSwitcher();
    });
  }

  ngOnDestroy(): void {
    if (this.switcherSearchTimeout) clearTimeout(this.switcherSearchTimeout);
    this.stopSwitcherScanner();
  }

  get isProductView(): boolean {
    return this.activeTab?.startsWith('product-') ?? false;
  }

  loadProductHeader(): void {
    if (!this.productId) return;
    this.loadingProduct = true;
    this.productService.getProduct(this.productId).subscribe({
      next: (p) => { this.currentProduct = p; this.loadingProduct = false; },
      error: () => { this.loadingProduct = false; },
    });
  }

  get productFirstImage(): string | null {
    const images = this.currentProduct?.images;
    if (!images?.length) return null;
    return (images.find(i => i.is_primary) ?? images[0]).path;
  }

  onGalleryImagesChanged(images: ProductImage[]): void {
    if (this.currentProduct) {
      this.currentProduct = { ...this.currentProduct, images };
    }
  }

  onProductTabChange(tabId: string): void {
    if (!this.productId) return;
    if (tabId === 'product-detail') {
      this.router.navigate(['/merch/products', this.productId]);
    } else if (tabId === 'product-gallery') {
      this.router.navigate(['/merch/products', this.productId, 'gallery']);
    } else if (tabId === 'product-variants') {
      this.router.navigate(['/merch/products', this.productId, 'variants']);
    } else if (tabId === 'product-inventory') {
      this.router.navigate(['/merch/products', this.productId, 'inventory']);
    } else if (tabId === 'product-integrations') {
      this.router.navigate(['/merch/products', this.productId, 'integrations']);
    }
  }

  // ─── Switcher ───────────────────────────────────────────────────────────────

  toggleSwitcher(event: Event): void {
    event.stopPropagation();
    if (this.switcherOpen) {
      this.closeSwitcher();
    } else {
      this.openSwitcher();
    }
  }

  openSwitcher(): void {
    this.switcherOpen = true;
    this.switcherQuery = '';
    this.loadSwitcherProducts();
  }

  closeSwitcher(): void {
    this.switcherOpen = false;
    this.stopSwitcherScanner();
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    if (!this.switcherOpen) return;
    const container = this.switcherContainerRef?.nativeElement;
    if (container && !container.contains(event.target as Node)) {
      this.closeSwitcher();
    }
  }

  loadSwitcherProducts(): void {
    this.switcherLoading = true;
    const params: any = { page: 1, limit: 30 };
    if (this.switcherQuery.trim()) params['search'] = this.switcherQuery.trim();
    this.productService.getProducts(params).subscribe({
      next: (res) => { this.switcherProducts = res.products; this.switcherLoading = false; },
      error: () => { this.switcherLoading = false; },
    });
  }

  onSwitcherSearchInput(value: string): void {
    this.switcherQuery = value;
    if (this.switcherSearchTimeout) clearTimeout(this.switcherSearchTimeout);
    this.switcherSearchTimeout = setTimeout(() => {
      this.trySwitcherExactMatch(value.trim());
    }, 300);
  }

  private trySwitcherExactMatch(value: string): void {
    if (!value) {
      this.loadSwitcherProducts();
      return;
    }
    this.productService.getProducts({ barcode: value, page: 1, limit: 2 }).subscribe({
      next: (res) => {
        if (res.products.length === 1) {
          this.switchToProduct(res.products[0].id);
        } else {
          this.loadSwitcherProducts();
        }
      },
      error: () => this.loadSwitcherProducts(),
    });
  }

  switchToProduct(id: number): void {
    this.closeSwitcher();
    this.router.navigate(['/merch/products', id]);
  }

  // ─── Switcher barcode scanner ────────────────────────────────────────────────

  async openSwitcherScanner(): Promise<void> {
    this.switcherScannerError = null;
    if (!('BarcodeDetector' in window)) {
      this.switcherScannerError = 'Barcode scanning is not supported in this browser.';
      this.switcherScannerActive = true;
      return;
    }
    try {
      this.switcherStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      this.switcherScannerActive = true;
      setTimeout(() => this.runSwitcherScanner(), 100);
    } catch {
      this.switcherScannerError = 'Could not access camera. Check permissions.';
      this.switcherScannerActive = true;
    }
  }

  private async runSwitcherScanner(): Promise<void> {
    const video = this.switcherVideoRef?.nativeElement;
    if (!video || !this.switcherStream) return;
    video.srcObject = this.switcherStream;
    await video.play();

    const detector = new (window as any).BarcodeDetector({
      formats: ['ean_13', 'ean_8', 'code_128', 'code_39', 'upc_a', 'upc_e', 'qr_code'],
    });

    const scan = async () => {
      if (!this.switcherScannerActive) return;
      try {
        const barcodes = await detector.detect(video);
        if (barcodes?.length) {
          const scannedValue: string = barcodes[0].rawValue;
          this.stopSwitcherScanner();
          this.ngZone.run(() => {
            this.switcherQuery = scannedValue;
            this.trySwitcherExactMatch(scannedValue);
          });
          return;
        }
      } catch { /* ignore frame errors */ }
      this.switcherAnimFrame = requestAnimationFrame(scan);
    };
    this.switcherAnimFrame = requestAnimationFrame(scan);
  }

  stopSwitcherScanner(): void {
    this.switcherScannerActive = false;
    if (this.switcherAnimFrame != null) {
      cancelAnimationFrame(this.switcherAnimFrame);
      this.switcherAnimFrame = null;
    }
    if (this.switcherStream) {
      this.switcherStream.getTracks().forEach(t => t.stop());
      this.switcherStream = null;
    }
    if (this.switcherVideoRef?.nativeElement) {
      this.switcherVideoRef.nativeElement.srcObject = null;
    }
  }
}
