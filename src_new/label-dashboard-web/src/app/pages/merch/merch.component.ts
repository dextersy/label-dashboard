import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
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
import { AuthService } from '../../services/auth.service';
import { ProductService } from '../../services/product.service';
import { Product } from '../../models/product.model';

@Component({
  selector: 'app-merch',
  standalone: true,
  imports: [CommonModule, ProductListTabComponent, ProductDetailTabComponent, ProductGalleryTabComponent, ProductSalesTabComponent, ProductInventoryTabComponent, ProductVariantsTabComponent, ProductIntegrationsTabComponent, InPageNavComponent, BreadcrumbComponent],
  templateUrl: './merch.component.html',
})
export class MerchComponent implements OnInit {
  activeTab: string = 'products';
  productId: number | null = null;
  isAdmin = false;
  currentProduct: Product | null = null;
  loadingProduct = false;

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
    });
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
    return this.currentProduct?.images?.[0]?.path ?? null;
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
}
