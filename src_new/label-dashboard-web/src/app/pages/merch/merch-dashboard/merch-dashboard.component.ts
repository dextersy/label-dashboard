import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterModule } from '@angular/router';
import { ProductService } from '../../../services/product.service';
import { IconComponent } from '../../../components/shared/icon/icon.component';

@Component({
  selector: 'app-merch-dashboard',
  standalone: true,
  imports: [CommonModule, RouterModule, IconComponent],
  templateUrl: './merch-dashboard.component.html',
})
export class MerchDashboardComponent implements OnInit {
  data: any = null;
  loading = true;
  error: string | null = null;

  constructor(private productService: ProductService) {}

  ngOnInit(): void {
    this.productService.getMerchDashboard().subscribe({
      next: (d) => { this.data = d; this.loading = false; },
      error: () => { this.error = 'Failed to load dashboard data.'; this.loading = false; },
    });
  }

  formatCurrency(value: number): string {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 0, maximumFractionDigits: 0 }).format(value || 0);
  }

  formatMonth(key: string): string {
    const [year, month] = key.split('-');
    return new Date(parseInt(year), parseInt(month) - 1).toLocaleString('en-US', { month: 'short', year: '2-digit' });
  }

  get salesTrendMax(): number {
    if (!this.data?.sales_trend?.length) return 1;
    return Math.max(...this.data.sales_trend.map((t: any) => t.total), 1);
  }

  salesTrendBarHeight(total: number): number {
    return Math.max(2, Math.round((total / this.salesTrendMax) * 100));
  }

  getProductImage(product: any): string | null {
    return product?.images?.[0]?.path ?? null;
  }

  getProductInitials(name: string): string {
    return (name || '').split(' ').slice(0, 2).map((w: string) => w[0]).join('').toUpperCase();
  }
}
