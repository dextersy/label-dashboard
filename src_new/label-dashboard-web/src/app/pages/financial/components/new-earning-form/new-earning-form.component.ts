import { Component, Input, Output, EventEmitter, ElementRef, HostListener } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subject, debounceTime, distinctUntilChanged, switchMap, of, from } from 'rxjs';
import { IconComponent } from '../../../../components/shared/icon/icon.component';
import { FinancialService, SongWithSplits } from '../../../../services/financial.service';

interface TargetOption {
  id: number;
  type: 'release' | 'product';
  label: string;
}

@Component({
    selector: 'app-new-earning-form',
    imports: [CommonModule, FormsModule, IconComponent],
    templateUrl: './new-earning-form.component.html',
    styleUrl: './new-earning-form.component.scss'
})
export class NewEarningFormComponent {
  @Input() newEarningForm: any = {};
  @Input() releases: any[] = [];
  @Input() onSubmitEarning: () => Promise<void> = async () => {};
  @Input() isLoading: boolean = false;
  @Input() artistId: number | null = null;

  // Earning target search
  targetSearchQuery = '';
  targetSearchResults: { releases: TargetOption[]; products: TargetOption[] } = { releases: [], products: [] };
  showTargetDropdown = false;
  selectedTargetLabel = '';
  searchLoading = false;
  private searchSubject = new Subject<string>();

  // Songs of the selected release, for song-level earnings
  songs: SongWithSplits[] = [];
  loadingSongs = false;

  constructor(
    private financialService: FinancialService,
    private elementRef: ElementRef,
  ) {
    this.searchSubject.pipe(
      debounceTime(300),
      distinctUntilChanged(),
      switchMap(query => {
        if (!query || query.length < 2) {
          return of(null);
        }
        this.searchLoading = true;
        return from(this.financialService.searchEarningTargets(query, this.artistId ?? undefined));
      })
    ).subscribe(result => {
      if (!result) {
        this.targetSearchResults = { releases: [], products: [] };
      } else {
        this.targetSearchResults = {
          releases: result.releases.map(r => ({
            id: r.id,
            type: 'release' as const,
            label: r.catalog_no ? `${r.catalog_no} : ${r.title}` : r.title,
          })),
          products: result.products.map(p => ({
            id: p.id,
            type: 'product' as const,
            label: p.sku ? `${p.sku} : ${p.name}` : p.name,
          })),
        };
      }
      this.searchLoading = false;
      this.showTargetDropdown = true;
    });
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: Event): void {
    if (!this.elementRef.nativeElement.contains(event.target)) {
      this.showTargetDropdown = false;
    }
  }

  onTargetSearch(): void {
    this.searchSubject.next(this.targetSearchQuery);
    // Clear selection when user types
    // Picking a product forces the type to Merch, so undo that along with the selection
    if (this.isMerchTarget) this.newEarningForm.type = 'Streaming';
    this.newEarningForm.release_id = '';
    this.newEarningForm.product_id = null;
    this.selectedTargetLabel = '';
    this.resetSongs();
  }

  selectTarget(target: TargetOption): void {
    this.selectedTargetLabel = target.label;
    this.targetSearchQuery = target.label;
    this.showTargetDropdown = false;
    this.resetSongs();

    if (target.type === 'release') {
      this.newEarningForm.release_id = target.id.toString();
      this.newEarningForm.product_id = null;
      // Don't change earning type — user picks it
      this.loadSongs(target.id);
    } else {
      this.newEarningForm.product_id = target.id;
      this.newEarningForm.release_id = '';
      this.newEarningForm.type = 'Merch';
    }
  }

  clearTarget(): void {
    this.targetSearchQuery = '';
    this.selectedTargetLabel = '';
    this.newEarningForm.release_id = '';
    this.newEarningForm.product_id = null;
    this.newEarningForm.type = 'Streaming';
    this.resetSongs();
  }

  get hasTarget(): boolean {
    return !!(this.newEarningForm.release_id || this.newEarningForm.product_id);
  }

  get isMerchTarget(): boolean {
    return !!this.newEarningForm.product_id;
  }

  /** Songs only apply to music earnings on a release; merch uses product or release splits. */
  get canSelectSong(): boolean {
    return !!this.newEarningForm.release_id && this.newEarningForm.type !== 'Merch';
  }

  onTypeChange(): void {
    if (!this.canSelectSong) this.newEarningForm.song_id = null;
  }

  private resetSongs(): void {
    this.newEarningForm.song_id = null;
    this.songs = [];
    this.loadingSongs = false;
  }

  private async loadSongs(releaseId: number): Promise<void> {
    this.loadingSongs = true;
    let songs: SongWithSplits[] = [];
    try {
      songs = (await this.financialService.getSongSplits(releaseId)).songs;
    } catch (error) {
      console.error('Error loading songs for release:', error);
    }
    // Ignore the response if another target was picked while loading
    if (Number(this.newEarningForm.release_id) !== releaseId) return;
    this.songs = songs;
    this.loadingSongs = false;
  }

  formatReleaseOption(release: any): string {
    return `${release.catalog_no} : ${release.title}`;
  }
}
