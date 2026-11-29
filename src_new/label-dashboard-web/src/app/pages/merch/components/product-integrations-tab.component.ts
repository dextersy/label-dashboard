import { Component, OnInit, OnDestroy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { Subscription } from 'rxjs';
import { ProductService } from '../../../services/product.service';
import { WoocommerceSyncService } from '../../../services/woocommerce-sync.service';
import { AdminService, BrandSettings } from '../../../services/admin.service';
import { NotificationService } from '../../../services/notification.service';
import { IconComponent } from '../../../components/shared/icon/icon.component';
import { Product } from '../../../models/product.model';

@Component({
  selector: 'app-product-integrations-tab',
  standalone: true,
  imports: [CommonModule, FormsModule, IconComponent],
  template: `
    <div class="tw-p-6 tw-max-w-2xl">
      <h3 class="tw-text-sm tw-font-semibold tw-uppercase tw-tracking-wider tw-text-gray-500 tw-mb-4">Integrations</h3>

      @if (loading) {
        <div class="tw-text-sm tw-text-gray-400">Loading…</div>
      } @else {

        <!-- WooCommerce -->
        @if (brandSettings?.woocommerce_enabled) {
          <div class="card tw-mb-4">
            <div class="card-body tw-p-4">
              <div class="tw-flex tw-items-center tw-gap-3 tw-mb-3">
                <div class="tw-flex tw-items-center tw-justify-center tw-w-9 tw-h-9 tw-rounded-lg tw-bg-purple-100">
                  <app-icon name="refresh-cw" class="tw-text-purple-600" />
                </div>
                <div>
                  <div class="tw-font-medium tw-text-sm">WooCommerce</div>
                  @if (product?.woocommerce_id) {
                    <div class="tw-text-xs tw-text-gray-500">Linked to WooCommerce product #{{ product!.woocommerce_id }}</div>
                  } @else {
                    <div class="tw-text-xs tw-text-gray-400">Not yet linked to a WooCommerce product</div>
                  }
                </div>
              </div>

              <div class="tw-flex tw-items-center tw-justify-between tw-py-2 tw-border-t tw-border-gray-100">
                <div>
                  <div class="tw-text-sm tw-font-medium">Include in sync</div>
                  <div class="tw-text-xs tw-text-gray-500">When brand-level sync runs, this product will be included.</div>
                </div>
                <label class="tw-relative tw-inline-flex tw-items-center tw-cursor-pointer">
                  <input
                    type="checkbox"
                    class="tw-sr-only tw-peer"
                    [checked]="syncEnabled"
                    (change)="onSyncToggle($event)"
                    [disabled]="saving"
                  />
                  <div class="tw-w-11 tw-h-6 tw-bg-gray-200 tw-peer-focus:outline-none tw-rounded-full tw-peer
                              peer-checked:after:translate-x-full peer-checked:after:border-white
                              after:content-[''] after:absolute after:top-[2px] after:left-[2px]
                              after:bg-white after:border-gray-300 after:border after:rounded-full
                              after:h-5 after:w-5 after:transition-all peer-checked:tw-bg-purple-600
                              [&.tw-bg-gray-200]:tw-bg-gray-200"></div>
                </label>
              </div>
            </div>
          </div>
        } @else {
          <div class="tw-rounded-lg tw-border tw-border-dashed tw-border-gray-200 tw-p-6 tw-text-center tw-text-sm tw-text-gray-400">
            WooCommerce integration is not enabled for this brand.
            Configure it in <strong>Admin → Integrations</strong>.
          </div>
        }

      }
    </div>
  `,
})
export class ProductIntegrationsTabComponent implements OnInit, OnDestroy {
  product: Product | null = null;
  brandSettings: BrandSettings | null = null;
  loading = true;
  saving = false;
  syncEnabled = true;

  private routeSub: Subscription | null = null;
  private productId: number | null = null;

  constructor(
    private route: ActivatedRoute,
    private productService: ProductService,
    private woocommerceSyncService: WoocommerceSyncService,
    private adminService: AdminService,
    private notificationService: NotificationService,
  ) {}

  ngOnInit(): void {
    this.adminService.getBrandSettings().subscribe({
      next: (settings) => { this.brandSettings = settings; },
    });

    this.routeSub = this.route.params.subscribe((params) => {
      if (params['id']) {
        this.productId = parseInt(params['id'] as string, 10);
        this.loadProduct();
      }
    });
  }

  ngOnDestroy(): void {
    this.routeSub?.unsubscribe();
  }

  loadProduct(): void {
    if (!this.productId) return;
    this.loading = true;
    this.productService.getProduct(this.productId).subscribe({
      next: (p) => {
        this.product = p;
        this.syncEnabled = p.sync_to_woocommerce !== false; // default true
        this.loading = false;
      },
      error: () => { this.loading = false; },
    });
  }

  onSyncToggle(event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    if (!this.productId) return;
    this.saving = true;
    this.woocommerceSyncService.updateProductSyncSettings(this.productId, { sync_to_woocommerce: checked }).subscribe({
      next: (data) => {
        this.syncEnabled = data.sync_to_woocommerce;
        this.saving = false;
        this.notificationService.showSuccess(checked ? 'Product will be included in syncs.' : 'Product excluded from syncs.');
      },
      error: () => {
        this.saving = false;
        this.notificationService.showError('Failed to update sync settings.');
      },
    });
  }
}
