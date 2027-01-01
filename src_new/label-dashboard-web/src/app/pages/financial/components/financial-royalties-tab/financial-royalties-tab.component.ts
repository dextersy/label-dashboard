import { Component, Input, Output, EventEmitter } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router } from '@angular/router';
import { DomSanitizer } from '@angular/platform-browser';
import { PaginatedTableComponent, PaginationInfo, TableColumn, HeaderAction, SearchFilters, SortInfo } from '../../../../components/shared/paginated-table/paginated-table.component';
import { DateRangeFilterComponent, DateRangeSelection } from '../../../../components/shared/date-range-filter/date-range-filter.component';
import { Royalty } from '../../financial.component';
import { AuthService } from '../../../../services/auth.service';
import { FinancialService } from '../../../../services/financial.service';
import { NotificationService } from '../../../../services/notification.service';
import { ArtistStateService } from '../../../../services/artist-state.service';
import { IconComponent } from '../../../../components/shared/icon/icon.component';
import { escapeHtml } from '../../../../utils/escape-html';

@Component({
    selector: 'app-financial-royalties-tab',
    imports: [CommonModule, PaginatedTableComponent, DateRangeFilterComponent, IconComponent],
    templateUrl: './financial-royalties-tab.component.html',
    styleUrl: './financial-royalties-tab.component.scss'
})
export class FinancialRoyaltiesTabComponent {
  @Input() royalties: Royalty[] = [];
  @Input() pagination: PaginationInfo | null = null;
  @Input() loading: boolean = false;
  @Input() royaltiesSort: SortInfo | null = null;
  @Input() currentFilters: SearchFilters = {};
  @Input() initialFilters: SearchFilters = {};
  @Input() currentDateRange: DateRangeSelection | null = null;
  @Output() pageChange = new EventEmitter<number>();
  @Output() filtersChange = new EventEmitter<SearchFilters>();
  @Output() sortChange = new EventEmitter<SortInfo | null>();
  @Output() dateRangeChange = new EventEmitter<DateRangeSelection>();
  @Output() refresh = new EventEmitter<void>();

  @Input() isReadOnly = false;
  isAdmin = false;
  selectedArtist: any = null;
  downloadingCSV = false;

  get headerActions(): HeaderAction[] {
    const actions: HeaderAction[] = [{
      icon: () => this.downloadingCSV ? 'spinner' : 'download',
      label: 'CSV',
      handler: () => this.downloadCSV(),
      disabled: () => this.downloadingCSV,
      title: 'Download royalties as CSV',
    }];
    if (this.isAdmin && !this.isReadOnly) {
      actions.push({
        icon: 'plus',
        label: 'Add',
        handler: () => this.navigateToNewRoyalty(),
        type: 'primary',
        title: 'Add new royalty',
      });
    }
    return actions;
  }

  constructor(
    private router: Router,
    private sanitizer: DomSanitizer,
    private authService: AuthService,
    private financialService: FinancialService,
    private notificationService: NotificationService,
    private artistStateService: ArtistStateService
  ) {}

  ngOnInit(): void {
    this.authService.currentUser.subscribe(user => {
      this.isAdmin = user ? user.is_admin : false;
    });

    // Subscribe to selected artist changes
    this.artistStateService.selectedArtist$.subscribe(artist => {
      this.selectedArtist = artist;
    });
  }

  readonly coverArtPlaceholder = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28"><rect width="28" height="28" fill="#e5e7eb" rx="3"/><text x="14" y="20" font-size="14" text-anchor="middle" fill="#9ca3af">♪</text></svg>')}`;

  // Define table columns for search and sort functionality
  royaltiesColumns: TableColumn[] = [
    {
      key: 'date_recorded',
      label: 'Date',
      type: 'date',
      searchable: false,
      sortable: true,
      mobileGroup: 'summary',
      mobileClass: 'mobile-narrow',
      tabletClass: ''
    },
    {
      key: 'catalog_no',
      label: 'Cat. No.',
      type: 'text',
      searchable: true,
      sortable: false,
      mobileGroup: 'summary',
      mobileClass: 'mobile-text',
      tabletClass: ''
    },
    {
      key: 'release_title',
      label: 'Release',
      type: 'text',
      searchable: true,
      sortable: true,
      renderHtml: true,
      formatter: (item: any) => this.formatReleaseCell(item),
      mobileGroup: 'summary',
      mobileClass: 'mobile-text',
      tabletClass: ''
    },
    {
      key: 'description',
      label: 'Description',
      type: 'text',
      searchable: true,
      sortable: true,
      mobileGroup: 'summary',
      mobileGroupMain: true,
      mobileClass: '',
      tabletClass: ''
    },
    {
      key: 'amount',
      label: 'Amount',
      type: 'number',
      searchable: true,
      sortable: true,
      align: 'right',
      mobileClass: 'mobile-narrow mobile-number',
      tabletClass: ''
    }
  ];

  formatReleaseCell(item: any) {
    // Titles are user input and this HTML is trusted below, so escape every value
    const title = escapeHtml(item.release_title || item.product_name || '(None)');
    const src = escapeHtml(item.cover_art || this.coverArtPlaceholder);
    const detail = item.release_title && item.product_name
      ? `${item.product_sku ? item.product_sku + ' · ' : ''}${item.product_name}`
      : item.song_title;
    const subcaption = detail
      ? `<span style="display:block;font-size:0.75rem;color:#9ca3af">${escapeHtml(detail)}</span>`
      : '';
    const html = `<span style="display:inline-flex;align-items:center;gap:8px"><img src="${src}" alt="" style="width:28px;height:28px;object-fit:cover;border-radius:3px;flex-shrink:0"><span>${title}${subcaption}</span></span>`;
    return this.sanitizer.bypassSecurityTrustHtml(html);
  }

  formatCurrency(amount: number): string {
    return new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' }).format(amount);
  }

  onPageChange(page: number): void {
    this.pageChange.emit(page);
  }

  onDateRangeChange(dateRange: DateRangeSelection): void {
    this.dateRangeChange.emit(dateRange);
  }

  onRefresh(): void {
    this.refresh.emit();
  }

  navigateToNewRoyalty(): void {
    this.router.navigate(['/financial/royalties/new']);
  }

  async downloadCSV(): Promise<void> {
    if (!this.selectedArtist || this.downloadingCSV) return;

    this.downloadingCSV = true;
    try {
      await this.financialService.downloadRoyaltiesCSV(
        this.selectedArtist.id,
        this.currentFilters,
        this.royaltiesSort?.column,
        this.royaltiesSort?.direction,
        this.currentDateRange?.startDate,
        this.currentDateRange?.endDate
      );
      this.notificationService.showSuccess('Royalties CSV downloaded successfully');
    } catch (error) {
      console.error('Error downloading royalties CSV:', error);
      this.notificationService.showError('Failed to download royalties CSV');
    } finally {
      this.downloadingCSV = false;
    }
  }
}