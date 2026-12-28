import { Component, OnInit, OnDestroy, Input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { Subscription } from 'rxjs';
import { ProductService } from '../../../services/product.service';
import { WoocommerceSyncService, WcShippingClass } from '../../../services/woocommerce-sync.service';
import { LoyverseSyncService } from '../../../services/loyverse-sync.service';
import { ShopeeSyncService } from '../../../services/shopee-sync.service';
import { AdminService, BrandSettings } from '../../../services/admin.service';
import { LocationService } from '../../../services/location.service';
import { Location } from '../../../models/location.model';
import { NotificationService } from '../../../services/notification.service';
import { IconComponent } from '../../../components/shared/icon/icon.component';
import { Product } from '../../../models/product.model';

type SyncToggleStep =
  | 'idle'
  | 'matching'
  | 'confirm-match'    // found a WC match, waiting for user to confirm link
  | 'confirm-push'     // no match found, waiting for user to confirm push to WC
  | 'confirm-update'   // product already has WC id, waiting for user to confirm push
  | 'confirm-unsync'   // turning off sync, confirm whether to also delete from channel
  | 'saving';

@Component({
  selector: 'app-product-integrations-tab',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterModule, IconComponent],
  templateUrl: './product-integrations-tab.component.html',
  styleUrl: './product-integrations-tab.component.scss',
})
export class ProductIntegrationsTabComponent implements OnInit, OnDestroy {
  @Input() initialProduct: Product | null = null;
  @Input() locked = false;

  product: Product | null = null;
  brandSettings: BrandSettings | null = null;
  loading = true;
  saving = false;
  syncEnabled = false;
  inventoryLocationId: number | null = null;
  locations: Location[] = [];
  loadingLocations = false;

  // WooCommerce sync confirmation flow
  syncToggleStep: SyncToggleStep = 'idle';
  pendingWcMatch: { wc_id: number; wc_name: string; wc_sku: string; match_type: string } | null = null;

  // WooCommerce advanced settings
  wcAdvancedOpen = false;
  wcShippingClass: string | null = null;
  wcTags: string[] = [];
  wcOriginalPrice: number | null = null;
  wcTagInput = '';
  shippingClasses: WcShippingClass[] = [];
  loadingShippingClasses = false;
  savingAdvanced = false;

  // Loyverse sync state
  loySyncEnabled = false;
  loySyncToggleStep: SyncToggleStep = 'idle';
  pendingLoyMatch: { loyverse_id: string; loyverse_name: string; loyverse_sku: string | null; match_type: string } | null = null;
  loyInventoryLocationId: number | null = null;

  // Shopee sync state
  shopeeSyncEnabled = false;
  shopeeSyncToggleStep: SyncToggleStep = 'idle';
  pendingShopeeMatch: { shopee_id: number; shopee_name: string; shopee_sku: string | null; match_type: string } | null = null;
  shopeeInventoryLocationId: number | null = null;
  shopeeIsPreorder = false;
  shopeeDaysToShip: number | null = null;

  get effectiveShopeeLocationId(): number | null {
    if (this.shopeeInventoryLocationId != null) return this.shopeeInventoryLocationId;
    return this.locations.find((l) => l.is_default)?.id ?? null;
  }

  get effectiveLoyLocationId(): number | null {
    if (this.loyInventoryLocationId != null) return this.loyInventoryLocationId;
    return this.locations.find((l) => l.is_default)?.id ?? null;
  }

  /** The location shown in the dropdown: the product's explicit location, or the brand default if none is set. */
  get effectiveLocationId(): number | null {
    if (this.inventoryLocationId != null) return this.inventoryLocationId;
    return this.locations.find((l) => l.is_default)?.id ?? null;
  }

  private routeSub: Subscription | null = null;
  private productId: number | null = null;

  constructor(
    private route: ActivatedRoute,
    private router: Router,
    private productService: ProductService,
    private woocommerceSyncService: WoocommerceSyncService,
    private loyverseSyncService: LoyverseSyncService,
    private shopeeSyncService: ShopeeSyncService,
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
        if (this.initialProduct) {
          this.product = this.initialProduct;
          this.syncEnabled = this.initialProduct.sync_to_woocommerce === true;
          this.inventoryLocationId = (this.initialProduct as any).woocommerce_inventory_location_id ?? null;
          this.loySyncEnabled = this.initialProduct.sync_to_loyverse === true;
          this.loyInventoryLocationId = (this.initialProduct as any).loyverse_inventory_location_id ?? null;
          this.wcShippingClass = this.initialProduct.woocommerce_shipping_class ?? null;
          this.wcTags = this.parseTags(this.initialProduct.woocommerce_tags);
          this.wcOriginalPrice = this.initialProduct.woocommerce_original_price ?? null;
          this.shopeeSyncEnabled = this.initialProduct.sync_to_shopee === true;
          this.shopeeInventoryLocationId = (this.initialProduct as any).shopee_inventory_location_id ?? null;
          this.shopeeIsPreorder = this.initialProduct.shopee_is_preorder === true;
          this.shopeeDaysToShip = this.initialProduct.shopee_days_to_ship ?? null;
          this.loading = false;
        } else {
          this.loadProduct();
        }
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
        this.syncEnabled = p.sync_to_woocommerce === true;
        this.inventoryLocationId = (p as any).woocommerce_inventory_location_id ?? null;
        this.loySyncEnabled = p.sync_to_loyverse === true;
        this.loyInventoryLocationId = (p as any).loyverse_inventory_location_id ?? null;
        this.wcShippingClass = p.woocommerce_shipping_class ?? null;
        this.wcTags = this.parseTags(p.woocommerce_tags);
        this.wcOriginalPrice = p.woocommerce_original_price ?? null;
        this.shopeeSyncEnabled = p.sync_to_shopee === true;
        this.shopeeInventoryLocationId = (p as any).shopee_inventory_location_id ?? null;
        this.shopeeIsPreorder = p.shopee_is_preorder === true;
        this.shopeeDaysToShip = p.shopee_days_to_ship ?? null;
        this.loading = false;
      },
      error: () => { this.loading = false; },
    });
  }

  onSyncToggle(event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    if (!this.productId) return;

    if (!checked) {
      // Turning off: show confirmation (with option to delete from WooCommerce if linked)
      this.syncToggleStep = 'confirm-unsync';
      return;
    }

    // Turning on: behaviour depends on whether the product already has a WC id
    if (this.product?.woocommerce_id) {
      // Already linked — confirm push
      this.syncToggleStep = 'confirm-update';
    } else {
      // Not linked — try to find a match in WC
      this.syncToggleStep = 'matching';
      this.woocommerceSyncService.matchProduct(this.productId).subscribe({
        next: (data) => {
          if (data.match) {
            this.pendingWcMatch = data.match;
            this.syncToggleStep = 'confirm-match';
          } else {
            this.syncToggleStep = 'confirm-push';
          }
        },
        error: (err) => {
          this.syncToggleStep = 'idle';
          this.syncEnabled = false; // revert toggle
          this.notificationService.showError(err?.error?.error ?? 'Failed to check WooCommerce for a match.');
        },
      });
    }
  }

  cancelSyncToggle(): void {
    this.syncToggleStep = 'idle';
    this.pendingWcMatch = null;
    this.syncEnabled = false; // revert toggle
  }

  confirmUnsync(deleteFromChannel: boolean): void {
    if (!this.productId) return;
    this.syncToggleStep = 'saving';
    this.saving = true;
    this.productService.invalidateProduct(this.productId);
    this.woocommerceSyncService.disableSync(this.productId, deleteFromChannel).subscribe({
      next: (data) => {
        this.syncEnabled = false;
        if (deleteFromChannel && this.product) {
          this.product = { ...this.product, woocommerce_id: data.woocommerce_id ?? null } as any;
        }
        this.syncToggleStep = 'idle';
        this.saving = false;
        this.notificationService.showSuccess(deleteFromChannel ? 'Sync disabled and product deleted from WooCommerce.' : 'Product excluded from syncs.');
      },
      error: (error) => {
        this.syncToggleStep = 'idle';
        this.syncEnabled = true; // revert toggle
        this.saving = false;
        this.notificationService.showError(error.error?.error || 'Failed to update sync settings.');
      },
    });
  }

  confirmLinkAndSync(): void {
    if (!this.productId || !this.pendingWcMatch) return;
    this.syncToggleStep = 'saving';
    this.saving = true;
    this.productService.invalidateProduct(this.productId);
    const wcId = this.pendingWcMatch.wc_id;
    this.woocommerceSyncService.pushProduct(this.productId, wcId).subscribe({
      next: (data) => {
        this.syncEnabled = data.sync_to_woocommerce;
        if (this.product) {
          this.product = { ...this.product, woocommerce_id: data.woocommerce_id } as any;
        }
        this.pendingWcMatch = null;
        this.syncToggleStep = 'idle';
        this.saving = false;
        this.notificationService.showSuccess('Product linked and sync enabled.');
      },
      error: (err) => {
        this.syncToggleStep = 'idle';
        this.pendingWcMatch = null;
        this.syncEnabled = false;
        this.saving = false;
        this.notificationService.showError(err?.error?.error ?? 'Failed to link product to WooCommerce.');
      },
    });
  }

  confirmCreateNewInWc(): void {
    this.pendingWcMatch = null;
    this.confirmPushToWc();
  }

  confirmPushToWc(): void {
    if (!this.productId) return;
    this.syncToggleStep = 'saving';
    this.saving = true;
    this.productService.invalidateProduct(this.productId);
    this.woocommerceSyncService.pushProduct(this.productId).subscribe({
      next: (data) => {
        this.syncEnabled = data.sync_to_woocommerce;
        if (this.product) {
          this.product = { ...this.product, woocommerce_id: data.woocommerce_id } as any;
        }
        this.syncToggleStep = 'idle';
        this.saving = false;
        this.notificationService.showSuccess('Product pushed to WooCommerce and sync enabled.');
      },
      error: (err) => {
        this.syncToggleStep = 'idle';
        this.syncEnabled = false;
        this.saving = false;
        this.notificationService.showError(err?.error?.error ?? 'Failed to push product to WooCommerce.');
      },
    });
  }

  confirmUpdateWc(): void {
    if (!this.productId) return;
    this.syncToggleStep = 'saving';
    this.saving = true;
    this.productService.invalidateProduct(this.productId);
    this.woocommerceSyncService.pushProduct(this.productId).subscribe({
      next: (data) => {
        this.syncEnabled = data.sync_to_woocommerce;
        this.syncToggleStep = 'idle';
        this.saving = false;
        this.notificationService.showSuccess('Product pushed to WooCommerce and sync enabled.');
      },
      error: (err) => {
        this.syncToggleStep = 'idle';
        this.syncEnabled = false;
        this.saving = false;
        if (err?.status === 404 && this.product) {
          this.product = { ...this.product, woocommerce_id: null } as any;
        }
        this.notificationService.showError(err?.error?.error ?? 'Failed to push product to WooCommerce.');
      },
    });
  }

  // ---------------------------------------------------------------------------
  // Loyverse sync toggle
  // ---------------------------------------------------------------------------

  onLoySyncToggle(event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    if (!this.productId) return;

    if (!checked) {
      // Show unsync confirmation
      this.loySyncToggleStep = 'confirm-unsync';
      return;
    }

    if (this.product?.loyverse_id) {
      this.loySyncToggleStep = 'confirm-update';
    } else {
      this.loySyncToggleStep = 'matching';
      this.loyverseSyncService.matchProduct(this.productId).subscribe({
        next: (data) => {
          if (data.match) {
            this.pendingLoyMatch = data.match;
            this.loySyncToggleStep = 'confirm-match';
          } else {
            this.loySyncToggleStep = 'confirm-push';
          }
        },
        error: (err) => {
          this.loySyncToggleStep = 'idle';
          this.loySyncEnabled = false;
          this.notificationService.showError(err?.error?.error ?? 'Failed to check Loyverse for a match.');
        },
      });
    }
  }

  cancelLoySyncToggle(): void {
    this.loySyncToggleStep = 'idle';
    this.pendingLoyMatch = null;
    this.loySyncEnabled = false;
  }

  confirmLoyUnsync(deleteFromChannel: boolean): void {
    if (!this.productId) return;
    this.loySyncToggleStep = 'saving';
    this.saving = true;
    this.productService.invalidateProduct(this.productId);
    this.loyverseSyncService.disableSync(this.productId, deleteFromChannel).subscribe({
      next: (data) => {
        this.loySyncEnabled = false;
        if (deleteFromChannel && this.product) {
          this.product = { ...this.product, loyverse_id: data.loyverse_id ?? null } as any;
        }
        this.loySyncToggleStep = 'idle';
        this.saving = false;
        this.notificationService.showSuccess(deleteFromChannel ? 'Sync disabled and item deleted from Loyverse.' : 'Product excluded from Loyverse syncs.');
      },
      error: (error) => {
        this.loySyncToggleStep = 'idle';
        this.loySyncEnabled = true;
        this.saving = false;
        this.notificationService.showError(error.error?.error || 'Failed to update Loyverse sync settings.');
      },
    });
  }

  confirmLoyLinkAndSync(): void {
    if (!this.productId || !this.pendingLoyMatch) return;
    this.loySyncToggleStep = 'saving';
    this.saving = true;
    this.productService.invalidateProduct(this.productId);
    this.loyverseSyncService.pushProduct(this.productId, this.pendingLoyMatch.loyverse_id).subscribe({
      next: (data) => {
        this.loySyncEnabled = data.sync_to_loyverse;
        if (this.product) {
          this.product = { ...this.product, loyverse_id: data.loyverse_id } as any;
        }
        this.pendingLoyMatch = null;
        this.loySyncToggleStep = 'idle';
        this.saving = false;
        this.notificationService.showSuccess('Product linked to Loyverse and sync enabled.');
      },
      error: (err) => {
        this.loySyncToggleStep = 'idle';
        this.pendingLoyMatch = null;
        this.loySyncEnabled = false;
        this.saving = false;
        this.notificationService.showError(err?.error?.error ?? 'Failed to link product to Loyverse.');
      },
    });
  }

  confirmCreateNewInLoyverse(): void {
    this.pendingLoyMatch = null;
    this.confirmPushToLoyverse();
  }

  confirmPushToLoyverse(): void {
    if (!this.productId) return;
    this.loySyncToggleStep = 'saving';
    this.saving = true;
    this.productService.invalidateProduct(this.productId);
    this.loyverseSyncService.pushProduct(this.productId).subscribe({
      next: (data) => {
        this.loySyncEnabled = data.sync_to_loyverse;
        if (this.product) {
          this.product = { ...this.product, loyverse_id: data.loyverse_id } as any;
        }
        this.loySyncToggleStep = 'idle';
        this.saving = false;
        this.notificationService.showSuccess('Product pushed to Loyverse and sync enabled.');
      },
      error: (err) => {
        this.loySyncToggleStep = 'idle';
        this.loySyncEnabled = false;
        this.saving = false;
        this.notificationService.showError(err?.error?.error ?? 'Failed to push product to Loyverse.');
      },
    });
  }

  confirmUpdateLoyverse(): void {
    if (!this.productId) return;
    this.loySyncToggleStep = 'saving';
    this.saving = true;
    this.productService.invalidateProduct(this.productId);
    this.loyverseSyncService.pushProduct(this.productId).subscribe({
      next: (data) => {
        this.loySyncEnabled = data.sync_to_loyverse;
        this.loySyncToggleStep = 'idle';
        this.saving = false;
        this.notificationService.showSuccess('Product pushed to Loyverse and sync enabled.');
      },
      error: (err) => {
        this.loySyncToggleStep = 'idle';
        this.loySyncEnabled = false;
        this.saving = false;
        if (err?.status === 404 && this.product) {
          this.product = { ...this.product, loyverse_id: null } as any;
        }
        this.notificationService.showError(err?.error?.error ?? 'Failed to push product to Loyverse.');
      },
    });
  }

  toggleWcAdvanced(): void {
    this.wcAdvancedOpen = !this.wcAdvancedOpen;
    if (this.wcAdvancedOpen) {
      // Pre-fill original price with the product price if not already set
      if (this.wcOriginalPrice == null && this.product?.price != null) {
        this.wcOriginalPrice = this.product.price;
      }
      if (this.shippingClasses.length === 0 && !this.loadingShippingClasses) {
        this.loadShippingClasses();
      }
    }
  }

  loadShippingClasses(): void {
    this.loadingShippingClasses = true;
    this.woocommerceSyncService.getShippingClasses().subscribe({
      next: (classes) => {
        this.shippingClasses = classes;
        this.loadingShippingClasses = false;
      },
      error: () => { this.loadingShippingClasses = false; },
    });
  }

  /** Parse woocommerce_tags which may be a JSON string (from getProduct) or already an array (from settings response). */
  parseTags(value: string[] | string | null | undefined): string[] {
    if (!value) return [];
    if (Array.isArray(value)) return value;
    try { return JSON.parse(value as string); } catch { return []; }
  }

  addWcTag(): void {
    const tag = this.wcTagInput.trim();
    if (tag && !this.wcTags.includes(tag)) {
      this.wcTags = [...this.wcTags, tag];
    }
    this.wcTagInput = '';
  }

  removeWcTag(tag: string): void {
    this.wcTags = this.wcTags.filter((t) => t !== tag);
  }

  onWcTagKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault();
      this.addWcTag();
    }
  }

  saveAdvancedSettings(): void {
    if (!this.productId) return;
    this.savingAdvanced = true;
    this.productService.invalidateProduct(this.productId);
    this.woocommerceSyncService.updateProductSyncSettings(this.productId, {
      woocommerce_shipping_class: this.wcShippingClass || null,
      woocommerce_tags: this.wcTags,
      woocommerce_original_price: this.wcOriginalPrice,
    }).subscribe({
      next: (data) => {
        this.wcShippingClass = data.woocommerce_shipping_class ?? null;
        this.wcTags = this.parseTags(data.woocommerce_tags);
        this.wcOriginalPrice = data.woocommerce_original_price ?? null;
        this.savingAdvanced = false;
        this.notificationService.showSuccess('Advanced WooCommerce settings saved.');
      },
      error: () => {
        this.savingAdvanced = false;
        this.notificationService.showError('Failed to save advanced settings.');
      },
    });
  }

  // ---------------------------------------------------------------------------
  // Shopee sync toggle
  // ---------------------------------------------------------------------------

  onShopeeSyncToggle(event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    if (!this.productId) return;

    if (!checked) {
      this.shopeeSyncToggleStep = 'confirm-unsync';
      return;
    }

    if (this.product?.shopee_id) {
      this.shopeeSyncToggleStep = 'confirm-update';
    } else {
      this.shopeeSyncToggleStep = 'matching';
      this.shopeeSyncService.matchProduct(this.productId).subscribe({
        next: (data) => {
          if (data.match) {
            this.pendingShopeeMatch = data.match;
            this.shopeeSyncToggleStep = 'confirm-match';
          } else {
            this.shopeeSyncToggleStep = 'confirm-push';
          }
        },
        error: (err) => {
          this.shopeeSyncToggleStep = 'idle';
          this.shopeeSyncEnabled = false;
          this.notificationService.showError(err?.error?.error ?? 'Failed to check Shopee for a match.');
        },
      });
    }
  }

  cancelShopeeSyncToggle(): void {
    this.shopeeSyncToggleStep = 'idle';
    this.pendingShopeeMatch = null;
    this.shopeeSyncEnabled = false;
  }

  confirmShopeeUnsync(deleteFromChannel: boolean): void {
    if (!this.productId) return;
    this.shopeeSyncToggleStep = 'saving';
    this.saving = true;
    this.productService.invalidateProduct(this.productId);
    this.shopeeSyncService.disableSync(this.productId, deleteFromChannel).subscribe({
      next: (data) => {
        this.shopeeSyncEnabled = false;
        if (deleteFromChannel && this.product) {
          this.product = { ...this.product, shopee_id: data.shopee_id ?? null } as any;
        }
        this.shopeeSyncToggleStep = 'idle';
        this.saving = false;
        this.notificationService.showSuccess(deleteFromChannel ? 'Sync disabled and product deleted from Shopee.' : 'Product excluded from Shopee syncs.');
      },
      error: () => {
        this.shopeeSyncToggleStep = 'idle';
        this.shopeeSyncEnabled = true;
        this.saving = false;
        this.notificationService.showError('Failed to update Shopee sync settings.');
      },
    });
  }

  get wcAdvancedSummary(): string {
    const parts: string[] = [];
    if (this.wcShippingClass) {
      const cls = this.shippingClasses.find((c) => c.slug === this.wcShippingClass);
      parts.push(`Shipping: ${cls?.name ?? this.wcShippingClass}`);
    }
    if (this.wcTags.length > 0) parts.push(`Tags: ${this.wcTags.join(', ')}`);
    if (this.wcOriginalPrice != null) parts.push(`Original price: ${this.wcOriginalPrice}`);
    return parts.join(' · ');
  }

  confirmShopeeLinkAndSync(): void {
    if (!this.productId || !this.pendingShopeeMatch) return;
    this.shopeeSyncToggleStep = 'saving';
    this.saving = true;
    this.productService.invalidateProduct(this.productId);
    this.shopeeSyncService.pushProduct(this.productId, this.pendingShopeeMatch.shopee_id).subscribe({
      next: (data) => {
        this.shopeeSyncEnabled = data.sync_to_shopee;
        if (this.product) {
          this.product = { ...this.product, shopee_id: data.shopee_id } as any;
        }
        this.pendingShopeeMatch = null;
        this.shopeeSyncToggleStep = 'idle';
        this.saving = false;
        this.notificationService.showSuccess('Product linked to Shopee and sync enabled.');
      },
      error: (err) => {
        this.shopeeSyncToggleStep = 'idle';
        this.pendingShopeeMatch = null;
        this.shopeeSyncEnabled = false;
        this.saving = false;
        this.notificationService.showError(err?.error?.error ?? 'Failed to link product to Shopee.');
      },
    });
  }

  confirmCreateNewInShopee(): void {
    this.pendingShopeeMatch = null;
    this.confirmPushToShopee();
  }

  confirmPushToShopee(): void {
    if (!this.productId) return;
    this.shopeeSyncToggleStep = 'saving';
    this.saving = true;
    this.productService.invalidateProduct(this.productId);
    this.shopeeSyncService.pushProduct(this.productId).subscribe({
      next: (data) => {
        this.shopeeSyncEnabled = data.sync_to_shopee;
        if (this.product) {
          this.product = { ...this.product, shopee_id: data.shopee_id } as any;
        }
        this.shopeeSyncToggleStep = 'idle';
        this.saving = false;
        this.notificationService.showSuccess('Product pushed to Shopee and sync enabled.');
      },
      error: (err) => {
        this.shopeeSyncToggleStep = 'idle';
        this.shopeeSyncEnabled = false;
        this.saving = false;
        this.notificationService.showError(err?.error?.error ?? 'Failed to push product to Shopee.');
      },
    });
  }

  confirmUpdateShopee(): void {
    if (!this.productId) return;
    this.shopeeSyncToggleStep = 'saving';
    this.saving = true;
    this.productService.invalidateProduct(this.productId);
    this.shopeeSyncService.pushProduct(this.productId).subscribe({
      next: (data) => {
        this.shopeeSyncEnabled = data.sync_to_shopee;
        this.shopeeSyncToggleStep = 'idle';
        this.saving = false;
        this.notificationService.showSuccess('Product pushed to Shopee and sync enabled.');
      },
      error: (err) => {
        this.shopeeSyncToggleStep = 'idle';
        this.shopeeSyncEnabled = false;
        this.saving = false;
        if (err?.status === 404 && this.product) {
          this.product = { ...this.product, shopee_id: null } as any;
        }
        this.notificationService.showError(err?.error?.error ?? 'Failed to push product to Shopee.');
      },
    });
  }

  onShopeeInventoryLocationChange(locationId: number | null): void {
    if (!this.productId) return;
    const defaultLocationId = this.locations.find((l) => l.is_default)?.id ?? null;
    const valueToSave = locationId === defaultLocationId ? null : locationId;
    this.saving = true;
    this.productService.invalidateProduct(this.productId);
    this.shopeeSyncService.updateProductSyncSettings(this.productId, { shopee_inventory_location_id: valueToSave }).subscribe({
      next: (data) => {
        this.shopeeInventoryLocationId = data.shopee_inventory_location_id ?? null;
        this.saving = false;
        this.notificationService.showSuccess(locationId ? 'Inventory location saved.' : 'Reverted to brand default location.');
      },
      error: () => {
        this.saving = false;
        this.notificationService.showError('Failed to update Shopee inventory location.');
      },
    });
  }

  onShopeePreorderChange(): void {
    if (!this.productId) return;
    this.saving = true;
    this.productService.invalidateProduct(this.productId);
    this.shopeeSyncService.updateProductSyncSettings(this.productId, { shopee_is_preorder: this.shopeeIsPreorder }).subscribe({
      next: () => { this.saving = false; this.notificationService.showSuccess('Pre-order setting saved.'); },
      error: () => { this.saving = false; this.notificationService.showError('Failed to save pre-order setting.'); },
    });
  }

  onShopeeDaysToShipChange(): void {
    if (!this.productId) return;
    this.saving = true;
    this.productService.invalidateProduct(this.productId);
    this.shopeeSyncService.updateProductSyncSettings(this.productId, { shopee_days_to_ship: this.shopeeDaysToShip }).subscribe({
      next: () => { this.saving = false; this.notificationService.showSuccess('Days to ship saved.'); },
      error: () => { this.saving = false; this.notificationService.showError('Failed to save days to ship.'); },
    });
  }

  goToInventoryTab(): void {
    if (!this.productId) return;
    this.router.navigate(['/merch/products', this.productId, 'inventory']);
  }

  onInventoryLocationChange(locationId: number | null): void {
    if (!this.productId) return;
    // If the user picks the default location, store null (meaning "use brand default")
    const defaultLocationId = this.locations.find((l) => l.is_default)?.id ?? null;
    const valueToSave = locationId === defaultLocationId ? null : locationId;
    this.saving = true;
    this.productService.invalidateProduct(this.productId);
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

  onLoyInventoryLocationChange(locationId: number | null): void {
    if (!this.productId) return;
    const defaultLocationId = this.locations.find((l) => l.is_default)?.id ?? null;
    const valueToSave = locationId === defaultLocationId ? null : locationId;
    this.saving = true;
    this.productService.invalidateProduct(this.productId);
    this.loyverseSyncService.updateProductSyncSettings(this.productId, { loyverse_inventory_location_id: valueToSave }).subscribe({
      next: (data) => {
        this.loyInventoryLocationId = data.loyverse_inventory_location_id ?? null;
        this.saving = false;
        this.notificationService.showSuccess(locationId ? 'Inventory location saved.' : 'Reverted to brand default location.');
      },
      error: () => {
        this.saving = false;
        this.notificationService.showError('Failed to update Loyverse inventory location.');
      },
    });
  }
}
