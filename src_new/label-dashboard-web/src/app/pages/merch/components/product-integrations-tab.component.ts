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
  templateUrl: './product-integrations-tab.component.html',
  styleUrl: './product-integrations-tab.component.scss',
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
