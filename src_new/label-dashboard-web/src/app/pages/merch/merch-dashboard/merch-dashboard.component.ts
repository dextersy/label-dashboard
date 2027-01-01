import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterModule } from '@angular/router';
import { ProductService } from '../../../services/product.service';
import { IconComponent } from '../../../components/shared/icon/icon.component';
import { BreadcrumbComponent } from '../../../shared/breadcrumb/breadcrumb.component';
import { VinylSpinnerComponent } from '../../../components/shared/vinyl-spinner/vinyl-spinner.component';

@Component({
  selector: 'app-merch-dashboard',
  standalone: true,
  imports: [CommonModule, RouterModule, IconComponent, BreadcrumbComponent, VinylSpinnerComponent],
  templateUrl: './merch-dashboard.component.html',
})
export class MerchDashboardComponent implements OnInit {
  data: any = null;
  loading = true;
  error: string | null = null;

  constructor(private productService: ProductService) {}

  ngOnInit(): void {
    this.loadData();
  }

  loadData(): void {
    this.loading = true;
    this.error = null;
    this.productService.getMerchDashboard().subscribe({
      next: (d) => { this.data = d; this.loading = false; },
      error: () => { this.error = 'Failed to load dashboard data.'; this.loading = false; },
    });
  }

  formatCurrency(amount: number): string {
    return new Intl.NumberFormat('en-PH', {
      style: 'currency',
      currency: 'PHP',
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    }).format(amount || 0);
  }

  formatShort(amount: number): string {
    const v = amount || 0;
    if (v >= 1_000_000) return '₱' + (v / 1_000_000).toFixed(1) + 'M';
    if (v >= 1_000)     return '₱' + (v / 1_000).toFixed(0) + 'K';
    return '₱' + Math.round(v);
  }

  formatMonth(key: string): string {
    const [year, month] = key.split('-');
    return new Date(parseInt(year), parseInt(month) - 1).toLocaleString('en-US', { month: 'short', year: '2-digit' });
  }

  get salesTrendMax(): number {
    if (!this.data?.sales_trend?.length) return 0;
    return Math.max(...this.data.sales_trend.map((t: any) => t.total));
  }

  get hasSalesTrendData(): boolean {
    return this.salesTrendMax > 0;
  }

  salesTrendBarHeight(total: number): number {
    if (this.salesTrendMax === 0) return 2;
    return Math.max(2, Math.round((total / this.salesTrendMax) * 100));
  }

  getProductImage(product: any): string | null {
    return product?.images?.[0]?.path ?? null;
  }

  getProductInitials(name: string): string {
    return (name || '').split(' ').slice(0, 2).map((w: string) => w[0]).join('').toUpperCase();
  }

  // ── Donut chart helpers ──────────────────────────────────────────────────

  readonly donutR = 40;
  readonly donutCx = 56;
  readonly donutCy = 56;
  get donutCircumference(): number { return 2 * Math.PI * this.donutR; }

  get salesTypeTotal(): number {
    if (!this.data?.sales_by_type) return 0;
    return (this.data.sales_by_type.release_linked.total || 0)
         + (this.data.sales_by_type.artist_linked.total || 0)
         + (this.data.sales_by_type.unlinked.total || 0);
  }

  donutSegments(): { dasharray: number; dashoffset: number; color: string; label: string; total: number; pct: number }[] {
    const c = this.donutCircumference;
    const total = this.salesTypeTotal;
    if (total === 0) return [];
    const segments = [
      { label: 'Release-linked', total: this.data.sales_by_type.release_linked.total || 0, color: 'var(--brand-color-adjusted, #667eea)' },
      { label: 'Artist-linked',  total: this.data.sales_by_type.artist_linked.total  || 0, color: '#f59e0b' },
      { label: 'Standalone',     total: this.data.sales_by_type.unlinked.total        || 0, color: '#10b981' },
    ];
    let cumulativeOffset = 0;
    return segments.map(s => {
      const pct = s.total / total;
      const dasharray = pct * c;
      // SVG stroke starts at 3 o'clock; rotate -90deg on the element to start at 12 o'clock.
      // dashoffset shifts the start of the dash around the circle.
      const dashoffset = c - cumulativeOffset;
      cumulativeOffset += dasharray;
      return { ...s, dasharray, dashoffset, pct };
    });
  }
}
