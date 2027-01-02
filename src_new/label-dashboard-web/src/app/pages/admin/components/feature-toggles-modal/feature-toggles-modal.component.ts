import { Component, Input, Output, EventEmitter, OnChanges, SimpleChanges } from '@angular/core';
import { CommonModule } from '@angular/common';
import { AdminService, FeatureToggles, FeatureToggleSettings } from '../../../../services/admin.service';
import { NotificationService } from '../../../../services/notification.service';
import { ModalToBodyDirective } from '../../../../directives/modal-to-body.directive';
import { IconComponent } from '../../../../components/shared/icon/icon.component';

@Component({
  selector: 'app-feature-toggles-modal',
  imports: [CommonModule, ModalToBodyDirective, IconComponent],
  templateUrl: './feature-toggles-modal.component.html',
  styleUrls: ['./feature-toggles-modal.component.scss']
})
export class FeatureTogglesModalComponent implements OnChanges {
  @Input() show: boolean = false;
  @Input() brandId: number | null = null;
  @Input() sublabelName: string = '';
  @Output() close = new EventEmitter<void>();
  @Output() saved = new EventEmitter<void>();

  loading: boolean = false;
  saving: boolean = false;

  readonly features: { key: keyof FeatureToggles; icon: string; name: string; description: string }[] = [
    { key: 'feature_artist_profiles', icon: 'headphones', name: 'Artist Profiles', description: 'Artist info, gallery, EPK, and team management' },
    { key: 'feature_music_releases', icon: 'music', name: 'Music Distribution', description: 'Music distribution, financial reports, and discography' },
    { key: 'feature_events', icon: 'ticket', name: 'Events', description: 'Events, ticket sales, and add-ons' },
    { key: 'feature_fundraisers', icon: 'heart', name: 'Fundraisers', description: 'Fundraisers and donations' },
    { key: 'feature_press_campaigns', icon: 'newspaper', name: 'Press Campaigns', description: 'Press releases and media outreach' },
    { key: 'feature_sync_licensing', icon: 'film', name: 'Sync Licensing', description: 'Song pitches. Also needs Artist Profiles or Music Distribution' },
    { key: 'feature_merch_workspace', icon: 'shopping-bag', name: 'Merch Workspace', description: 'Merchandise products and earnings' },
    { key: 'feature_sublabels', icon: 'tags', name: 'Sublabels', description: 'Sublabels management in Labels workspace' }
  ];

  readonly options: { value: boolean | null; label: string }[] = [
    { value: null, label: 'Plan' },
    { value: true, label: 'On' },
    { value: false, label: 'Off' }
  ];

  settings: FeatureToggleSettings | null = null;

  constructor(
    private adminService: AdminService,
    private notificationService: NotificationService
  ) {}

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['show'] && changes['show'].currentValue && this.brandId) {
      this.loadFeatureToggles();
    }
  }

  private loadFeatureToggles(): void {
    if (!this.brandId) return;

    this.loading = true;
    this.settings = null;
    this.adminService.getFeatureToggles(this.brandId).subscribe({
      next: (settings) => {
        this.settings = settings;
        this.loading = false;
      },
      error: (error) => {
        console.error('Error loading feature toggles:', error);
        this.notificationService.showError('Failed to load feature settings');
        this.loading = false;
      }
    });
  }

  isEnabled(feature: keyof FeatureToggles): boolean {
    return !!this.settings && (this.settings.overrides[feature] ?? this.settings.plan[feature]);
  }

  setFeature(feature: keyof FeatureToggles, value: boolean | null): void {
    if (this.settings) this.settings.overrides[feature] = value;
  }

  onSave(): void {
    if (!this.brandId || !this.settings) return;

    this.saving = true;
    this.adminService.updateFeatureToggles(this.brandId, this.settings.overrides).subscribe({
      next: () => {
        this.notificationService.showSuccess('Feature settings updated successfully');
        this.saving = false;
        this.saved.emit();
      },
      error: (error) => {
        console.error('Error updating feature toggles:', error);
        const errorMessage = error.error?.error || 'Failed to update feature settings';
        this.notificationService.showError(errorMessage);
        this.saving = false;
      }
    });
  }

  onClose(): void {
    if (!this.loading && !this.saving) {
      this.close.emit();
    }
  }
}
