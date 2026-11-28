import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { LocationService } from '../../../services/location.service';
import { AuthService } from '../../../services/auth.service';
import { NotificationService } from '../../../services/notification.service';
import { IconComponent } from '../../../components/shared/icon/icon.component';
import { Location, ProductInventorySummary, InventoryTransaction } from '../../../models/location.model';

type PanelMode = 'none' | 'adjust' | 'transfer';

@Component({
  selector: 'app-product-inventory-tab',
  standalone: true,
  imports: [CommonModule, FormsModule, IconComponent],
  templateUrl: './product-inventory-tab.component.html',
})
export class ProductInventoryTabComponent implements OnInit {
  productId: number | null = null;
  inventory: ProductInventorySummary | null = null;
  history: InventoryTransaction[] = [];
  historyTotal = 0;
  loadingInventory = true;
  loadingHistory = true;
  saving = false;
  isAdmin = false;

  panelMode: PanelMode = 'none';

  // Adjust form
  adjustLocationId: number | null = null;
  adjustQuantityChange = 0;
  adjustNotes = '';
  adjustType: 'add' | 'reduce' = 'add';

  // Transfer form
  transferFromLocationId: number | null = null;
  transferToLocationId: number | null = null;
  transferQuantity = 1;
  transferNotes = '';

  // History filter
  historyLocationId: number | null = null;
  historyOffset = 0;
  historyLimit = 20;

  constructor(
    private route: ActivatedRoute,
    private locationService: LocationService,
    private authService: AuthService,
    private notificationService: NotificationService,
  ) {}

  ngOnInit(): void {
    this.authService.currentUser.subscribe(user => {
      this.isAdmin = user?.is_admin ?? false;
    });
    this.route.params.subscribe(params => {
      if (params['id']) {
        this.productId = parseInt(params['id'] as string, 10);
        this.loadInventory();
        this.loadHistory();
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
      },
      error: () => { this.loadingInventory = false; },
    });
  }

  loadHistory(): void {
    if (!this.productId) return;
    this.loadingHistory = true;
    const locId = this.historyLocationId || undefined;
    this.locationService.getInventoryHistory(this.productId, locId, this.historyLimit, this.historyOffset).subscribe({
      next: (data) => {
        this.history = data.transactions;
        this.historyTotal = data.total;
        this.loadingHistory = false;
      },
      error: () => { this.loadingHistory = false; },
    });
  }

  openPanel(mode: PanelMode): void {
    this.panelMode = mode;
    if (mode === 'adjust') {
      const defaultLoc = this.inventory?.locations.find(l => l.location.is_default);
      this.adjustLocationId = defaultLoc?.location.id ?? (this.inventory?.locations[0]?.location.id ?? null);
      this.adjustQuantityChange = 1;
      this.adjustType = 'add';
      this.adjustNotes = '';
    } else if (mode === 'transfer') {
      const defaultLoc = this.inventory?.locations.find(l => l.location.is_default);
      this.transferFromLocationId = defaultLoc?.location.id ?? null;
      this.transferToLocationId = null;
      this.transferQuantity = 1;
      this.transferNotes = '';
    }
  }

  closePanel(): void {
    this.panelMode = 'none';
  }

  submitAdjust(): void {
    if (!this.productId || !this.adjustLocationId || !this.adjustQuantityChange || this.saving) return;
    const change = this.adjustType === 'add' ? Math.abs(this.adjustQuantityChange) : -Math.abs(this.adjustQuantityChange);
    this.saving = true;
    this.locationService.adjustInventory(this.productId, {
      location_id: this.adjustLocationId,
      quantity_change: change,
      notes: this.adjustNotes.trim() || undefined,
    }).subscribe({
      next: () => {
        this.panelMode = 'none';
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
    if (!this.productId || !this.transferFromLocationId || !this.transferToLocationId || this.saving) return;
    if (this.transferFromLocationId === this.transferToLocationId) {
      this.notificationService.showError('Source and destination must be different locations.');
      return;
    }
    this.saving = true;
    this.locationService.transferInventory(this.productId, {
      from_location_id: this.transferFromLocationId,
      to_location_id: this.transferToLocationId,
      quantity: this.transferQuantity,
      notes: this.transferNotes.trim() || undefined,
    }).subscribe({
      next: () => {
        this.panelMode = 'none';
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

  onHistoryLocationChange(): void {
    this.historyOffset = 0;
    this.loadHistory();
  }

  historyNextPage(): void {
    this.historyOffset += this.historyLimit;
    this.loadHistory();
  }

  historyPrevPage(): void {
    this.historyOffset = Math.max(0, this.historyOffset - this.historyLimit);
    this.loadHistory();
  }

  get historyCurrentPage(): number {
    return Math.floor(this.historyOffset / this.historyLimit) + 1;
  }

  get historyTotalPages(): number {
    return Math.ceil(this.historyTotal / this.historyLimit);
  }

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

  transferableLocations(): Location[] {
    return (this.inventory?.locations ?? [])
      .filter(l => l.location.id !== this.transferFromLocationId)
      .map(l => l.location);
  }

  getStockAtLocation(locationId: number | null): number {
    if (!locationId || !this.inventory) return 0;
    return this.inventory.locations.find(l => l.location.id === locationId)?.quantity ?? 0;
  }
}
