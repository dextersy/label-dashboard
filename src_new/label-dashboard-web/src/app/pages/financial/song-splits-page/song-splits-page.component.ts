import { Component, OnInit, OnDestroy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { Subscription } from 'rxjs';
import { FinancialService, ReleaseSongSplits, SongSplitUpdate, SongWithSplits } from '../../../services/financial.service';
import { NotificationService } from '../../../services/notification.service';
import { ConfirmationService } from '../../../services/confirmation.service';
import { BreadcrumbComponent } from '../../../shared/breadcrumb/breadcrumb.component';
import { IconComponent } from '../../../components/shared/icon/icon.component';
import { VinylSpinnerComponent } from '../../../components/shared/vinyl-spinner/vinyl-spinner.component';
import { FloatingActionBarComponent } from '../../../components/shared/floating-action-bar/floating-action-bar.component';
import { HasUnsavedChanges } from '../../../guards/unsaved-changes.guard';

type SplitType = 'streaming' | 'sync' | 'download' | 'physical';

@Component({
    selector: 'app-song-splits-page',
    imports: [CommonModule, FormsModule, BreadcrumbComponent, IconComponent, VinylSpinnerComponent, FloatingActionBarComponent],
    templateUrl: './song-splits-page.component.html',
})
export class SongSplitsPageComponent implements OnInit, OnDestroy, HasUnsavedChanges {
  readonly splitTypes: { type: SplitType; label: string }[] = [
    { type: 'streaming', label: 'Streaming' },
    { type: 'sync', label: 'Sync' },
    { type: 'download', label: 'Downloads' },
    { type: 'physical', label: 'Physical' },
  ];

  releaseId = 0;
  data: ReleaseSongSplits | null = null;
  loading = true;
  editing = false;
  saving = false;

  /** Percentages (0-100) being edited, keyed by song, artist and split type. */
  draft: Record<string, number | null> = {};
  private original: Record<string, number | null> = {};
  private routeSubscription?: Subscription;

  constructor(
    private route: ActivatedRoute,
    private router: Router,
    private financialService: FinancialService,
    private notificationService: NotificationService,
    private confirmationService: ConfirmationService
  ) {}

  ngOnInit(): void {
    this.routeSubscription = this.route.params.subscribe(params => {
      this.releaseId = parseInt(params['id'], 10);
      this.loadData();
    });
  }

  ngOnDestroy(): void {
    this.routeSubscription?.unsubscribe();
  }

  private async loadData(): Promise<void> {
    this.loading = true;
    this.editing = false;
    this.data = null;
    try {
      this.setData(await this.financialService.getSongSplits(this.releaseId));
    } catch (error) {
      console.error('Error loading song splits:', error);
      this.notificationService.showError('Failed to load song splits');
    } finally {
      this.loading = false;
    }
  }

  private setData(data: ReleaseSongSplits): void {
    this.data = data;
    this.original = {};
    for (const song of data.songs) {
      for (const split of song.collaborators) {
        for (const { type } of this.splitTypes) {
          this.original[this.key(song.song_id, split.artist_id, type)] =
            Math.round(split[`${type}_royalty_percentage`] * 1000) / 10;
        }
      }
    }
    this.draft = { ...this.original };
  }

  key(songId: number, artistId: number, type: SplitType): string {
    return `${songId}_${artistId}_${type}`;
  }

  getTotal(song: SongWithSplits, type: SplitType): number {
    const total = song.collaborators.reduce((sum, c) => sum + (this.draft[this.key(song.song_id, c.artist_id, type)] || 0), 0);
    return Math.round(total * 10) / 10;
  }

  get hasInvalidSplits(): boolean {
    return Object.values(this.draft).some(value => (value || 0) < 0 || (value || 0) > 100)
      || !!this.data?.songs.some(song => this.splitTypes.some(({ type }) => this.getTotal(song, type) > 100));
  }

  isFormDirty(): boolean {
    return this.editing && Object.keys(this.draft).some(key => this.draft[key] !== this.original[key]);
  }

  startEdit(): void {
    this.editing = true;
  }

  cancelEdit(): void {
    this.draft = { ...this.original };
    this.editing = false;
  }

  async save(): Promise<void> {
    if (!this.data || this.saving || this.hasInvalidSplits) return;

    const updates: SongSplitUpdate[] = this.data.songs.flatMap(song => song.collaborators.map(split => {
      const pct = (type: SplitType) => (this.draft[this.key(song.song_id, split.artist_id, type)] || 0) / 100;
      return {
        song_id: song.song_id,
        artist_id: split.artist_id,
        streaming_royalty_percentage: pct('streaming'),
        streaming_royalty_type: split.streaming_royalty_type,
        sync_royalty_percentage: pct('sync'),
        sync_royalty_type: split.sync_royalty_type,
        download_royalty_percentage: pct('download'),
        download_royalty_type: split.download_royalty_type,
        physical_royalty_percentage: pct('physical'),
        physical_royalty_type: split.physical_royalty_type,
      };
    }));

    this.saving = true;
    try {
      this.setData(await this.financialService.updateSongSplits(this.releaseId, updates));
      this.editing = false;
      this.notificationService.showSuccess('Song splits saved');
    } catch (error: any) {
      console.error('Error saving song splits:', error);
      this.notificationService.showError(error?.error?.error || 'Failed to save song splits');
    } finally {
      this.saving = false;
    }
  }

  async inherit(song: SongWithSplits): Promise<void> {
    const confirmed = await this.confirmationService.confirm({
      title: 'Re-inherit splits',
      message: `Replace the splits of "${song.title}" with the release's splits? Collaborators who are not release artists will be set to 0%.`,
      confirmText: 'Replace',
      type: 'warning'
    });
    if (!confirmed) return;

    this.saving = true;
    try {
      this.setData(await this.financialService.inheritSongSplits(this.releaseId, song.song_id));
      this.notificationService.showSuccess('Splits inherited from release');
    } catch (error) {
      console.error('Error inheriting song splits:', error);
      this.notificationService.showError('Failed to inherit splits');
    } finally {
      this.saving = false;
    }
  }

  goBack(): void {
    this.router.navigate(['/financial/release']);
  }
}
