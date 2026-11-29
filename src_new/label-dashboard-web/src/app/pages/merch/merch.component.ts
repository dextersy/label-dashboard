import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, Router } from '@angular/router';
import { ProductListTabComponent } from './components/product-list-tab.component';
import { ProductDetailTabComponent } from './components/product-detail-tab.component';
import { ProductGalleryTabComponent } from './components/product-gallery-tab.component';
import { ProductSalesTabComponent } from './components/product-sales-tab.component';
import { ProductInventoryTabComponent } from './components/product-inventory-tab.component';
import { ProductVariantsTabComponent } from './components/product-variants-tab.component';
import { InPageNavComponent, InPageNavTab } from '../../components/shared/in-page-nav/in-page-nav.component';
import { BreadcrumbComponent } from '../../shared/breadcrumb/breadcrumb.component';

@Component({
  selector: 'app-merch',
  standalone: true,
  imports: [CommonModule, ProductListTabComponent, ProductDetailTabComponent, ProductGalleryTabComponent, ProductSalesTabComponent, ProductInventoryTabComponent, ProductVariantsTabComponent, InPageNavComponent, BreadcrumbComponent],
  templateUrl: './merch.component.html',
})
export class MerchComponent implements OnInit {
  activeTab: string = 'products';
  productId: number | null = null;

  productNavTabs: InPageNavTab[] = [
    { id: 'product-detail', label: 'Details', icon: 'info' },
    { id: 'product-gallery', label: 'Gallery', icon: 'images' },
    { id: 'product-variants', label: 'Variants', icon: 'layers' },
    { id: 'product-inventory', label: 'Inventory', icon: 'package' },
  ];

  constructor(private route: ActivatedRoute, private router: Router) {}

  ngOnInit(): void {
    this.route.data.subscribe(data => {
      this.activeTab = data['tab'] || 'products';
    });
    this.route.params.subscribe(params => {
      if (params['id']) {
        this.productId = parseInt(params['id'] as string, 10);
      }
    });
  }

  get isProductView(): boolean {
    return this.activeTab === 'product-detail' || this.activeTab === 'product-gallery' || this.activeTab === 'product-sales' || this.activeTab === 'product-inventory' || this.activeTab === 'product-variants';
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
    }
  }
}
