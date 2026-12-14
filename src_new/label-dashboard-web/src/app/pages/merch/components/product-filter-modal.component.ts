import { Component, EventEmitter, Input, OnChanges, Output, SimpleChanges } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { ProductService } from '../../../services/product.service';
import { Product } from '../../../models/product.model';
import { ProductInventorySummary, ProductVariantInventory } from '../../../models/location.model';
import { IconComponent } from '../../../components/shared/icon/icon.component';

@Component({
  selector: 'app-product-filter-modal',
  standalone: true,
  imports: [CommonModule, FormsModule, IconComponent],
  templateUrl: './product-filter-modal.component.html',
})
export class ProductFilterModalComponent implements OnChanges {
  @Input() show = false;
  @Input() title = 'Products';
  @Input() locationId?: number;
  @Input() categoryId?: number;
  @Output() close = new EventEmitter<void>();

  products: Product[] = [];
  loading = false;
  currentPage = 1;
  totalCount = 0;
  totalPages = 0;
  readonly perPage = 20;
  searchQuery = '';
  searchInput = '';
  searchDebounce: any;

  expandedIds = new Set<number>();
  variantInventory = new Map<number, ProductInventorySummary>();
  loadingVariants = new Set<number>();

  constructor(
    private productService: ProductService,
    private router: Router,
  ) {}

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['show'] && this.show) {
      this.currentPage = 1;
      this.searchQuery = '';
      this.searchInput = '';
      this.expandedIds.clear();
      this.variantInventory.clear();
      this.loadProducts();
    }
  }

  loadProducts(): void {
    this.loading = true;
    const params: any = { page: this.currentPage, limit: this.perPage };
    if (this.searchQuery) params['search'] = this.searchQuery;
    if (this.locationId) params['location_id'] = this.locationId;
    if (this.categoryId) params['category_id'] = this.categoryId;

    this.productService.getProducts(params).subscribe({
      next: (res) => {
        this.products = res.products;
        this.totalCount = res.total;
        this.totalPages = Math.ceil(res.total / this.perPage);
        this.loading = false;
      },
      error: () => { this.loading = false; },
    });
  }

  onSearchInput(value: string): void {
    this.searchInput = value;
    clearTimeout(this.searchDebounce);
    this.searchDebounce = setTimeout(() => {
      this.searchQuery = value.trim();
      this.currentPage = 1;
      this.loadProducts();
    }, 350);
  }

  goToPage(page: number): void {
    if (page < 1 || page > this.totalPages) return;
    this.currentPage = page;
    this.loadProducts();
  }

  toggleExpand(product: Product, event: MouseEvent): void {
    event.stopPropagation();
    if (this.expandedIds.has(product.id)) {
      this.expandedIds.delete(product.id);
      return;
    }
    this.expandedIds.add(product.id);
    if (!this.variantInventory.has(product.id)) {
      this.loadingVariants.add(product.id);
      this.productService.getProductInventory(product.id).subscribe({
        next: (inv) => {
          this.variantInventory.set(product.id, inv);
          this.loadingVariants.delete(product.id);
        },
        error: () => { this.loadingVariants.delete(product.id); },
      });
    }
  }

  navigateToProduct(product: Product): void {
    this.close.emit();
    this.router.navigate(['/merch/products', product.id]);
  }

  variantLabel(vi: ProductVariantInventory): string {
    const vals = vi.variant.attributeValues;
    if (vals?.length) return vals.map((v: any) => v.value).join(' / ');
    return vi.variant.sku || `Variant ${vi.variant.id}`;
  }

  variantStockCount(vi: ProductVariantInventory): number {
    if (this.locationId) {
      const loc = vi.locations.find(l => l.location.id === this.locationId);
      return loc?.quantity ?? 0;
    }
    return vi.total_quantity;
  }

  get showingFrom(): number { return (this.currentPage - 1) * this.perPage + 1; }
  get showingTo(): number { return Math.min(this.currentPage * this.perPage, this.totalCount); }
  get pageNumbers(): number[] {
    const pages: number[] = [];
    const start = Math.max(1, this.currentPage - 2);
    const end = Math.min(this.totalPages, this.currentPage + 2);
    for (let i = start; i <= end; i++) pages.push(i);
    return pages;
  }

  onBackdropClick(event: MouseEvent): void {
    if (event.target === event.currentTarget) this.close.emit();
  }

  getPrimaryImagePath(product: Product): string | null {
    const imgs = product.images;
    if (!imgs?.length) return null;
    return (imgs.find(i => i.is_primary) ?? imgs[0]).path;
  }
}
