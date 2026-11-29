import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { LocationService } from '../../../services/location.service';
import { AuthService } from '../../../services/auth.service';
import { NotificationService } from '../../../services/notification.service';
import { IconComponent } from '../../../components/shared/icon/icon.component';
import { PaginatedTableComponent, PaginationInfo, TableColumn } from '../../../components/shared/paginated-table/paginated-table.component';
import { ProductInventorySummary, InventoryTransaction } from '../../../models/location.model';

@Component({
  selector: 'app-product-inventory-tab',
  standalone: true,
  imports: [CommonModule, FormsModule, IconComponent, PaginatedTableComponent],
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

  // Per-card edit state
  activeCardId: number | null = null;
  cardAction: 'add' | 'reduce' | 'transfer' | null = null;
  cardQty = 1;
  cardNotes = '';
  cardNotesEditing = false;

  // Transfer destination picking
  transferPickingDest = false;
  transferDestId: number | null = null;

  // History filter / pagination
  historyLocationId: number | null = null;
  historyOffset = 0;
  historyLimit = 10;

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
  ];

  constructor(
    private route: ActivatedRoute,
    private locationService: LocationService,
    private authService: AuthService,
    private notificationService: NotificationService,
  ) {}

  ngOnInit(): void {
    this.isAdmin = this.authService.isAdmin();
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
      next: (data) => { this.inventory = data; this.loadingInventory = false; },
      error: () => { this.loadingInventory = false; },
    });
  }

  loadHistory(): void {
    if (!this.productId) return;
    this.loadingHistory = true;
    const locId = this.historyLocationId || undefined;
    this.locationService.getInventoryHistory(this.productId, locId, this.historyLimit, this.historyOffset).subscribe({
      next: (data) => { this.history = data.transactions; this.historyTotal = data.total; this.loadingHistory = false; },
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
    }).subscribe({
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
    }).subscribe({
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

  // --- History ---

  onHistoryLocationChange(): void {
    this.historyOffset = 0;
    this.loadHistory();
  }

  historyNextPage(): void { this.historyOffset += this.historyLimit; this.loadHistory(); }
  historyPrevPage(): void { this.historyOffset = Math.max(0, this.historyOffset - this.historyLimit); this.loadHistory(); }

  get historyCurrentPage(): number { return Math.floor(this.historyOffset / this.historyLimit) + 1; }
  get historyTotalPages(): number { return Math.ceil(this.historyTotal / this.historyLimit); }

  get historyPagination(): PaginationInfo {
    const current = this.historyCurrentPage;
    const total = this.historyTotalPages || 1;
    return {
      current_page: current,
      total_pages: total,
      total_count: this.historyTotal,
      per_page: this.historyLimit,
      has_prev: current > 1,
      has_next: current < total,
    };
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
    if (!locationId || !this.inventory) return 0;
    return this.inventory.locations.find(l => l.location.id === locationId)?.quantity ?? 0;
  }

  getLocationName(locationId: number | null): string {
    if (!locationId || !this.inventory) return '';
    return this.inventory.locations.find(l => l.location.id === locationId)?.location.name ?? '';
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
