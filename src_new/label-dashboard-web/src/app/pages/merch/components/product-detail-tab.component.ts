import { Component, OnInit, OnDestroy, Input, SecurityContext } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { ProductService } from '../../../services/product.service';
import { Product, ProductArtistSplit, ProductCategory } from '../../../models/product.model';
import { IconComponent } from '../../../components/shared/icon/icon.component';
import { AuthService } from '../../../services/auth.service';
import { PlanLimitService } from '../../../services/plan-limit.service';
import { forkJoin, Subscription } from 'rxjs';

@Component({
  selector: 'app-product-detail-tab',
  standalone: true,
  imports: [CommonModule, RouterModule, FormsModule, IconComponent],
  templateUrl: './product-detail-tab.component.html',
  styleUrl: './product-detail-tab.component.scss',
})
export class ProductDetailTabComponent implements OnInit, OnDestroy {
  @Input() initialProduct: Product | null = null;
  @Input() locked = false;

  product: Product | null = null;
  splits: ProductArtistSplit[] = [];
  categories: ProductCategory[] = [];
  loading = true;
  isAdmin = false;

  private routeSub?: Subscription;

  constructor(
    private route: ActivatedRoute,
    private productService: ProductService,
    private router: Router,
    private authService: AuthService,
    private sanitizer: DomSanitizer,
    public planLimitService: PlanLimitService,
  ) {}

  sanitizeHtml(content: string | null | undefined): SafeHtml | string {
    if (!content) return '';
    return this.sanitizer.sanitize(SecurityContext.HTML, content) || '';
  }

  private static readonly AVATAR_COLORS = ['#6366f1','#8b5cf6','#ec4899','#f59e0b','#10b981','#3b82f6','#14b8a6','#f97316'];

  getAvatarColor(name: string): string {
    if (!name) return '#9ca3af';
    let hash = 0;
    for (let i = 0; i < name.length; i++) hash = name.charCodeAt(i) + ((hash << 5) - hash);
    return ProductDetailTabComponent.AVATAR_COLORS[Math.abs(hash) % 8];
  }

  getInitials(name: string): string {
    if (!name) return '?';
    const parts = name.trim().split(/\s+/);
    return parts.length >= 2 ? (parts[0][0] + parts[parts.length - 1][0]).toUpperCase() : name.slice(0, 2).toUpperCase();
  }

  get primaryImagePath(): string | null {
    const images = this.product?.images;
    if (!images?.length) return null;
    return (images.find(i => i.is_primary) ?? images[0]).path;
  }

  get totalSplitPercentage(): number {
    return this.splits.reduce((sum, s) => sum + s.merch_royalty_percentage * 100, 0);
  }

  ngOnInit(): void {
    this.isAdmin = this.authService.isAdmin();
    this.routeSub = this.route.params.subscribe(params => {
      const paramId = params['id'];
      if (!paramId) return;
      const pid = parseInt(paramId as string, 10);
      this.loading = true;
      if (this.initialProduct && this.initialProduct.id === pid) {
        // Product data already loaded by parent — only fetch splits
        this.product = this.initialProduct;
        this.categories = this.initialProduct.categories || [];
        this.productService.getProductArtists(pid).subscribe({
          next: (splits) => { this.splits = splits; this.loading = false; },
          error: () => { this.loading = false; },
        });
      } else {
        forkJoin({
          product: this.productService.getProduct(pid),
          splits: this.productService.getProductArtists(pid),
        }).subscribe({
          next: ({ product, splits }) => {
            this.product = product;
            this.splits = splits;
            this.categories = product.categories || [];
            this.loading = false;
          },
          error: () => { this.loading = false; },
        });
      }
    });
  }

  ngOnDestroy(): void {
    this.routeSub?.unsubscribe();
  }
}
