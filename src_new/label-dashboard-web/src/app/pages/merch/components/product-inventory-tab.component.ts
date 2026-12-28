import { Component, OnInit, OnDestroy, Input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { Subscription, forkJoin, of } from 'rxjs';
import { Product } from '../../../models/product.model';
import { catchError } from 'rxjs/operators';
import { LocationService } from '../../../services/location.service';
import { AuthService } from '../../../services/auth.service';
import { NotificationService } from '../../../services/notification.service';
import { ProductService } from '../../../services/product.service';
import { WoocommerceSyncService } from '../../../services/woocommerce-sync.service';
import { LoyverseSyncService } from '../../../services/loyverse-sync.service';
import { IconComponent } from '../../../components/shared/icon/icon.component';
import { PaginatedTableComponent, PaginationInfo, TableColumn } from '../../../components/shared/paginated-table/paginated-table.component';
import { ProductInventorySummary, InventoryTransaction, ProductVariantInventory } from '../../../models/location.model';

@Component({
  selector: 'app-product-inventory-tab',
  standalone: true,
  imports: [CommonModule, FormsModule, IconComponent, PaginatedTableComponent],
  templateUrl: './product-inventory-tab.component.html',
})
export class ProductInventoryTabComponent implements OnInit, OnDestroy {
  @Input() initialProduct: Product | null = null;
  @Input() locked = false;

  productId: number | null = null;
  inventory: ProductInventorySummary | null = null;
  history: InventoryTransaction[] = [];
  historyTotal = 0;
  loadingInventory = true;
  loadingHistory = true;
  loadingProduct = true;
  saving = false;
  savingTrackInventory = false;
  isAdmin = false;
  trackInventory = false;

  // Per-card edit state
  activeCardId: number | null = null;
  cardAction: 'add' | 'reduce' | 'transfer' | null = null;
  cardQty = 1;
  cardNotes = '';
  cardNotesEditing = false;

  // Transfer destination picking
  transferPickingDest = false;
  transferDestId: number | null = null;

  // Variant selector (for has_variants products)
  selectedVariantId: number | null = null;

  get selectedVariantInventory(): ProductVariantInventory | null {
    if (!this.inventory?.has_variants || !this.selectedVariantId) return null;
    return this.inventory.variants?.find(v => v.variant.id === this.selectedVariantId) ?? null;
  }

  get activeLocationList() {
    if (this.inventory?.has_variants) {
      return this.selectedVariantInventory?.locations ?? [];
    }
    return this.inventory?.locations ?? [];
  }

  /** All unique locations available across the inventory (for history filter). */
  get allLocations() {
    if (this.inventory?.has_variants) {
      return this.inventory.variants?.[0]?.locations ?? [];
    }
    return this.inventory?.locations ?? [];
  }

  get hasMultipleLocations(): boolean {
    return this.activeLocationList.length > 1;
  }

  // History filter / pagination
  historyLocationId: number | null = null;
  historyVariantId: number | null = null;
  historyOffset = 0;
  historyLimit = 10;
  historyPagination: PaginationInfo = { current_page: 1, total_pages: 1, total_count: 0, per_page: 10, has_prev: false, has_next: false };

  private routeSub: Subscription | null = null;

  historyColumns: TableColumn[] = [
    { key: 'created_at', label: 'Date', type: 'date' },
    { key: 'type', label: 'Type', renderHtml: true, formatter: (tx) =>
      `<span class="tw-inline-flex tw-items-center tw-px-2 tw-py-0.5 tw-rounded-full tw-text-xs tw-font-medium ${this.transactionBadgeClass(tx.type)}">${this.transactionLabel(tx.type)}</span>`
    },
    { key: 'location', label: 'Location', formatter: (tx) => {
      const base = tx.location?.name ?? '—';
      return tx.relatedLocation ? `${base} → ${tx.relatedLocation.name}` : base;
    }},
    { key: 'quantity_change', label: 'Change', align: 'right', renderHtml: true, formatter: (tx) =>
      `<span class="${tx.quantity_change > 0 ? 'tw-text-green-700' : 'tw-text-red-600'} tw-font-medium">${tx.quantity_change > 0 ? '+' : ''}${tx.quantity_change}</span>`
    },
    { key: 'quantity_after', label: 'After', align: 'right' },
    { key: 'notes', label: 'Notes', formatter: (tx) => tx.notes || '—' },
    { key: 'createdByUser', label: 'By', formatter: (tx) => tx.createdByUser?.username || tx.createdByUser?.email_address || '—' },
  ];

  constructor(
    private route: ActivatedRoute,
    private locationService: LocationService,
    private authService: AuthService,
    private notificationService: NotificationService,
    private productService: ProductService,
    private woocommerceSyncService: WoocommerceSyncService,
    private loyverseSyncService: LoyverseSyncService,
  ) {}

  ngOnInit(): void {
    this.isAdmin = this.authService.isAdmin();
    this.routeSub = this.route.params.subscribe(params => {
      if (params['id']) {
        this.productId = parseInt(params['id'] as string, 10);
        if (this.initialProduct) {
          this.trackInventory = this.initialProduct.track_inventory === true;
          this.loadingProduct = false;
        } else {
          this.loadProduct();
        }
        this.loadInventory();
        this.loadHistory();
      }
    });
  }

  ngOnDestroy(): void {
    this.routeSub?.unsubscribe();
  }

  loadProduct(): void {
    if (!this.productId) return;
    this.loadingProduct = true;
    this.productService.getProduct(this.productId).subscribe({
      next: (p) => {
        this.trackInventory = p.track_inventory === true;
        this.loadingProduct = false;
      },
      error: () => { this.loadingProduct = false; },
    });
  }

  toggleTrackInventory(): void {
    if (!this.productId || this.savingTrackInventory) return;
    const newValue = !this.trackInventory;
    this.savingTrackInventory = true;
    const label = newValue ? 'enabled' : 'disabled';
    forkJoin({
      wc: this.woocommerceSyncService.updateProductSyncSettings(this.productId, { track_inventory: newValue }).pipe(catchError(() => of(null))),
      loy: this.loyverseSyncService.updateProductSyncSettings(this.productId, { track_inventory: newValue }).pipe(catchError(() => of(null))),
    }).subscribe(({ wc, loy }) => {
      this.savingTrackInventory = false;
      if (wc) this.trackInventory = wc.track_inventory;
      const wcOk = !!wc;
      const loyOk = !!loy;
      if (wcOk && loyOk) {
        this.productService.invalidateProduct(this.productId!);
        this.notificationService.showSuccess(`Inventory tracking ${label}.`);
      } else if (wcOk && !loyOk) {
        this.productService.invalidateProduct(this.productId!);
        this.notificationService.showSuccess(`Inventory tracking ${label} (WooCommerce). Loyverse sync failed.`);
      } else if (!wcOk && loyOk) {
        this.trackInventory = newValue;
        this.productService.invalidateProduct(this.productId!);
        this.notificationService.showSuccess(`Inventory tracking ${label} (Loyverse). WooCommerce sync failed.`);
      } else {
        this.notificationService.showError('Failed to update inventory tracking.');
      }
    });
  }

  loadInventory(): void {
    if (!this.productId) return;
    this.loadingInventory = true;
    this.locationService.getProductInventory(this.productId).subscribe({
      next: (data) => {
        this.inventory = data;
        this.loadingInventory = false;
        // Auto-select first variant if none selected
        if (data.has_variants && !this.selectedVariantId && data.variants?.length) {
          this.selectedVariantId = data.variants[0].variant.id;
          this.historyVariantId = data.variants[0].variant.id;
        }
      },
      error: () => { this.loadingInventory = false; },
    });
  }

  loadHistory(): void {
    if (!this.productId) return;
    this.loadingHistory = true;
    const locId = this.historyLocationId || undefined;
    const varId = this.historyVariantId ?? undefined;
    this.locationService.getInventoryHistory(this.productId, locId, varId, this.historyLimit, this.historyOffset).subscribe({
      next: (data) => {
        this.history = data.transactions;
        this.historyTotal = data.total;
        this.loadingHistory = false;
        const current = Math.floor(this.historyOffset / this.historyLimit) + 1;
        const total = Math.ceil(data.total / this.historyLimit) || 1;
        this.historyPagination = {
          current_page: current,
          total_pages: total,
          total_count: data.total,
          per_page: this.historyLimit,
          has_prev: current > 1,
          has_next: current < total,
        };
      },
      error: () => { this.loadingHistory = false; },
    });
  }

  // --- Card interaction ---

  openCard(locationId: number): void {
    if (this.activeCardId === locationId) {
      this.closeCard();
      return;
    }
    this.activeCardId = locationId;
    this.cardAction = null;
    this.cardQty = 1;
    this.cardNotes = '';
    this.cardNotesEditing = false;
    this.transferPickingDest = false;
    this.transferDestId = null;
  }

  closeCard(): void {
    this.activeCardId = null;
    this.cardAction = null;
    this.cardQty = 1;
    this.cardNotes = '';
    this.cardNotesEditing = false;
    this.transferPickingDest = false;
    this.transferDestId = null;
  }

  selectAction(action: 'add' | 'reduce' | 'transfer'): void {
    this.cardAction = action;
    if (action === 'transfer') {
      this.transferPickingDest = true;
      this.transferDestId = null;
    } else {
      this.transferPickingDest = false;
      this.transferDestId = null;
    }
  }

  selectTransferDest(locationId: number): void {
    if (locationId === this.activeCardId) return;
    this.transferDestId = locationId;
    this.transferPickingDest = false;
    this.submitTransfer();
  }

  cancelTransferDest(): void {
    this.transferPickingDest = true;
    this.transferDestId = null;
    this.cardNotes = '';
  }

  submitAdjust(): void {
    if (!this.productId || !this.activeCardId || !this.cardQty || this.saving) return;
    const change = this.cardAction === 'add' ? Math.abs(this.cardQty) : -Math.abs(this.cardQty);
    this.saving = true;
    this.locationService.adjustInventory(this.productId, {
      location_id: this.activeCardId,
      quantity_change: change,
      notes: this.cardNotes.trim() || undefined,
      variant_id: this.inventory?.has_variants ? this.selectedVariantId ?? undefined : undefined,
    } as any).subscribe({
      next: () => {
        this.closeCard();
        this.saving = false;
        this.loadInventory();
        this.historyOffset = 0;
        this.loadHistory();
      },
      error: (err) => {
        this.saving = false;
        this.notificationService.showError(err?.error?.error || 'Failed to adjust inventory.');
      },
    });
  }

  submitTransfer(): void {
    if (!this.productId || !this.activeCardId || !this.transferDestId || !this.cardQty || this.saving) return;
    this.saving = true;
    this.locationService.transferInventory(this.productId, {
      from_location_id: this.activeCardId,
      to_location_id: this.transferDestId,
      quantity: this.cardQty,
      notes: this.cardNotes.trim() || undefined,
      variant_id: this.inventory?.has_variants ? this.selectedVariantId ?? undefined : undefined,
    } as any).subscribe({
      next: () => {
        this.closeCard();
        this.saving = false;
        this.loadInventory();
        this.historyOffset = 0;
        this.loadHistory();
      },
      error: (err) => {
        this.saving = false;
        this.notificationService.showError(err?.error?.error || 'Failed to transfer inventory.');
      },
    });
  }

  selectVariantChip(variantId: number): void {
    this.selectedVariantId = variantId;
    this.closeCard();
    // Sync history filter to match the selected variant chip
    this.historyVariantId = variantId;
    this.historyOffset = 0;
    this.loadHistory();
  }

  // --- History ---

  onHistoryLocationChange(): void {
    this.historyOffset = 0;
    this.loadHistory();
  }

  onHistoryVariantChange(): void {
    this.historyOffset = 0;
    this.loadHistory();
  }

  onHistoryPageChange(page: number): void {
    this.historyOffset = (page - 1) * this.historyLimit;
    this.loadHistory();
  }

  // --- Helpers ---

  transactionLabel(type: string): string {
    switch (type) {
      case 'adjustment': return 'Adjustment';
      case 'transfer_in': return 'Transfer In';
      case 'transfer_out': return 'Transfer Out';
      default: return type;
    }
  }

  transactionBadgeClass(type: string): string {
    switch (type) {
      case 'adjustment': return 'tw-bg-blue-100 tw-text-blue-800';
      case 'transfer_in': return 'tw-bg-green-100 tw-text-green-800';
      case 'transfer_out': return 'tw-bg-orange-100 tw-text-orange-800';
      default: return 'tw-bg-gray-100 tw-text-gray-800';
    }
  }

  getStockAtLocation(locationId: number | null): number {
    if (!locationId) return 0;
    return this.activeLocationList.find(l => l.location.id === locationId)?.quantity ?? 0;
  }

  getLocationName(locationId: number | null): string {
    if (!locationId) return '';
    return this.activeLocationList.find(l => l.location.id === locationId)?.location.name ?? '';
  }

  getVariantLabel(variant: any): string {
    if (!variant?.attributeValues?.length) return `Variant #${variant.id}`;
    return variant.attributeValues
      .slice()
      .sort((a: any, b: any) => (a.attribute?.name ?? '').localeCompare(b.attribute?.name ?? ''))
      .map((av: any) => av.value)
      .join(' / ');
  }

  isActiveCard(locationId: number): boolean {
    return this.activeCardId === locationId;
  }

  isPickableCard(locationId: number): boolean {
    return this.transferPickingDest && this.activeCardId !== locationId;
  }

  isDestCard(locationId: number): boolean {
    return this.transferDestId === locationId && this.activeCardId !== locationId;
  }
}
