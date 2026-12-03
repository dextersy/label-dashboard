import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { LocationService } from '../../../services/location.service';
import { Location, InventoryTransaction } from '../../../models/location.model';
import { IconComponent } from '../../../components/shared/icon/icon.component';
import { BreadcrumbComponent } from '../../../shared/breadcrumb/breadcrumb.component';
import { ConfirmationService } from '../../../services/confirmation.service';
import { NotificationService } from '../../../services/notification.service';
import { AuthService } from '../../../services/auth.service';
import { ProductFilterModalComponent } from '../components/product-filter-modal.component';
import { PaginatedTableComponent, PaginationInfo, TableColumn } from '../../../components/shared/paginated-table/paginated-table.component';

@Component({
  selector: 'app-merch-locations',
  standalone: true,
  imports: [CommonModule, FormsModule, IconComponent, BreadcrumbComponent, ProductFilterModalComponent, PaginatedTableComponent],
  templateUrl: './merch-locations.component.html',
})
export class MerchLocationsComponent implements OnInit {
  locations: Location[] = [];
  loading = true;
  saving = false;
  isAdmin = false;

  showNewForm = false;
  newForm: Partial<Location> = {};

  editingId: number | null = null;
  editForm: Partial<Location> = {};

  productsModalShow = false;
  productsModalTitle = '';
  productsModalLocationId?: number;

  // Location transaction history modal
  historyModalShow = false;
  historyModalTitle = '';
  historyModalLocationId: number | null = null;
  locationHistory: InventoryTransaction[] = [];
  locationHistoryTotal = 0;
  locationHistoryLoading = false;
  locationHistoryOffset = 0;
  locationHistoryLimit = 10;
  locationHistoryPagination: PaginationInfo = { current_page: 1, total_pages: 1, total_count: 0, per_page: 10, has_prev: false, has_next: false };

  locationHistoryColumns: TableColumn[] = [
    { key: 'created_at', label: 'Date', type: 'date' },
    { key: 'product', label: 'Product', formatter: (tx: InventoryTransaction) => tx.product?.name ?? '—' },
    { key: 'variant', label: 'Variant', formatter: (tx: InventoryTransaction) => {
      if (!tx.variant) return '—';
      const avs = tx.variant.attributeValues;
      if (avs?.length) {
        return avs.slice().sort((a, b) => (a.attribute?.name ?? '').localeCompare(b.attribute?.name ?? '')).map(av => av.value).join(' / ');
      }
      return tx.variant.sku ?? '—';
    }},
    { key: 'type', label: 'Type', renderHtml: true, formatter: (tx: InventoryTransaction) =>
      `<span class="tw-inline-flex tw-items-center tw-px-2 tw-py-0.5 tw-rounded-full tw-text-xs tw-font-medium ${this.transactionBadgeClass(tx.type)}">${this.transactionLabel(tx.type)}</span>`
    },
    { key: 'quantity_change', label: 'Change', align: 'right', renderHtml: true, formatter: (tx: InventoryTransaction) =>
      `<span class="${tx.quantity_change > 0 ? 'tw-text-green-700' : 'tw-text-red-600'} tw-font-medium">${tx.quantity_change > 0 ? '+' : ''}${tx.quantity_change}</span>`
    },
    { key: 'quantity_after', label: 'After', align: 'right' },
    { key: 'createdByUser', label: 'By', formatter: (tx: InventoryTransaction) => tx.createdByUser?.username || tx.createdByUser?.email_address || '—' },
  ];

  constructor(
    private locationService: LocationService,
    private confirmationService: ConfirmationService,
    private notificationService: NotificationService,
    private authService: AuthService,
  ) {}

  ngOnInit(): void {
    this.isAdmin = this.authService.isAdmin();
    this.loadLocations();
  }

  loadLocations(): void {
    this.loading = true;
    this.locationService.getLocations().subscribe({
      next: (locs) => {
        this.locations = locs;
        this.loading = false;
      },
      error: () => { this.loading = false; },
    });
  }

  openNewForm(): void {
    this.showNewForm = true;
    this.newForm = {};
  }

  cancelNew(): void {
    this.showNewForm = false;
    this.newForm = {};
  }

  createLocation(): void {
    if (!this.newForm.name?.trim() || this.saving) return;
    this.saving = true;
    this.locationService.createLocation(this.newForm).subscribe({
      next: (loc) => {
        this.locations.push(loc);
        // If the new location is default, update others
        if (loc.is_default) {
          this.locations.forEach(l => { if (l.id !== loc.id) l.is_default = false; });
        }
        this.showNewForm = false;
        this.newForm = {};
        this.saving = false;
      },
      error: (err) => {
        this.saving = false;
        this.notificationService.showError(err?.error?.error || 'Failed to create location.');
      },
    });
  }

  startEdit(loc: Location): void {
    this.editingId = loc.id;
    this.editForm = { ...loc };
  }

  cancelEdit(): void {
    this.editingId = null;
    this.editForm = {};
  }

  saveEdit(): void {
    if (!this.editForm.name?.trim() || this.saving || !this.editingId) return;
    this.saving = true;
    this.locationService.updateLocation(this.editingId, this.editForm).subscribe({
      next: (updated) => {
        const idx = this.locations.findIndex(l => l.id === updated.id);
        if (idx !== -1) this.locations[idx] = updated;
        // If this is now default, unmark others
        if (updated.is_default) {
          this.locations.forEach(l => { if (l.id !== updated.id) l.is_default = false; });
        }
        this.editingId = null;
        this.editForm = {};
        this.saving = false;
      },
      error: (err) => {
        this.saving = false;
        this.notificationService.showError(err?.error?.error || 'Failed to update location.');
      },
    });
  }

  async deleteLocation(loc: Location): Promise<void> {
    const confirmed = await this.confirmationService.confirm({
      title: 'Delete Location',
      message: `Delete "${loc.name}"?`,
      warning: 'This will permanently remove this location. All inventory records must be cleared first.',
      confirmText: 'Delete',
      cancelText: 'Cancel',
      type: 'danger',
    });
    if (!confirmed) return;
    this.locationService.deleteLocation(loc.id).subscribe({
      next: () => {
        this.locations = this.locations.filter(l => l.id !== loc.id);
      },
      error: (err) => this.notificationService.showError(err?.error?.error || 'Failed to delete location.'),
    });
  }

  openProductsModal(loc: Location): void {
    this.productsModalTitle = `Products at ${loc.name}`;
    this.productsModalLocationId = loc.id;
    this.productsModalShow = true;
  }

  openHistoryModal(loc: Location): void {
    this.historyModalTitle = `Transaction History — ${loc.name}`;
    this.historyModalLocationId = loc.id;
    this.historyModalShow = true;
    this.locationHistoryOffset = 0;
    this.loadLocationHistory();
  }

  closeHistoryModal(): void {
    this.historyModalShow = false;
    this.historyModalLocationId = null;
    this.locationHistory = [];
  }

  loadLocationHistory(): void {
    if (!this.historyModalLocationId) return;
    this.locationHistoryLoading = true;
    this.locationService.getLocationInventoryHistory(this.historyModalLocationId, undefined, this.locationHistoryLimit, this.locationHistoryOffset).subscribe({
      next: (data) => {
        this.locationHistory = data.transactions;
        this.locationHistoryTotal = data.total;
        this.locationHistoryLoading = false;
        const current = Math.floor(this.locationHistoryOffset / this.locationHistoryLimit) + 1;
        const total = Math.ceil(data.total / this.locationHistoryLimit) || 1;
        this.locationHistoryPagination = {
          current_page: current, total_pages: total, total_count: data.total,
          per_page: this.locationHistoryLimit, has_prev: current > 1, has_next: current < total,
        };
      },
      error: () => { this.locationHistoryLoading = false; },
    });
  }

  onLocationHistoryPageChange(page: number): void {
    this.locationHistoryOffset = (page - 1) * this.locationHistoryLimit;
    this.loadLocationHistory();
  }

  transactionLabel(type: string): string {
    switch (type) {
      case 'adjustment': return 'Adjustment';
      case 'transfer_in': return 'Transfer In';
      case 'transfer_out': return 'Transfer Out';
      case 'sale': return 'Sale';
      case 'return': return 'Return';
      default: return type;
    }
  }

  transactionBadgeClass(type: string): string {
    switch (type) {
      case 'adjustment': return 'tw-bg-blue-100 tw-text-blue-800';
      case 'transfer_in': return 'tw-bg-green-100 tw-text-green-800';
      case 'transfer_out': return 'tw-bg-orange-100 tw-text-orange-800';
      case 'sale': return 'tw-bg-purple-100 tw-text-purple-800';
      case 'return': return 'tw-bg-yellow-100 tw-text-yellow-800';
      default: return 'tw-bg-gray-100 tw-text-gray-800';
    }
  }

  locationAddress(loc: Location): string {
    return [loc.address, loc.city, loc.country].filter(v => !!v).join(', ');
  }

  setAsDefault(loc: Location): void {
    if (loc.is_default || this.saving) return;
    this.saving = true;
    this.locationService.updateLocation(loc.id, { is_default: true }).subscribe({
      next: (updated) => {
        this.locations.forEach(l => l.is_default = l.id === updated.id);
        this.saving = false;
      },
      error: (err) => {
        this.saving = false;
        this.notificationService.showError(err?.error?.error || 'Failed to set default location.');
      },
    });
  }
}
