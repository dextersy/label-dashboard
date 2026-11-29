import { Component, OnInit, OnDestroy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { Subscription } from 'rxjs';
import { ProductService } from '../../../services/product.service';
import { WoocommerceSyncService } from '../../../services/woocommerce-sync.service';
import { AdminService, BrandSettings } from '../../../services/admin.service';
import { LocationService } from '../../../services/location.service';
import { Location } from '../../../models/location.model';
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
                  <div class="tw-w-11 tw-h-6 tw-bg-gray-200 tw-rounded-full tw-peer peer-checked:tw-bg-purple-600 peer-focus:tw-outline-none peer-focus:tw-ring-2 peer-focus:tw-ring-purple-300 tw-transition-colors
                              after:tw-content-[''] after:tw-absolute after:tw-top-[2px] after:tw-left-[2px] after:tw-bg-white after:tw-rounded-full after:tw-h-5 after:tw-w-5 after:tw-transition-all peer-checked:after:tw-translate-x-full"></div>
                </label>
              </div>

              @if (syncEnabled) {
                <div class="tw-pt-2 tw-border-t tw-border-gray-100">
                  <div class="tw-text-sm tw-font-medium tw-mb-1">Inventory location</div>
                  <div class="tw-text-xs tw-text-gray-500 tw-mb-2">Select which location's stock to push to WooCommerce during sync.</div>
                  <select
                    class="form-select form-select-sm"
                    [ngModel]="effectiveLocationId"
                    (ngModelChange)="onInventoryLocationChange($event)"
                    [disabled]="saving || loadingLocations"
                  >
                    <option [ngValue]="null">— Don't sync inventory —</option>
                    @for (loc of locations; track loc.id) {
                      <option [ngValue]="loc.id">{{ loc.name }}{{ loc.is_default ? ' (default)' : '' }}</option>
                    }
                  </select>
                </div>
              }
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
  inventoryLocationId: number | null = null;
  locations: Location[] = [];
  loadingLocations = false;

  /** The location shown in the dropdown: the product's explicit location, or the brand default if none is set. */
  get effectiveLocationId(): number | null {
    if (this.inventoryLocationId != null) return this.inventoryLocationId;
    return this.locations.find((l) => l.is_default)?.id ?? null;
  }

  private routeSub: Subscription | null = null;
  private productId: number | null = null;

  constructor(
    private route: ActivatedRoute,
    private productService: ProductService,
    private woocommerceSyncService: WoocommerceSyncService,
    private adminService: AdminService,
    private locationService: LocationService,
    private notificationService: NotificationService,
  ) {}

  ngOnInit(): void {
    this.adminService.getBrandSettings().subscribe({
      next: (settings) => { this.brandSettings = settings; },
    });

    this.loadingLocations = true;
    this.locationService.getLocations().subscribe({
      next: (locs) => { this.locations = locs; this.loadingLocations = false; },
      error: () => { this.loadingLocations = false; },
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
        this.inventoryLocationId = (p as any).woocommerce_inventory_location_id ?? null;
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

  onInventoryLocationChange(locationId: number | null): void {
    if (!this.productId) return;
    // If the user picks the default location, store null (meaning "use brand default")
    const defaultLocationId = this.locations.find((l) => l.is_default)?.id ?? null;
    const valueToSave = locationId === defaultLocationId ? null : locationId;
    this.saving = true;
    this.woocommerceSyncService.updateProductSyncSettings(this.productId, { woocommerce_inventory_location_id: valueToSave }).subscribe({
      next: (data) => {
        this.inventoryLocationId = data.woocommerce_inventory_location_id ?? null;
        this.saving = false;
        this.notificationService.showSuccess(locationId ? 'Inventory location saved.' : 'Inventory sync disabled.');
      },
      error: () => {
        this.saving = false;
        this.notificationService.showError('Failed to update inventory location.');
      },
    });
  }
}
