import { Component, Input, Output, EventEmitter, OnInit, OnChanges, OnDestroy, SecurityContext, HostListener } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { Subscription } from 'rxjs';
import { HttpEventType } from '@angular/common/http';
import { Release, ReleaseService } from '../../../../services/release.service';
import { SongService } from '../../../../services/song.service';
import { AudioPlayerService } from '../../../../services/audio-player.service';
import { downloadFromResponse } from '../../../../utils/file-utils';
import JsBarcode from 'jsbarcode';
import { IconComponent } from '../../../../components/shared/icon/icon.component';
import { FloatingActionBarComponent } from '../../../../components/shared/floating-action-bar/floating-action-bar.component';
import { SongFormComponent } from '../song-form/song-form.component';
import { QuillModule } from 'ngx-quill';
import { PlanLimitService } from '../../../../services/plan-limit.service';

@Component({
  selector: 'app-release-view',
  standalone: true,
  imports: [CommonModule, FormsModule, QuillModule, IconComponent, FloatingActionBarComponent, SongFormComponent],
  templateUrl: './release-view.component.html',
  styleUrl: './release-view.component.scss'
})
export class ReleaseViewComponent implements OnInit, OnChanges, OnDestroy {
  @Input() release: Release | null = null;
  @Input() isAdmin: boolean = false;
  @Input() isArtistRestricted: boolean = false;
  @Output() alertMessage = new EventEmitter<{type: 'success' | 'error', message: string}>();
  @Output() releaseSubmitted = new EventEmitter<Release>();
  @Output() releaseUpdated = new EventEmitter<Release>();

  // Song form state (admin only)
  showSongForm = false;
  editingSong: any = null;
  submittingSong = false;

  // Add existing song picker state (admin only)
  showExistingSongPicker = false;
  existingSongSearchQuery = '';
  existingSongSearchResults: any[] = [];
  existingSongSearchLoading = false;

  // Audio player state (synced from service)
  playingSongId: number | null = null;
  loadingSongId: number | null = null;
  pausedSongId: number | null = null;

  // Download masters state
  downloadingMasters = false;

  // Download MP3s state
  downloadingMp3s = false;

  // Per-song download state
  downloadingSongMaster: { [songId: number]: boolean } = {};
  downloadingSongMp3: { [songId: number]: boolean } = {};

  // Per-song upload state (admin only)
  uploadProgress: { [songId: number]: number } = {};

  isUploading(songId: number | undefined): boolean {
    return songId !== undefined && songId in this.uploadProgress;
  }

  getUploadProgress(songId: number): number {
    return this.uploadProgress[songId] ?? 0;
  }

  // Download priority pitch state
  downloadingPriorityPitch = false;

  // Submit release state
  submittingRelease = false;

  // Masters dropdown state
  mastersDropdownOpen = false;

  // Mobile kebab menu state
  kebabOpen = false;

  // Track kebab menu state
  openTrackKebabItem: any = null;
  trackKebabPosition: { top: number; right: number } | null = null;
  private readonly scrollCloseHandler = () => this.closeTrackKebab();

  // Lyrics modal state
  lyricsModalSong: any = null;
  lyricsCopied = false;

  // Expand/collapse state for long text fields
  descriptionExpanded = false;
  linerNotesExpanded = false;

  // Mobile track expand state
  expandedTrackIds = new Set<number>();

  // Inline editing state
  editingRelease: any = {};
  editingFields: Set<string> = new Set();
  dirtyFields: Set<string> = new Set();
  private fieldOriginals: Map<string, any> = new Map();
  private savedRelease: Release | null = null;
  saving = false;

  // Artist splits editing state (admin only)
  editingArtistSplits: Array<{
    artist_id: number;
    streaming_royalty_percentage: number;
    sync_royalty_percentage: number;
    download_royalty_percentage: number;
    physical_royalty_percentage: number;
  }> = [];
  splitsDirty = false;
  selectedCoverArt: File | null = null;
  coverArtPreview: string | null = null;

  // Char limits for rich text fields
  descriptionCharLimit = 5000;
  descriptionCharCount = 0;
  linerNotesCharLimit = 5000;
  linerNotesCharCount = 0;

  quillConfig = {
    toolbar: [
      ['bold', 'italic'],
      [{ 'list': 'ordered' }, { 'list': 'bullet' }],
      ['clean']
    ]
  };

  statusOptions: Array<'Draft' | 'For Submission' | 'Pending' | 'Live' | 'Taken Down'> = [
    'Draft', 'For Submission', 'Pending', 'Live', 'Taken Down'
  ];

  private subscription: Subscription | null = null;

  startEditing(field: string): void {
    this.fieldOriginals.set(field, this.editingRelease[field]);
    this.editingFields.add(field);
  }

  onSplitChange(): void {
    this.splitsDirty = true;
    this.dirtyFields.add('splits');
  }

  private initEditingArtistSplits(release: Release): void {
    this.editingArtistSplits = (release.artists ?? []).map(a => ({
      artist_id: a.id,
      streaming_royalty_percentage: Math.round((a.ReleaseArtist?.streaming_royalty_percentage ?? 0) * 100),
      sync_royalty_percentage: Math.round((a.ReleaseArtist?.sync_royalty_percentage ?? 0) * 100),
      download_royalty_percentage: Math.round((a.ReleaseArtist?.download_royalty_percentage ?? 0) * 100),
      physical_royalty_percentage: Math.round((a.ReleaseArtist?.physical_royalty_percentage ?? 0) * 100),
    }));
    this.splitsDirty = false;
  }

  stopEditing(field: string): void {
    this.fieldOriginals.delete(field);
    this.editingFields.delete(field);
    const savedValue = this.savedRelease ? (this.savedRelease as any)[field] : undefined;
    const currentValue = this.editingRelease[field];
    if (currentValue !== savedValue) {
      this.dirtyFields.add(field);
    } else {
      this.dirtyFields.delete(field);
    }
  }

  cancelEditing(field: string): void {
    if (this.fieldOriginals.has(field)) {
      this.editingRelease[field] = this.fieldOriginals.get(field);
      if (field === 'description') {
        this.descriptionCharCount = this.getPlainTextLength(this.editingRelease.description || '');
      }
      if (field === 'liner_notes') {
        this.linerNotesCharCount = this.getPlainTextLength(this.editingRelease.liner_notes || '');
      }
      this.fieldOriginals.delete(field);
    }
    this.editingFields.delete(field);
    const savedValue = this.savedRelease ? (this.savedRelease as any)[field] : undefined;
    const currentValue = this.editingRelease[field];
    if (currentValue !== savedValue) {
      this.dirtyFields.add(field);
    } else {
      this.dirtyFields.delete(field);
    }
  }

  isEditing(field: string): boolean {
    return this.editingFields.has(field);
  }

  hasDirtyFields(): boolean {
    return this.dirtyFields.size > 0 || this.selectedCoverArt !== null;
  }

  inputWidth(value: string | undefined, placeholder: string = ''): string {
    const len = Math.max(value?.length || 0, placeholder.length, 10);
    return (len + 4) + 'ch';
  }

  private getPlainTextLength(html: string): number {
    if (!html) return 0;
    const temp = document.createElement('div');
    temp.innerHTML = html;
    const text = temp.textContent || temp.innerText || '';
    return text.replace(/\n$/, '').length;
  }

  onDescriptionChanged(event: any): void {
    const text = event.text ? event.text.replace(/\n$/, '') : '';
    this.descriptionCharCount = text.length;
  }

  onLinerNotesChanged(event: any): void {
    const text = event.text ? event.text.replace(/\n$/, '') : '';
    this.linerNotesCharCount = text.length;
  }

  async onCoverArtSelected(event: any): Promise<void> {
    const file = event.target.files?.[0];
    if (!file) return;
    const allowedTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/gif'];
    if (!allowedTypes.includes(file.type)) {
      this.alertMessage.emit({ type: 'error', message: 'Please select a valid image file (JPEG, PNG, or GIF).' });
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      this.alertMessage.emit({ type: 'error', message: 'File size must be less than 5 MB.' });
      return;
    }
    const storageResult = await this.planLimitService.checkStorageLimit(file.size);
    if (storageResult === 'blocked_admin') {
      this.planLimitService.showUpgradeModal({ limit_type: 'storage' });
      return;
    }
    if (storageResult === 'blocked_nonadmin') {
      this.alertMessage.emit({ type: 'error', message: 'Not enough storage. Select smaller files or contact your label representative for support.' });
      return;
    }
    this.selectedCoverArt = file;
    const reader = new FileReader();
    reader.onload = (e) => {
      if (e.target?.result) {
        this.coverArtPreview = e.target.result as string;
      }
    };
    reader.readAsDataURL(file);
  }

  async saveRelease(): Promise<void> {
    if (!this.release) return;

    if ((this.editingRelease.catalog_no || '').length > 6) {
      this.alertMessage.emit({ type: 'error', message: 'Catalog number cannot exceed 6 characters.' });
      return;
    }
    if (this.descriptionCharCount > this.descriptionCharLimit) {
      this.alertMessage.emit({ type: 'error', message: `Description exceeds the ${this.descriptionCharLimit.toLocaleString()} character limit.` });
      return;
    }
    if (this.linerNotesCharCount > this.linerNotesCharLimit) {
      this.alertMessage.emit({ type: 'error', message: `Liner notes exceed the ${this.linerNotesCharLimit.toLocaleString()} character limit.` });
      return;
    }

    // Check release limit when transitioning from a free status (Draft, For Submission, Taken Down)
    // into a counted status (Live, Pending).
    const freeStatuses = ['Draft', 'For Submission', 'Taken Down'];
    const countedStatuses = ['Live', 'Pending'];
    if (freeStatuses.includes(this.release.status) && countedStatuses.includes(this.editingRelease.status)) {
      for (const artist of this.release.artists ?? []) {
        const blocked = await this.planLimitService.checkLimit('releases_per_artist', artist.id);
        if (blocked) return;
      }
    }

    this.saving = true;

    const payload: any = {
      title: this.editingRelease.title,
      catalog_no: this.editingRelease.catalog_no,
      UPC: this.editingRelease.UPC ?? '',
      release_date: this.editingRelease.release_date,
      status: this.editingRelease.status,
      description: this.editingRelease.description ?? '',
      liner_notes: this.editingRelease.liner_notes ?? '',
      spotify_link: this.editingRelease.spotify_link ?? '',
      apple_music_link: this.editingRelease.apple_music_link ?? '',
      youtube_link: this.editingRelease.youtube_link ?? '',
    };

    if (this.splitsDirty && this.editingArtistSplits.length > 0) {
      payload.artists = this.editingArtistSplits.map(a => ({
        artist_id: a.artist_id,
        streaming_royalty_percentage: a.streaming_royalty_percentage / 100,
        sync_royalty_percentage: a.sync_royalty_percentage / 100,
        download_royalty_percentage: a.download_royalty_percentage / 100,
        physical_royalty_percentage: a.physical_royalty_percentage / 100,
      }));
    }

    if (this.selectedCoverArt) {
      payload.cover_art = this.selectedCoverArt;
    }

    this.releaseService.updateRelease(this.release.id, payload).subscribe({
      next: (response) => {
        this.saving = false;
        this.savedRelease = { ...response.release };
        this.editingRelease = { ...response.release };
        this.dirtyFields.clear();
        this.editingFields.clear();
        this.fieldOriginals.clear();
        this.selectedCoverArt = null;
        this.coverArtPreview = null;
        this.initEditingArtistSplits(response.release);
        this.descriptionCharCount = this.getPlainTextLength(response.release.description || '');
        this.linerNotesCharCount = this.getPlainTextLength(response.release.liner_notes || '');
        this.releaseUpdated.emit(response.release);
        this.alertMessage.emit({ type: 'success', message: 'Release updated successfully!' });
      },
      error: (error) => {
        this.saving = false;
        if (this.planLimitService.handleLimitError(error)) return;
        const msg = error.error?.error || 'Failed to save release.';
        this.alertMessage.emit({ type: 'error', message: msg });
      }
    });
  }

  constructor(
    private audioPlayerService: AudioPlayerService,
    private sanitizer: DomSanitizer,
    private releaseService: ReleaseService,
    private songService: SongService,
    private planLimitService: PlanLimitService
  ) {}

  @HostListener('document:click')
  onDocumentClick(): void {
    this.closeTrackKebab();
  }

  ngOnInit(): void {
    this.subscription = this.audioPlayerService.state$.subscribe(state => {
      this.playingSongId = state.playingSongId;
      this.loadingSongId = state.loadingSongId;
      this.pausedSongId = state.pausedSongId;
    });
    document.addEventListener('scroll', this.scrollCloseHandler, true);
    if (this.release) {
      this.editingRelease = { ...this.release };
      this.savedRelease = { ...this.release };
      this.descriptionCharCount = this.getPlainTextLength(this.release.description || '');
      this.linerNotesCharCount = this.getPlainTextLength(this.release.liner_notes || '');
      this.initEditingArtistSplits(this.release);
    }
  }

  ngOnChanges(): void {
    if (this.release) {
      this.editingRelease = { ...this.release };
      this.savedRelease = { ...this.release };
      this.descriptionCharCount = this.getPlainTextLength(this.release.description || '');
      this.linerNotesCharCount = this.getPlainTextLength(this.release.liner_notes || '');
      this.dirtyFields.clear();
      this.editingFields.clear();
      this.fieldOriginals.clear();
      this.selectedCoverArt = null;
      this.coverArtPreview = null;
      this.initEditingArtistSplits(this.release);
    }
  }

  ngOnDestroy(): void {
    if (this.subscription) {
      this.subscription.unsubscribe();
    }
    document.removeEventListener('scroll', this.scrollCloseHandler, true);
    document.body.classList.remove('modal-open');
    this.autoscanModalOpen = false;
  }

  getStatusBadgeClass(status: string): string {
    switch (status) {
      case 'Live':
        return 'badge-success';
      case 'For Submission':
        return 'badge-info';
      case 'Pending':
        return 'badge-warning';
      case 'Draft':
        return 'badge-secondary';
      case 'Taken Down':
        return 'badge-danger';
      default:
        return 'badge-secondary';
    }
  }

  formatDuration(seconds: number | undefined): string {
    if (!seconds) return '--:--';
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  }

  formatDate(dateString: string): string {
    if (!dateString) return '';
    const date = new Date(dateString);
    return date.toLocaleDateString('en-US', { 
      year: 'numeric', 
      month: 'long', 
      day: 'numeric' 
    });
  }

  /**
   * Sanitize HTML content to prevent XSS attacks.
   * Uses Angular's DomSanitizer.sanitize() to actually sanitize the content,
   * stripping dangerous elements and attributes while preserving safe HTML.
   */
  sanitizeHtml(content: string | undefined): SafeHtml | string {
    if (!content) return '';
    // Normalize non-breaking spaces (\u00A0) to regular spaces for proper text wrapping
    // Quill editor inserts these Unicode characters which prevent word wrap
    content = content.replace(/\u00A0/g, ' ');
    // Use SecurityContext.HTML to properly sanitize the content
    // This strips dangerous elements like <script> while preserving safe HTML
    return this.sanitizer.sanitize(SecurityContext.HTML, content) || '';
  }

  getRoyaltyDisplay(artist: any): string {
    const royalty = artist.ReleaseArtist;
    if (!royalty) return 'N/A';
    
    // Convert from decimal (0-1) to percentage (0-100)
    const streaming = (royalty.streaming_royalty_percentage || 0) * 100;
    return `${streaming.toFixed(0)}%`;
  }

  hasStreamingLinks(): boolean {
    return !!(this.editingRelease?.spotify_link || this.editingRelease?.apple_music_link || this.editingRelease?.youtube_link);
  }

  // Get the primary artist name for the release
  private getArtistName(): string {
    if (this.release?.artists && this.release.artists.length > 0) {
      return this.release.artists[0].name;
    }
    return '';
  }

  toggleTrackKebab(song: any, event: Event): void {
    event.stopPropagation();
    if (this.openTrackKebabItem === song) {
      this.closeTrackKebab();
    } else {
      const btn = (event.target as HTMLElement).closest('.kebab-btn') as HTMLElement;
      const rect = btn.getBoundingClientRect();
      this.openTrackKebabItem = song;
      this.trackKebabPosition = {
        top: rect.bottom + 2,
        right: document.documentElement.clientWidth - rect.right
      };
    }
  }

  toggleTrackExpand(songId: number): void {
    if (this.expandedTrackIds.has(songId)) {
      this.expandedTrackIds.delete(songId);
    } else {
      this.expandedTrackIds.add(songId);
    }
  }

  closeTrackKebab(): void {
    this.openTrackKebabItem = null;
    this.trackKebabPosition = null;
  }

  openLyricsModal(song: any): void {
    this.lyricsModalSong = song;
    document.body.classList.add('modal-open');
  }

  closeLyricsModal(): void {
    this.lyricsModalSong = null;
    this.lyricsCopied = false;
    document.body.classList.remove('modal-open');
  }

  copiedLink: string | null = null;

  // Autoscan state
  autoscanLoading = false;
  autoscanModalOpen = false;
  autoscanResults: { spotify_link?: string; apple_music_link?: string; youtube_link?: string } = {};
  autoscanSelected: { spotify_link: boolean; apple_music_link: boolean; youtube_link: boolean } = {
    spotify_link: true,
    apple_music_link: true,
    youtube_link: true,
  };

  confirmStatus(): void {
    const previousStatus = this.savedRelease?.status ?? this.release?.status;
    const newStatus = this.editingRelease.status;
    this.stopEditing('status');

    if (
      previousStatus === 'Pending' &&
      newStatus === 'Live' &&
      (!this.editingRelease.spotify_link || !this.editingRelease.apple_music_link || !this.editingRelease.youtube_link)
    ) {
      this.onAutoscan();
    }
  }

  onAutoscan(): void {
    if (!this.release || this.autoscanLoading) return;
    this.autoscanLoading = true;
    this.releaseService.autoscanLinks(this.release.id).subscribe({
      next: (response) => {
        this.autoscanLoading = false;
        this.autoscanResults = response.results || {};
        this.autoscanSelected = {
          spotify_link: !!this.autoscanResults.spotify_link,
          apple_music_link: !!this.autoscanResults.apple_music_link,
          youtube_link: !!this.autoscanResults.youtube_link,
        };
        if (!this.autoscanResults.spotify_link && !this.autoscanResults.apple_music_link && !this.autoscanResults.youtube_link) {
          this.alertMessage.emit({ type: 'error', message: 'No links found for this release. Try editing the title or artist name for better results.' });
          return;
        }
        this.autoscanModalOpen = true;
        document.body.classList.add('modal-open');
      },
      error: () => {
        this.autoscanLoading = false;
        this.alertMessage.emit({ type: 'error', message: 'Failed to scan for links. Please try again.' });
      }
    });
  }

  applyAutoscanLinks(): void {
    if (this.autoscanSelected.spotify_link && this.autoscanResults.spotify_link) {
      this.editingRelease.spotify_link = this.autoscanResults.spotify_link;
      this.dirtyFields.add('spotify_link');
    }
    if (this.autoscanSelected.apple_music_link && this.autoscanResults.apple_music_link) {
      this.editingRelease.apple_music_link = this.autoscanResults.apple_music_link;
      this.dirtyFields.add('apple_music_link');
    }
    if (this.autoscanSelected.youtube_link && this.autoscanResults.youtube_link) {
      this.editingRelease.youtube_link = this.autoscanResults.youtube_link;
      this.dirtyFields.add('youtube_link');
    }
    this.closeAutoscanModal();
  }

  closeAutoscanModal(): void {
    this.autoscanModalOpen = false;
    document.body.classList.remove('modal-open');
  }

  hasAutoscanSelection(): boolean {
    return (this.autoscanSelected.spotify_link && !!this.autoscanResults.spotify_link) ||
           (this.autoscanSelected.apple_music_link && !!this.autoscanResults.apple_music_link) ||
           (this.autoscanSelected.youtube_link && !!this.autoscanResults.youtube_link);
  }

  onAddTrack(): void {
    this.editingSong = null;
    this.showSongForm = true;
  }

  onAddExistingSong(): void {
    this.showExistingSongPicker = true;
    this.existingSongSearchResults = [];
    this.existingSongSearchQuery = '';
  }

  onSearchExistingSongs(query: string): void {
    this.existingSongSearchQuery = query;
    if (!query.trim() || !this.release?.id) return;
    this.existingSongSearchLoading = true;
    this.songService.searchSongsInBrand(query, this.release.id).subscribe({
      next: (response) => {
        this.existingSongSearchResults = response.songs;
        this.existingSongSearchLoading = false;
      },
      error: () => {
        this.existingSongSearchLoading = false;
      }
    });
  }

  onSelectExistingSong(song: any): void {
    if (!this.release?.id || !song.id) return;
    this.songService.addExistingSongToRelease(this.release.id, song.id).subscribe({
      next: () => {
        this.closeExistingSongPicker();
        this.alertMessage.emit({ type: 'success', message: `"${song.title}" added to release` });
        this.releaseService.getRelease(this.release!.id).subscribe({
          next: (response) => this.releaseUpdated.emit(response.release),
          error: () => {}
        });
      },
      error: (error) => {
        this.alertMessage.emit({ type: 'error', message: error.error?.error || 'Failed to add song' });
      }
    });
  }

  closeExistingSongPicker(): void {
    this.showExistingSongPicker = false;
    this.existingSongSearchResults = [];
    this.existingSongSearchQuery = '';
  }

  getExistingSongArtistNames(song: any): string {
    if (!song.collaborators?.length) return '';
    return song.collaborators.map((c: any) => c.artist?.name).filter(Boolean).join(', ');
  }

  getExistingSongReleaseNames(song: any): string {
    if (!song.releases?.length) return '';
    return song.releases.map((r: any) => r.title || r.catalog_no).filter(Boolean).join(', ');
  }

  onEditSong(song: any): void {
    this.editingSong = song;
    this.showSongForm = true;
  }

  onSongFormSubmit(songData: any): void {
    this.submittingSong = true;

    const reloadRelease = () => {
      if (this.release?.id) {
        this.releaseService.getRelease(this.release.id).subscribe({
          next: (response) => this.releaseUpdated.emit(response.release),
          error: () => {}
        });
      }
    };

    if (this.editingSong?.id) {
      // Editing an existing song
      this.songService.updateSong(this.editingSong.id, songData).subscribe({
        next: () => {
          this.submittingSong = false;
          this.showSongForm = false;
          this.alertMessage.emit({ type: 'success', message: 'Song updated successfully' });
          reloadRelease();
        },
        error: (error) => {
          console.error('Error updating song:', error);
          this.submittingSong = false;
          this.alertMessage.emit({ type: 'error', message: error.error?.error || 'Failed to update song' });
        }
      });
    } else {
      // Adding a new song
      if (!this.release?.id) return;
      this.songService.createSong(songData).subscribe({
        next: () => {
          this.submittingSong = false;
          this.showSongForm = false;
          this.alertMessage.emit({ type: 'success', message: 'Track added successfully' });
          reloadRelease();
        },
        error: (error) => {
          console.error('Error adding song:', error);
          this.submittingSong = false;
          this.alertMessage.emit({ type: 'error', message: error.error?.error || 'Failed to add track' });
        }
      });
    }
  }

  copyLink(url: string, key: string): void {
    navigator.clipboard.writeText(url).then(() => {
      this.copiedLink = key;
      setTimeout(() => this.copiedLink = null, 2000);
    });
  }

  copyLyrics(): void {
    if (!this.lyricsModalSong?.lyrics) return;
    navigator.clipboard.writeText(this.lyricsModalSong.lyrics).then(() => {
      this.lyricsCopied = true;
      setTimeout(() => this.lyricsCopied = false, 2000);
    });
  }

  // Audio player methods
  togglePlay(song: any): void {
    if (!song.audio_file) return;
    this.audioPlayerService.togglePlay({ 
      id: song.id, 
      audio_file: song.audio_file,
      title: song.title,
      artist_name: this.getArtistName()
    });
  }

  isPlaying(songId: number): boolean {
    return this.playingSongId === songId;
  }

  isPaused(songId: number): boolean {
    return this.pausedSongId === songId;
  }

  isLoading(songId: number): boolean {
    return this.loadingSongId === songId;
  }

  getPlayButtonIcon(song: any): string {
    if (this.isLoading(song.id)) return 'spinner';
    if (this.isPlaying(song.id)) return 'pause';
    return 'play';
  }

  hasSongCredits(song: any): boolean {
    return !!(song.collaborators?.length || song.authors?.length || song.composers?.length);
  }

  getSongArtistNames(song: any): string {
    if (!song.collaborators?.length) return '';
    return song.collaborators.map((c: any) => c.artist?.name || 'Unknown').join(', ');
  }

  getSongAuthorNames(song: any): string {
    if (!song.authors?.length) return '';
    return song.authors.map((a: any) => a.songwriter?.name || 'Unknown').join(', ');
  }

  getSongComposerNames(song: any): string {
    if (!song.composers?.length) return '';
    return song.composers.map((c: any) => c.songwriter?.name || 'Unknown').join(', ');
  }

  // Kept for mobile expand panel fallback — returns flat string
  getSongCollaborators(song: any): string {
    const parts: string[] = [];
    if (song.collaborators?.length) {
      parts.push(song.collaborators.map((c: any) => c.artist?.name || 'Unknown').join(', '));
    }
    if (song.authors?.length) {
      parts.push(song.authors.map((a: any) => `${a.songwriter?.name || 'Unknown'} (Author)`).join(', '));
    }
    if (song.composers?.length) {
      parts.push(song.composers.map((c: any) => `${c.songwriter?.name || 'Unknown'} (Composer)`).join(', '));
    }
    return parts.join(', ') || '—';
  }

  hasMasters(): boolean {
    if (!this.release) return false;

    // Check if release has cover art
    if (this.release.cover_art && this.release.cover_art.trim() !== '') {
      return true;
    }

    // Check if release has any songs with audio files
    if (this.release.songs && this.release.songs.length > 0) {
      return this.release.songs.some(song => song.audio_file && song.audio_file.trim() !== '');
    }

    return false;
  }

  onDownloadMasters(): void {
    if (this.downloadingMasters || !this.release || !this.hasMasters()) {
      return;
    }

    this.downloadingMasters = true;

    this.releaseService.downloadMasters(this.release.id).subscribe({
      next: (response) => {
        this.downloadingMasters = false;
        downloadFromResponse(response);
        this.alertMessage.emit({
          type: 'success',
          message: 'Masters downloaded successfully!'
        });
      },
      error: (error) => {
        console.error('Error downloading masters:', error);
        this.downloadingMasters = false;

        let errorMessage = 'Failed to download masters.';
        if (error.status === 404) {
          errorMessage = 'No masters available for this release.';
        }

        this.alertMessage.emit({
          type: 'error',
          message: errorMessage
        });
      }
    });
  }

  hasMp3s(): boolean {
    if (!this.release?.songs?.length) return false;
    return this.release.songs.some(song => song.audio_file_mp3 && song.audio_file_mp3.trim() !== '');
  }

  onDownloadMp3s(): void {
    if (this.downloadingMp3s || !this.release) return;

    this.downloadingMp3s = true;

    this.releaseService.downloadMp3s(this.release.id).subscribe({
      next: (response) => {
        this.downloadingMp3s = false;
        downloadFromResponse(response);
        this.alertMessage.emit({ type: 'success', message: 'MP3s downloaded successfully!' });
      },
      error: (error) => {
        console.error('Error downloading MP3s:', error);
        this.downloadingMp3s = false;
        const errorMessage = error.status === 404 ? 'No MP3s available for this release.' : 'Failed to download MP3s.';
        this.alertMessage.emit({ type: 'error', message: errorMessage });
      }
    });
  }

  onDownloadSongMaster(song: any): void {
    if (!song.id || this.downloadingSongMaster[song.id]) return;
    this.downloadingSongMaster[song.id] = true;

    this.songService.downloadSongMaster(song.id).subscribe({
      next: (response) => {
        this.downloadingSongMaster[song.id] = false;
        downloadFromResponse(response);
      },
      error: (error) => {
        this.downloadingSongMaster[song.id] = false;
        const errorMessage = error.status === 404 ? `No WAV master available for "${song.title}".` : `Failed to download master for "${song.title}".`;
        this.alertMessage.emit({ type: 'error', message: errorMessage });
      }
    });
  }

  onDownloadSongMp3(song: any): void {
    if (!song.id || this.downloadingSongMp3[song.id]) return;
    this.downloadingSongMp3[song.id] = true;

    this.songService.downloadSongMp3(song.id).subscribe({
      next: (response) => {
        this.downloadingSongMp3[song.id] = false;
        downloadFromResponse(response);
      },
      error: (error) => {
        this.downloadingSongMp3[song.id] = false;
        const errorMessage = error.status === 404 ? `No MP3 available for "${song.title}".` : `Failed to download MP3 for "${song.title}".`;
        this.alertMessage.emit({ type: 'error', message: errorMessage });
      }
    });
  }

  onUploadAudio(song: any): void {
    if (!song.id) return;
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.wav,audio/wav,audio/x-wav';
    input.onchange = async (e: any) => {
      const file = e.target.files[0];
      if (!file) return;
      if (!file.type.includes('wav') && !file.name.toLowerCase().endsWith('.wav')) {
        this.alertMessage.emit({ type: 'error', message: 'Only WAV files are allowed for audio masters' });
        return;
      }
      const storageResult = await this.planLimitService.checkStorageLimit(file.size);
      if (storageResult === 'blocked_admin') {
        this.planLimitService.showUpgradeModal({ limit_type: 'storage' });
        return;
      }
      if (storageResult === 'blocked_nonadmin') {
        this.alertMessage.emit({ type: 'error', message: 'Not enough storage. Contact your label representative for support.' });
        return;
      }
      this.uploadAudioFile(song, file);
    };
    input.click();
  }

  private uploadAudioFile(song: any, file: File): void {
    this.uploadProgress[song.id] = 0;

    this.songService.uploadAudio(song.id, file).subscribe({
      next: (event: any) => {
        if (event.type === HttpEventType.UploadProgress && event.total) {
          this.uploadProgress[song.id] = Math.round((100 * event.loaded) / event.total);
        } else if (event.type === HttpEventType.Response) {
          delete this.uploadProgress[song.id];
          const songs = this.release?.songs as any[];
          if (songs) {
            const index = songs.findIndex((s: any) => s.id === song.id);
            if (index !== -1) {
              songs[index] = {
                ...songs[index],
                audio_file: event.body?.audio_file ?? songs[index].audio_file,
                audio_file_size: event.body?.audio_file_size ?? songs[index].audio_file_size,
                audio_file_mp3: event.body?.audio_file_mp3 ?? songs[index].audio_file_mp3,
                audio_file_mp3_size: event.body?.audio_file_mp3_size ?? songs[index].audio_file_mp3_size,
                ...(event.body?.duration != null ? { duration: event.body.duration } : {})
              };
            }
          }
          this.alertMessage.emit({ type: 'success', message: `Audio uploaded successfully for "${song.title}"` });
          this.planLimitService.refreshStorageInfo();
        }
      },
      error: (error: any) => {
        delete this.uploadProgress[song.id];
        if (this.planLimitService.handleLimitError(error)) return;
        this.alertMessage.emit({ type: 'error', message: `Failed to upload audio for "${song.title}"` });
      }
    });
  }

  onDownloadPriorityPitch(): void {
    if (this.downloadingPriorityPitch || !this.release || this.isArtistRestricted) {
      return;
    }

    this.downloadingPriorityPitch = true;

    this.releaseService.downloadPriorityPitch(this.release.id).subscribe({
      next: (response) => {
        this.downloadingPriorityPitch = false;
        downloadFromResponse(response);
        this.alertMessage.emit({
          type: 'success',
          message: 'Priority Pitch downloaded successfully!'
        });
      },
      error: (error) => {
        console.error('Error downloading priority pitch:', error);
        this.downloadingPriorityPitch = false;
        this.alertMessage.emit({
          type: 'error',
          message: 'Failed to download Priority Pitch.'
        });
      }
    });
  }

  downloadBarcode(): void {
    if (!this.editingRelease?.UPC) return;

    try {
      const canvas = document.createElement('canvas');
      const value = this.editingRelease.UPC.trim();
      const isAllDigits = /^\d+$/.test(value);
      let format: string;
      if (isAllDigits && value.length === 13) {
        format = 'EAN13';
      } else if (isAllDigits && value.length === 12) {
        format = 'UPC';
      } else {
        format = 'CODE128';
      }
      JsBarcode(canvas, value, {
        format,
        width: 4,
        height: 200,
        displayValue: true,
        fontSize: 32,
        margin: 20
      });

      canvas.toBlob((blob) => {
        if (!blob) {
          this.alertMessage.emit({ type: 'error', message: 'Failed to generate barcode image.' });
          return;
        }
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `barcode-${this.editingRelease.UPC}.png`;
        a.click();
        URL.revokeObjectURL(url);
      }, 'image/png');
    } catch (e) {
      console.error('Barcode generation error:', e);
      this.alertMessage.emit({ type: 'error', message: 'Failed to generate barcode. The value may be invalid.' });
    }
  }

  get canEdit(): boolean {
    return this.isAdmin && !this.isArtistRestricted;
  }

  canSubmitRelease(): boolean {
    // Only admins can submit, and only for Draft or For Submission status
    // Blocked if the selected artist is locked or deactivated
    return this.isAdmin && this.release !== null &&
           (this.release.status === 'Draft' || this.release.status === 'For Submission') &&
           !this.isArtistRestricted;
  }

  async onSubmitRelease(): Promise<void> {
    if (this.submittingRelease || !this.release || !this.canSubmitRelease()) {
      return;
    }

    // Submitting moves the release to Pending (a counted status) — check limit first
    for (const artist of this.release.artists ?? []) {
      const blocked = await this.planLimitService.checkLimit('releases_per_artist', artist.id);
      if (blocked) return;
    }

    this.submittingRelease = true;

    this.releaseService.updateRelease(this.release.id, { status: 'Pending' }).subscribe({
      next: (response) => {
        this.submittingRelease = false;
        this.alertMessage.emit({
          type: 'success',
          message: `Release "${this.release!.title}" has been submitted and is now pending.`
        });
        this.releaseSubmitted.emit(response.release);
      },
      error: (error) => {
        console.error('Error submitting release:', error);
        this.submittingRelease = false;
        if (this.planLimitService.handleLimitError(error)) return;

        let errorMessage = 'Failed to submit release.';
        if (error.error?.error) {
          errorMessage = error.error.error;
        }

        this.alertMessage.emit({
          type: 'error',
          message: errorMessage
        });
      }
    });
  }
}
