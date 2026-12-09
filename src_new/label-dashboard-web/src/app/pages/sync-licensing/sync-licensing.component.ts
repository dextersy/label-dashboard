import { Component, OnInit, OnDestroy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { Subscription } from 'rxjs';
import { SyncLicensingService, SyncLicensingPitch, SyncLicensingPitchStatus, SongForPitch, SongRecommendation } from '../../services/sync-licensing.service';
import { NotificationService } from '../../services/notification.service';
import { ConfirmationService } from '../../services/confirmation.service';
import { PlanLimitService } from '../../services/plan-limit.service';
import { AudioPlayerService, AudioPlayerState } from '../../services/audio-player.service';
import { PaginatedTableComponent, PaginationInfo, TableColumn, TableAction, HeaderAction, SearchFilters, SortInfo } from '../../components/shared/paginated-table/paginated-table.component';
import { BreadcrumbComponent } from '../../shared/breadcrumb/breadcrumb.component';
import { IconComponent } from '../../components/shared/icon/icon.component';
import { InPageNavComponent, InPageNavTab } from '../../components/shared/in-page-nav/in-page-nav.component';

@Component({
  selector: 'app-sync-licensing',
  standalone: true,
  imports: [CommonModule, FormsModule, PaginatedTableComponent, BreadcrumbComponent, IconComponent, InPageNavComponent],
  templateUrl: './sync-licensing.component.html',
  styleUrl: './sync-licensing.component.scss'
})
export class SyncLicensingComponent implements OnInit, OnDestroy {
  pitches: SyncLicensingPitch[] = [];
  loading = false;
  pagination: PaginationInfo | null = null;

  // Search & sort state
  currentFilters: SearchFilters = {};
  currentSort: SortInfo | null = null;

  // Status filter tabs
  activeStatusFilter = 'all';
  readonly statusTabs: InPageNavTab[] = [
    { id: 'all', label: 'All', icon: 'filter' },
    { id: 'Draft', label: 'Draft', icon: 'file' },
    { id: 'Sent', label: 'Sent', icon: 'paper-plane' },
  ];

  // Table columns configuration
  pitchColumns: TableColumn[] = [
    {
      key: 'title',
      label: 'Title',
      searchable: true,
      sortable: true,
      renderHtml: true,
      formatter: (pitch: any) => `<strong>${this.escapeHtml(pitch.title)}</strong>`,
      cardHeader: true
    },
    {
      key: 'description',
      label: 'Description',
      searchable: true,
      sortable: false,
      formatter: (pitch: any) => this.truncateText(pitch.description, 50)
    },
    {
      key: 'status',
      label: 'Status',
      searchable: false,
      sortable: false,
      renderHtml: true,
      formatter: (pitch: any) => {
        const status: SyncLicensingPitchStatus = pitch.status || 'Draft';
        const badgeClass = status === 'Sent' ? 'success' : 'secondary';
        return `<span class="badge bg-${badgeClass}">${status}</span>`;
      }
    },
    {
      key: 'songs',
      label: 'Songs',
      align: 'center',
      searchable: false,
      sortable: false,
      renderHtml: true,
      formatter: (pitch: any) => {
        const songs: any[] = pitch.songs || [];
        const warnSongs = songs.filter(s => this.getSongWarnings(s).length > 0);
        const validSongs = songs.filter(s => this.getSongWarnings(s).length === 0);

        const validTooltip = validSongs.map(s => this.escapeHtml(s.title)).join('&#10;');
        const checkSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#16a34a" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="display:inline-block;vertical-align:middle;margin-right:2px"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>`;
        let html = `<span title="${validTooltip}" style="display:inline-flex;align-items:center;gap:4px;cursor:default">${checkSvg}${validSongs.length}</span>`;

        if (warnSongs.length > 0) {
          const warnTooltip = warnSongs
            .map(s => `${this.escapeHtml(s.title)}: ${this.getSongWarnings(s).join(', ')}`)
            .join('&#10;');
          const warnSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#f59e0b" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="display:inline-block;vertical-align:middle;margin-right:2px"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`;
          html += ` <span title="${warnTooltip}" style="display:inline-flex;align-items:center;gap:4px;margin-left:8px;cursor:default">${warnSvg}${warnSongs.length}</span>`;
        }

        return this.sanitizer.bypassSecurityTrustHtml(html);
      }
    },
    {
      key: 'creator',
      label: 'Created By',
      searchable: false,
      sortable: false,
      renderHtml: true,
      formatter: (pitch: any) => {
        const name = this.getCreatorName(pitch);
        if (name === '-') return '-';
        const initials = this.getCreatorInitials(pitch);
        return this.sanitizer.bypassSecurityTrustHtml(`<span style="display:inline-flex;align-items:center;gap:6px">` +
          `<span style="flex-shrink:0;width:20px;height:20px;border-radius:50%;background:#e5e7eb;color:#6b7280;font-size:9px;font-weight:600;display:inline-flex;align-items:center;justify-content:center;line-height:1">${this.escapeHtml(initials)}</span>` +
          `<span>${this.escapeHtml(name)}</span>` +
          `</span>`);
      }
    },
    {
      key: 'createdAt',
      label: 'Created',
      searchable: false,
      sortable: true,
      formatter: (pitch: any) => {
        if (!pitch.createdAt) return '';
        return new Date(pitch.createdAt).toLocaleDateString('en-US', {
          year: 'numeric', month: 'short', day: 'numeric'
        });
      }
    }
  ];

  // Modal state
  showPitchModal = false;
  editingPitch: SyncLicensingPitch | null = null;
  pitchForm = {
    title: '',
    description: ''
  };
  selectedSongs: SongForPitch[] = [];
  savingPitch = false;

  // Song search
  songSearchQuery = '';
  songSearchResults: SongForPitch[] = [];
  searchingSongs = false;

  // AI recommendations
  recommendations: SongRecommendation[] = [];
  loadingRecommendations = false;
  recommendationsError = '';
  isAiMode = false;

  // Audio player state
  playerState: AudioPlayerState | null = null;

  headerActions: HeaderAction[] = [
    {
      icon: 'plus',
      label: 'New Pitch',
      handler: () => this.openCreateModal(),
      type: 'primary',
    }
  ];

  pitchActions: TableAction[] = [
    {
      icon: 'paper-plane',
      label: 'Mark as sent',
      hidden: (item) => item.status !== 'Draft',
      handler: (item) => this.updatePitchStatus(item, 'Sent')
    },
    {
      icon: 'music',
      label: 'Download Masters',
      hidden: (item) => !item.songs?.length,
      handler: (item) => this.downloadMasters(item)
    },
    {
      icon: 'file',
      label: 'Download Lyrics',
      hidden: (item) => !item.songs?.length,
      handler: (item) => this.downloadLyrics(item)
    },
    {
      icon: 'file',
      label: 'Download B-Sheet',
      hidden: (item) => !item.songs?.length,
      handler: (item) => this.downloadBSheet(item)
    },
    {
      icon: 'file',
      label: 'Download All',
      hidden: (item) => !item.songs?.length,
      handler: (item) => this.downloadAll(item)
    },
    {
      icon: 'edit',
      label: 'Edit',
      primary: true,
      handler: (item) => this.openEditModal(item)
    },
    {
      icon: 'trash',
      label: 'Delete',
      type: 'danger',
      handler: (item) => this.deletePitch(item)
    }
  ];

  // Download state - tracks which pitch/type combinations are currently downloading
  private downloadingSet = new Set<string>();
  openDownloadDropdownId: number | null = null;
  dropdownPosition: { top: number; right: number } | null = null;

  private subscriptions = new Subscription();
  private clickListener: ((event: MouseEvent) => void) | null = null;

  constructor(
    private syncLicensingService: SyncLicensingService,
    private notificationService: NotificationService,
    private confirmationService: ConfirmationService,
    private planLimitService: PlanLimitService,
    private route: ActivatedRoute,
    public audioPlayerService: AudioPlayerService,
    private sanitizer: DomSanitizer,
  ) {}

  ngOnInit(): void {
    this.subscriptions.add(
      this.audioPlayerService.state$.subscribe(state => this.playerState = state)
    );
    this.loadPitches();
    const openId = this.route.snapshot.queryParamMap.get('open');
    if (openId) {
      this.syncLicensingService.getPitch(+openId).subscribe({
        next: (res) => this.openEditModal(res.pitch),
        error: () => {}
      });
    }
  }

  ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
    this.closeDownloadDropdown();
  }

  onStatusTabChange(id: string): void {
    this.activeStatusFilter = id;
    this.loadPitches(1);
  }

  loadPitches(page: number = 1): void {
    this.loading = true;
    this.subscriptions.add(
      this.syncLicensingService.getPitches({
        page,
        filters: this.currentFilters,
        sort_field: this.currentSort?.column,
        sort_order: this.currentSort?.direction,
        status: this.activeStatusFilter !== 'all' ? this.activeStatusFilter : undefined,
      }).subscribe({
        next: (response) => {
          this.pitches = response.pitches;
          this.pagination = {
            current_page: response.pagination.page,
            total_pages: response.pagination.totalPages,
            total_count: response.pagination.total,
            per_page: response.pagination.limit,
            has_next: response.pagination.page < response.pagination.totalPages,
            has_prev: response.pagination.page > 1
          };
          this.loading = false;
        },
        error: (error) => {
          console.error('Failed to load pitches:', error);
          this.notificationService.showError('Failed to load sync licensing pitches');
          this.loading = false;
        }
      })
    );
  }

  onPageChange(page: number): void {
    this.loadPitches(page);
  }

  onFiltersChange(filters: SearchFilters): void {
    this.currentFilters = filters;
    this.loadPitches(1);
  }

  onSortChange(sort: SortInfo | null): void {
    this.currentSort = sort;
    this.loadPitches(1);
  }

  async openCreateModal(): Promise<void> {
    const blocked = await this.planLimitService.checkLimit('sync_pitches');
    if (blocked) return;
    this.editingPitch = null;
    this.pitchForm = { title: '', description: '' };
    this.selectedSongs = [];
    this.songSearchQuery = '';
    this.songSearchResults = [];
    this.recommendations = [];
    this.recommendationsError = '';
    this.isAiMode = false;
    this.showPitchModal = true;
  }

  openEditModal(pitch: SyncLicensingPitch): void {
    this.editingPitch = pitch;
    this.pitchForm = {
      title: pitch.title,
      description: pitch.description || ''
    };
    this.selectedSongs = [...(pitch.songs || [])];
    this.songSearchQuery = '';
    this.songSearchResults = [];
    this.recommendations = [];
    this.recommendationsError = '';
    this.isAiMode = false;
    this.showPitchModal = true;
  }

  closeModal(): void {
    this.showPitchModal = false;
    this.editingPitch = null;
    this.pitchForm = { title: '', description: '' };
    this.selectedSongs = [];
    this.recommendations = [];
    this.recommendationsError = '';
    this.isAiMode = false;
  }

  toggleAiMode(): void {
    if (this.isAiMode) {
      this.isAiMode = false;
      return;
    }
    this.isAiMode = true;
    this.songSearchResults = [];
    // Only fetch if we don't already have results
    if (this.recommendations.length === 0 && !this.loadingRecommendations) {
      this.getRecommendations();
    }
  }

  onSearchInput(): void {
    this.isAiMode = false;
    this.searchSongs();
  }

  getRecommendations(): void {
    this.loadingRecommendations = true;
    this.recommendationsError = '';
    this.recommendations = [];

    const arg = this.editingPitch
      ? this.editingPitch.id
      : { title: this.pitchForm.title, description: this.pitchForm.description };

    this.subscriptions.add(
      this.syncLicensingService.getPitchRecommendations(arg).subscribe({
        next: (res) => {
          this.recommendations = res.recommendations;
          this.loadingRecommendations = false;
          if (this.recommendations.length === 0) {
            if (res.insufficient_context) {
              this.recommendationsError = 'The pitch title and description don\'t provide enough detail to make confident recommendations. Try adding more specific information about the mood, setting, or style you\'re looking for.';
            } else {
              this.recommendationsError = 'No songs matched with sufficient confidence. Make sure your songs have AI summaries generated, or try refining the pitch description.';
            }
          }
        },
        error: (err) => {
          this.loadingRecommendations = false;
          this.recommendationsError = err?.error?.error || 'Failed to get recommendations.';
        }
      })
    );
  }

  addRecommendedSong(rec: SongRecommendation): void {
    if (this.selectedSongs.find(s => s.id === rec.song_id)) return;
    this.selectedSongs.push({
      id: rec.song_id,
      title: rec.title,
      isrc: rec.isrc ?? undefined,
      lyrics: rec.lyrics ?? undefined,
      audio_key: rec.audio_key,
      audio_scale: rec.audio_scale,
      audio_energy: rec.audio_energy,
      audio_danceability: rec.audio_danceability,
      audio_loudness: rec.audio_loudness,
      audio_mood: rec.audio_mood,
      authors: rec.authors,
      composers: rec.composers,
      release: rec.release ?? undefined,
    });
  }

  isRecommendedSongSelected(rec: SongRecommendation): boolean {
    return !!this.selectedSongs.find(s => s.id === rec.song_id);
  }

  searchSongs(): void {
    if (this.songSearchQuery.trim().length < 2) {
      this.songSearchResults = [];
      return;
    }

    this.searchingSongs = true;
    this.subscriptions.add(
      this.syncLicensingService.searchSongs(this.songSearchQuery).subscribe({
        next: (response) => {
          // Filter out already selected songs
          const selectedIds = new Set(this.selectedSongs.map(s => s.id));
          this.songSearchResults = response.songs.filter(s => !selectedIds.has(s.id));
          this.searchingSongs = false;
        },
        error: (error) => {
          console.error('Failed to search songs:', error);
          this.searchingSongs = false;
        }
      })
    );
  }

  addSong(song: SongForPitch): void {
    if (!this.selectedSongs.find(s => s.id === song.id)) {
      this.selectedSongs.push(song);
      // Remove from search results
      this.songSearchResults = this.songSearchResults.filter(s => s.id !== song.id);
    }
  }

  removeSong(song: SongForPitch): void {
    this.selectedSongs = this.selectedSongs.filter(s => s.id !== song.id);
  }

  savePitch(): void {
    if (!this.pitchForm.title.trim()) {
      this.notificationService.showError('Title is required');
      return;
    }

    this.savingPitch = true;
    const songIds = this.selectedSongs.map(s => s.id);

    if (this.editingPitch) {
      // Update existing pitch
      this.subscriptions.add(
        this.syncLicensingService.updatePitch(this.editingPitch.id, {
          title: this.pitchForm.title,
          description: this.pitchForm.description,
          song_ids: songIds
        }).subscribe({
          next: () => {
            this.notificationService.showSuccess('Pitch updated successfully');
            this.closeModal();
            this.loadPitches(this.pagination?.current_page || 1);
            this.savingPitch = false;
          },
          error: (error) => {
            console.error('Failed to update pitch:', error);
            this.notificationService.showError('Failed to update pitch');
            this.savingPitch = false;
          }
        })
      );
    } else {
      // Create new pitch
      this.subscriptions.add(
        this.syncLicensingService.createPitch({
          title: this.pitchForm.title,
          description: this.pitchForm.description,
          song_ids: songIds
        }).subscribe({
          next: () => {
            this.notificationService.showSuccess('Pitch created successfully');
            this.closeModal();
            this.loadPitches();
            this.savingPitch = false;
          },
          error: (error) => {
            this.savingPitch = false;
            if (this.planLimitService.handleLimitError(error)) {
              this.closeModal();
              return;
            }
            console.error('Failed to create pitch:', error);
            this.notificationService.showError('Failed to create pitch');
          }
        })
      );
    }
  }

  updatePitchStatus(pitch: SyncLicensingPitch, status: SyncLicensingPitchStatus): void {
    this.subscriptions.add(
      this.syncLicensingService.updatePitch(pitch.id, { status }).subscribe({
        next: () => this.loadPitches(this.pagination?.current_page || 1),
        error: () => this.notificationService.showError('Failed to update pitch status.'),
      })
    );
  }

  async deletePitch(pitch: SyncLicensingPitch): Promise<void> {
    const confirmed = await this.confirmationService.confirm({
      title: 'Delete Pitch',
      message: `Are you sure you want to delete "${pitch.title}"?`,
      warning: 'This action cannot be undone.',
      confirmText: 'Delete',
      cancelText: 'Cancel',
      type: 'danger'
    });

    if (!confirmed) return;

    this.subscriptions.add(
      this.syncLicensingService.updatePitch(pitch.id, { status: 'Deleted' }).subscribe({
        next: () => {
          this.notificationService.showSuccess('Pitch deleted successfully');
          this.loadPitches(this.pagination?.current_page || 1);
        },
        error: (error) => {
          console.error('Failed to delete pitch:', error);
          this.notificationService.showError('Failed to delete pitch');
        }
      })
    );
  }

  downloadMasters(pitch: SyncLicensingPitch): void {
    if (!pitch.songs?.length) {
      this.notificationService.showError('No songs in this pitch');
      return;
    }

    const key = `${pitch.id}-masters`;
    this.downloadingSet.add(key);

    this.subscriptions.add(
      this.syncLicensingService.downloadMasters(pitch).subscribe({
        next: () => this.downloadingSet.delete(key),
        error: (error) => {
          console.error('Failed to download masters:', error);
          this.notificationService.showError(
            error.status === 404 ? 'No songs with master audio found in this pitch' : 'Failed to download masters'
          );
          this.downloadingSet.delete(key);
        }
      })
    );
  }

  downloadLyrics(pitch: SyncLicensingPitch): void {
    if (!pitch.songs?.length) {
      this.notificationService.showError('No songs in this pitch');
      return;
    }

    const key = `${pitch.id}-lyrics`;
    this.downloadingSet.add(key);

    this.subscriptions.add(
      this.syncLicensingService.downloadLyrics(pitch).subscribe({
        next: () => this.downloadingSet.delete(key),
        error: (error) => {
          console.error('Failed to download lyrics:', error);
          this.notificationService.showError(
            error.status === 404 ? 'No songs with lyrics found in this pitch' : 'Failed to download lyrics'
          );
          this.downloadingSet.delete(key);
        }
      })
    );
  }

  downloadBSheet(pitch: SyncLicensingPitch): void {
    if (!pitch.songs?.length) {
      this.notificationService.showError('No songs in this pitch');
      return;
    }

    const key = `${pitch.id}-bsheet`;
    this.downloadingSet.add(key);

    this.subscriptions.add(
      this.syncLicensingService.downloadBSheet(pitch).subscribe({
        next: () => this.downloadingSet.delete(key),
        error: (error) => {
          console.error('Failed to download B-Sheet:', error);
          this.notificationService.showError(
            error.status === 404 ? 'No songs found in this pitch' : 'Failed to download B-Sheet'
          );
          this.downloadingSet.delete(key);
        }
      })
    );
  }

  downloadAll(pitch: SyncLicensingPitch): void {
    if (!pitch.songs?.length) {
      this.notificationService.showError('No songs in this pitch');
      return;
    }

    this.downloadMasters(pitch);
    this.downloadLyrics(pitch);
    this.downloadBSheet(pitch);
  }

  // Methods that use the stored dropdown pitch ID
  private getOpenPitch(): SyncLicensingPitch | null {
    if (!this.openDownloadDropdownId) return null;
    return this.pitches.find(p => p.id === this.openDownloadDropdownId) || null;
  }

  downloadMastersById(): void {
    const pitch = this.getOpenPitch();
    if (pitch) this.downloadMasters(pitch);
  }

  downloadLyricsById(): void {
    const pitch = this.getOpenPitch();
    if (pitch) this.downloadLyrics(pitch);
  }

  downloadBSheetById(): void {
    const pitch = this.getOpenPitch();
    if (pitch) this.downloadBSheet(pitch);
  }

  downloadAllById(): void {
    const pitch = this.getOpenPitch();
    if (pitch) this.downloadAll(pitch);
  }

  isDownloading(pitchId: number): boolean {
    return this.downloadingSet.has(`${pitchId}-masters`) ||
           this.downloadingSet.has(`${pitchId}-lyrics`) ||
           this.downloadingSet.has(`${pitchId}-bsheet`);
  }

  toggleDownloadDropdown(event: MouseEvent, pitchId: number, buttonElement: HTMLElement): void {
    event.stopPropagation();
    if (this.openDownloadDropdownId === pitchId) {
      this.closeDownloadDropdown();
    } else {
      this.openDownloadDropdownId = pitchId;
      // Calculate position based on button location
      const rect = buttonElement.getBoundingClientRect();

      // Calculate right position from viewport's right edge
      // This aligns the dropdown's right edge with the button's right edge
      const rightFromViewport = window.innerWidth - rect.right;

      this.dropdownPosition = {
        top: rect.bottom + 4,
        right: rightFromViewport
      };
      // Add click listener to close dropdown when clicking outside
      setTimeout(() => {
        this.clickListener = (e: MouseEvent) => {
          this.closeDownloadDropdown();
        };
        document.addEventListener('click', this.clickListener);
      });
    }
  }

  closeDownloadDropdown(): void {
    this.openDownloadDropdownId = null;
    this.dropdownPosition = null;
    if (this.clickListener) {
      document.removeEventListener('click', this.clickListener);
      this.clickListener = null;
    }
  }

  // Helpers
  private escapeHtml(text: string): string {
    return (text ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#x27;');
  }

  truncateText(text: string | undefined, maxLength: number): string {
    if (!text) return '-';
    if (text.length <= maxLength) return text;
    return text.substring(0, maxLength) + '...';
  }

  getCreatorName(pitch: SyncLicensingPitch): string {
    if (!pitch.creator) return '-';
    const { first_name, last_name, username } = pitch.creator;
    if (first_name || last_name) {
      return `${first_name || ''} ${last_name || ''}`.trim();
    }
    return username || '-';
  }

  getCreatorInitials(pitch: SyncLicensingPitch): string {
    if (!pitch.creator) return '?';
    const { first_name, last_name, username } = pitch.creator;
    if (first_name && last_name) return (first_name[0] + last_name[0]).toUpperCase();
    if (first_name) return first_name[0].toUpperCase();
    if (last_name) return last_name[0].toUpperCase();
    return (username?.[0] ?? '?').toUpperCase();
  }

  getArtistNames(song: SongForPitch | SongRecommendation): string {
    if (!song.release?.artists?.length) return 'Unknown Artist';
    return song.release.artists.map((a: any) => a.name).join(', ');
  }

  getSongWarnings(song: SongForPitch | SongRecommendation): string[] {
    const warnings: string[] = [];
    if (!song.isrc) warnings.push('No ISRC');
    if (!song.lyrics) warnings.push('No lyrics');
    if (!song.authors?.length) warnings.push('No authors');
    if (!song.composers?.length) warnings.push('No composers');
    return warnings;
  }

  getPitchWarnings(pitch: SyncLicensingPitch): string {
    if (!pitch.songs?.length) return '';

    const songWarnings: string[] = [];
    for (const song of pitch.songs) {
      const warnings = this.getSongWarnings(song);
      if (warnings.length) {
        songWarnings.push(`${song.title}: ${warnings.join(', ')}`);
      }
    }
    return songWarnings.join('\n');
  }

  getPitchWarnCount(pitch: SyncLicensingPitch): number {
    return (pitch.songs || []).filter(s => this.getSongWarnings(s).length > 0).length;
  }

  getValidSongCount(pitch: SyncLicensingPitch): number {
    return (pitch.songs || []).filter(s => this.getSongWarnings(s).length === 0).length;
  }

  hasPitchWarnings(pitch: SyncLicensingPitch): boolean {
    if (!pitch.songs?.length) return false;
    return pitch.songs.some(song => this.getSongWarnings(song).length > 0);
  }

  getAudioChips(song: SongForPitch | SongRecommendation): string[] {
    const chips: string[] = [];
    if (song.audio_key) {
      const scale = song.audio_scale ? ` ${song.audio_scale.charAt(0).toUpperCase() + song.audio_scale.slice(1)}` : '';
      chips.push(`${song.audio_key}${scale}`);
    }
    if (song.audio_energy != null) {
      const energyLabel = song.audio_energy > 0.7 ? 'High Energy' : song.audio_energy > 0.35 ? 'Mid Energy' : 'Low Energy';
      chips.push(energyLabel);
    }
    if (song.audio_danceability != null) {
      const danceLabel = song.audio_danceability > 1.5 ? 'Very Danceable' : song.audio_danceability > 0.8 ? 'Danceable' : 'Not Danceable';
      chips.push(danceLabel);
    }
    if (song.audio_loudness != null) chips.push(`${song.audio_loudness.toFixed(1)} dB`);
    if (song.audio_mood && typeof song.audio_mood === 'object') {
      const topMood = Object.entries(song.audio_mood as Record<string, number>)
        .sort((a, b) => b[1] - a[1])[0];
      if (topMood && topMood[1] > 0.4) {
        chips.push(topMood[0].charAt(0).toUpperCase() + topMood[0].slice(1));
      }
    }
    return chips;
  }

  formatAudioFeatures(song: SongForPitch | SongRecommendation): string {
    return this.getAudioChips(song).join(' · ');
  }

  getSongId(song: SongForPitch | SongRecommendation): number {
    return (song as SongForPitch).id ?? (song as SongRecommendation).song_id;
  }

  hasSongAudio(song: SongForPitch | SongRecommendation): boolean {
    return !!(song as any).audio_file_mp3;
  }

  toggleSongPlay(event: MouseEvent, song: SongForPitch | SongRecommendation): void {
    event.stopPropagation();
    const id = this.getSongId(song);
    const track = {
      id,
      audio_file: (song as any).audio_file_mp3 || 'present',
      title: song.title,
      artist_name: song.release?.artists?.[0]?.name,
    };
    this.audioPlayerService.togglePlay(track);
  }

  isSongPlaying(song: SongForPitch | SongRecommendation): boolean {
    return this.playerState?.playingSongId === this.getSongId(song);
  }

  isSongLoading(song: SongForPitch | SongRecommendation): boolean {
    return this.playerState?.loadingSongId === this.getSongId(song);
  }

  formatDuration(seconds: number | undefined): string {
    if (!seconds) return '-';
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  }

  // TrackBy functions for *ngFor performance
  trackByPitchId(index: number, pitch: SyncLicensingPitch): number {
    return pitch.id;
  }

  trackBySongId(index: number, song: SongForPitch): number {
    return song.id;
  }
}
