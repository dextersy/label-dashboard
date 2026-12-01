import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { LocationService } from '../../../services/location.service';
import { Location } from '../../../models/location.model';
import { IconComponent } from '../../../components/shared/icon/icon.component';
import { BreadcrumbComponent } from '../../../shared/breadcrumb/breadcrumb.component';
import { ConfirmationService } from '../../../services/confirmation.service';
import { NotificationService } from '../../../services/notification.service';
import { AuthService } from '../../../services/auth.service';
import { ProductFilterModalComponent } from '../components/product-filter-modal.component';

@Component({
  selector: 'app-merch-locations',
  standalone: true,
  imports: [CommonModule, FormsModule, IconComponent, BreadcrumbComponent, ProductFilterModalComponent],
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
