import { Component, OnInit, OnDestroy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { of, Subject, Subscription } from 'rxjs';
import { debounceTime, distinctUntilChanged, switchMap } from 'rxjs/operators';
import { AdminService, BrandSettings, BulkEarning, ProcessedEarningRow, CsvProcessingResult } from '../../../services/admin.service';
import { FinancialService } from '../../../services/financial.service';
import { NotificationService } from '../../../services/notification.service';
import { ConfirmationService } from '../../../services/confirmation.service';
import { TableColumn, PaginationInfo } from '../../../components/shared/paginated-table/paginated-table.component';
import { FloatingActionBarComponent } from '../../../components/shared/floating-action-bar/floating-action-bar.component';
import { IconComponent } from '../../../components/shared/icon/icon.component';
import { VinylSpinnerComponent } from '../../../components/shared/vinyl-spinner/vinyl-spinner.component';

interface CsvEarningRow {
  catalog_no: string;
  release_title: string;
  artist_name: string;
  earning_amount: number;
}

@Component({
    selector: 'app-bulk-add-earnings-tab',
    standalone: true,
    imports: [CommonModule, FormsModule, RouterLink, FloatingActionBarComponent, IconComponent, VinylSpinnerComponent],
    templateUrl: './bulk-add-earnings-tab.component.html',
    styleUrl: './bulk-add-earnings-tab.component.scss'
})
export class BulkAddEarningsTabComponent implements OnInit, OnDestroy {
  private searchSubscriptions = new Subscription();
  loading: boolean = false;
  filteredReleases: Array<{ id: number; catalog_no?: string; title: string; brand?: { brand_name: string } }> = [];
  filteredProducts: Array<{ id: number; name: string; sku?: string | null }> = [];
  private searchSubject = new Subject<string>();
  bulkEarnings: BulkEarning[] = [];
  totalEarnings: number = 0;
  applyAllDescCount: number = 0;
  applyAllDescCountMobile: number = 0;
  searchTerms: string[] = [];
  showDropdown: boolean[] = [];

  // Brand settings (for integration enabled checks)
  brandSettings: BrandSettings | null = null;

  // Import started modal
  showImportStartedModal: boolean = false;
  importStartedCount: number = 0;

  // View toggle
  currentView: 'manual' | 'import' = 'manual';
  importSource: 'csv' | 'loyverse' | 'woocommerce' = 'csv';

  // CSV Import properties
  csvFile: File | null = null;
  csvData: ProcessedEarningRow[] = [];
  csvDataAll: ProcessedEarningRow[] = []; // Store all data
  csvTotalAmount: number = 0;
  csvTotalCount: number = 0;
  csvTotalUnmatched: number = 0;
  csvCalculateRoyalties: boolean = true;
  csvEarningType: string = '';
  csvDescription: string = '';
  csvDateOverride: string = new Date().toISOString().split('T')[0];
  csvDetectedDateColumn: string = '';
  csvDetectedLabelColumn: boolean = false;
  csvDetectedSongColumn = false;
  csvMobileEditing: boolean = false;
  manualFormCollapsed: boolean = true;

  // Per-row inline editing (import view)
  editingRow: ProcessedEarningRow | null = null;
  editDraft: { description: string; earning_amount: number; type: string; release_id: number; release_search_term: string } = { description: '', earning_amount: 0, type: '', release_id: 0, release_search_term: '' };
  editFilteredReleases: Array<{ id: number; catalog_no?: string; title: string; brand?: { brand_name: string } }> = [];
  private editSearchSubject = new Subject<string>();
  editShowDropdown: boolean = false;
  csvProcessingResult: CsvProcessingResult | null = null;
  showAddRowsDropdown: boolean = false;

  // Integration import (Loyverse / WooCommerce)
  integrationStartDate: string = new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString().split('T')[0];
  integrationEndDate: string = new Date().toISOString().split('T')[0];
  integrationConsolidate: boolean = true;
  integrationLoading: boolean = false;
  csvPagination: PaginationInfo = {
    current_page: 1,
    total_pages: 1,
    total_count: 0,
    per_page: 10,
    has_next: false,
    has_prev: false
  };

  get csvTableColumns(): TableColumn[] {
    const cols: TableColumn[] = [
      {
        key: 'matched_release',
        label: 'Catalog No. / SKU',
        searchable: true,
        sortable: true,
        renderHtml: true,
        formatter: (item) => {
          const val = item.matched_product
            ? (item.matched_product.sku || '')
            : (item.matched_release?.catalog_no || '');
          return this.sanitizer.bypassSecurityTrustHtml(`<span style="font-family:monospace;font-size:12px;">${this.escapeHtml(val)}</span>`);
        }
      },
      {
        key: 'matched_release',
        label: 'Release / Product',
        searchable: true,
        sortable: true,
        formatter: (item) => item.matched_product
          ? item.matched_product.name
          : (item.matched_release?.title || '')
      }
    ];

    if (this.csvDetectedLabelColumn) {
      cols.splice(1, 0, {
        key: 'matched_brand',
        label: 'Label',
        searchable: true,
        sortable: true,
        formatter: (item) => item.matched_brand?.brand_name || ''
      });
    }

    if (this.csvDetectedDateColumn) {
      cols.push({
        key: 'original_data',
        label: 'Date',
        searchable: false,
        sortable: true,
        formatter: (item) => item.original_data?.[this.csvDetectedDateColumn] || ''
      });
    }

    cols.push({
      key: 'earning_amount',
      label: 'Earning Amount',
      type: 'number',
      searchable: false,
      sortable: true,
      align: 'right',
      formatter: (item) => this.formatCurrency(item.earning_amount)
    });

    return cols;
  }

  constructor(
    private adminService: AdminService,
    private financialService: FinancialService,
    private notificationService: NotificationService,
    private confirmationService: ConfirmationService,
    private sanitizer: DomSanitizer
  ) {
    this.initializeBulkEarnings();

    const search$ = (subject: Subject<string>) => subject.pipe(
      debounceTime(300),
      distinctUntilChanged(),
      switchMap(term => term.length >= 2 ? this.financialService.searchEarningTargets(term, undefined, true) : of(null))
    );

    this.searchSubscriptions.add(
      search$(this.searchSubject).subscribe(result => {
        this.filteredReleases = result?.releases ?? [];
        this.filteredProducts = result?.products ?? [];
      })
    );

    this.searchSubscriptions.add(
      search$(this.editSearchSubject).subscribe(result => {
        this.editFilteredReleases = result?.releases ?? [];
      })
    );
  }

  ngOnInit(): void {
    this.adminService.getBrandSettings().subscribe({
      next: (settings) => { this.brandSettings = settings; },
      error: () => {}
    });
  }

  ngOnDestroy(): void {
    this.searchSubscriptions.unsubscribe();
    this.searchSubject.complete();
    this.editSearchSubject.complete();
  }

  private initializeBulkEarnings(): void {
    this.bulkEarnings = [];
    this.searchTerms = [];
    this.showDropdown = [];
    for (let i = 0; i < 10; i++) {
      this.addEarningRow();
    }
  }

  private addEarningRow(): void {
    this.bulkEarnings.push({
      release_id: 0,
      date_recorded: new Date().toISOString().split('T')[0],
      type: 'Streaming',
      description: '',
      amount: 0,
      calculate_royalties: true
    });
    this.searchTerms.push('');
    this.showDropdown.push(false);
  }

  onBulkAmountChange(): void {
    this.totalEarnings = this.bulkEarnings.reduce((sum, earning) => sum + (earning.amount || 0), 0);
  }

  applyAllDate(date: string): void {
    this.bulkEarnings.forEach(earning => earning.date_recorded = date);
  }

  applyAllType(type: string): void {
    this.bulkEarnings.forEach(earning => earning.type = type);
  }

  applyAllDescription(description: string): void {
    this.bulkEarnings.forEach(earning => earning.description = description);
  }

  applyAllCalculateRoyalties(calculate: boolean): void {
    this.bulkEarnings.forEach(earning => earning.calculate_royalties = calculate);
  }

  async saveBulkEarnings(): Promise<void> {
    const validEarnings = this.bulkEarnings.filter(earning =>
      (earning.release_id > 0 || (earning.product_id && earning.product_id > 0)) && earning.amount !== 0
    );

    if (validEarnings.length === 0) {
      this.notificationService.showError('Please add at least one valid earning entry');
      return;
    }

    const totalAmount = validEarnings.reduce((sum, e) => sum + (e.amount || 0), 0);
    const confirmed = await this.confirmationService.confirm({
      title: 'Confirm Bulk Import',
      message: `Import ${validEarnings.length} earning${validEarnings.length !== 1 ? 's' : ''} totalling ${this.formatCurrency(totalAmount)}? Processing will happen in the background.`,
      confirmText: 'Import',
      cancelText: 'Cancel',
      type: 'info'
    });
    if (!confirmed) return;

    this.loading = true;
    this.adminService.bulkAddEarnings(validEarnings).subscribe({
      next: () => {
        this.loading = false;
        this.importStartedCount = validEarnings.length;
        this.showImportStartedModal = true;
        this.initializeBulkEarnings();
        this.onBulkAmountChange();
      },
      error: () => {
        this.notificationService.showError('Error saving bulk earnings');
        this.loading = false;
      }
    });
  }

  addRows(count: number): void {
    for (let i = 0; i < count; i++) {
      this.addEarningRow();
    }
  }

  removeRow(index: number): void {
    this.bulkEarnings.splice(index, 1);
    this.searchTerms.splice(index, 1);
    this.showDropdown.splice(index, 1);
    this.onBulkAmountChange();
  }

  onReleaseSearch(index: number, searchTerm: string): void {
    this.searchTerms[index] = searchTerm;
    if (searchTerm.length === 0) {
      this.filteredReleases = [];
      this.filteredProducts = [];
    }
    this.searchSubject.next(searchTerm);
  }

  onInputFocus(index: number): void {
    this.showDropdown[index] = true;
    this.searchSubject.next(this.searchTerms[index]);
  }

  onInputBlur(index: number): void {
    // Delay hiding to allow for click events on dropdown items
    setTimeout(() => {
      this.showDropdown[index] = false;
    }, 200);
  }

  selectRelease(index: number, release: { id: number; catalog_no?: string; title: string; brand?: { brand_name: string } }): void {
    this.bulkEarnings[index].release_id = release.id;
    this.bulkEarnings[index].product_id = null;
    this.bulkEarnings[index].selected_release = release;
    this.searchTerms[index] = release.catalog_no ? `${release.catalog_no}: ${release.title}` : release.title;
    this.showDropdown[index] = false;
    this.filteredReleases = [];
    this.filteredProducts = [];
  }

  selectProduct(index: number, product: { id: number; name: string; sku?: string | null }): void {
    this.bulkEarnings[index].product_id = product.id;
    this.bulkEarnings[index].release_id = 0;
    this.bulkEarnings[index].selected_release = null;
    this.bulkEarnings[index].type = 'Merch';
    this.searchTerms[index] = product.sku ? `${product.sku}: ${product.name}` : product.name;
    this.showDropdown[index] = false;
    this.filteredReleases = [];
    this.filteredProducts = [];
  }

  getSelectedRelease(index: number): { id: number; catalog_no?: string; title: string; brand?: { brand_name: string } } | null {
    return this.bulkEarnings[index]?.selected_release ?? null;
  }

  // View toggle methods
  switchToManualView(): void {
    this.currentView = 'manual';
  }

  switchToImportView(): void {
    this.currentView = 'import';
  }

  switchToCsvView(): void {
    this.currentView = 'import';
  }

  async setImportSource(source: 'csv' | 'loyverse' | 'woocommerce'): Promise<void> {
    if (this.importSource !== source && this.csvProcessingResult) {
      const confirmed = await this.confirmationService.confirm({
        title: 'Discard preview data?',
        message: 'Switching tabs will clear the current preview. Any unimported data will be lost.',
        confirmText: 'Switch tab',
        cancelText: 'Stay',
        type: 'warning',
        primaryAction: 'cancel',
      });
      if (!confirmed) return;
      this.csvProcessingResult = null;
      this.csvDataAll = [];
      this.csvData = [];
      this.csvFile = null;
      this.editingRow = null;
    }
    this.importSource = source;
  }

  switchToLoyverseView(): void {
    this.currentView = 'import';
    this.setImportSource('loyverse');
  }

  switchToWoocommerceView(): void {
    this.currentView = 'import';
    this.setImportSource('woocommerce');
  }

  fetchLoyversePreview(): void {
    this.integrationLoading = true;
    this.csvProcessingResult = null;
    this.adminService.previewLoyverseEarnings({
      start_date: this.integrationStartDate,
      end_date: this.integrationEndDate,
      consolidate: this.integrationConsolidate
    }).subscribe({
      next: (result) => {
        result.data.forEach(row => {
          if (row.row_description === undefined) {
            row.row_description = `Loyverse sale (${row.original_data['name'] || row.release_title})`;
          }
        });
        this.csvProcessingResult = result;
        this.csvDataAll = result.data.filter(r => r.matched_release !== null || r.matched_product != null);
        this.csvDetectedDateColumn = this.integrationConsolidate ? '' : 'date';
        this.csvDetectedLabelColumn = false;
        this.csvDetectedSongColumn = false;
        this.updateCsvSummary();
        this.updatePaginatedData();
        this.integrationLoading = false;
        const matched = result.summary.total_rows - result.summary.total_unmatched;
        this.notificationService.showSuccess(`Loyverse: ${result.summary.total_rows} rows, ${matched} matched`);
      },
      error: (err) => {
        this.integrationLoading = false;
        this.notificationService.showError(err.error?.error || 'Error fetching Loyverse data');
      }
    });
  }

  fetchWoocommercePreview(): void {
    this.integrationLoading = true;
    this.csvProcessingResult = null;
    this.adminService.previewWoocommerceEarnings({
      start_date: this.integrationStartDate,
      end_date: this.integrationEndDate,
      consolidate: this.integrationConsolidate
    }).subscribe({
      next: (result) => {
        result.data.forEach(row => {
          if (row.row_description === undefined) {
            row.row_description = `WooCommerce sale (${row.original_data['name'] || row.release_title})`;
          }
        });
        this.csvProcessingResult = result;
        this.csvDataAll = result.data.filter(r => r.matched_release !== null || r.matched_product != null);
        this.csvDetectedDateColumn = this.integrationConsolidate ? '' : 'date';
        this.csvDetectedLabelColumn = false;
        this.csvDetectedSongColumn = false;
        this.updateCsvSummary();
        this.updatePaginatedData();
        this.integrationLoading = false;
        const matched = result.summary.total_rows - result.summary.total_unmatched;
        this.notificationService.showSuccess(`WooCommerce: ${result.summary.total_rows} rows, ${matched} matched`);
      },
      error: (err) => {
        this.integrationLoading = false;
        this.notificationService.showError(err.error?.error || 'Error fetching WooCommerce data');
      }
    });
  }

  clearIntegrationPreview(): void {
    this.editingRow = null;
    this.csvProcessingResult = null;
    this.csvDataAll = [];
    this.csvData = [];
    this.csvTotalAmount = 0;
    this.csvTotalCount = 0;
    this.csvTotalUnmatched = 0;
    this.csvDetectedDateColumn = '';
    this.csvDetectedLabelColumn = false;
    this.csvPagination.current_page = 1;
    this.csvPagination.total_pages = 1;
    this.csvPagination.total_count = 0;
  }

  // CSV handling methods (placeholders for now)
  openFileDialog(): void {
    const fileInput = document.getElementById('csvFileInput') as HTMLInputElement;
    fileInput?.click();
  }

  onFileSelected(event: any): void {
    const file = event.target.files[0];
    if (file && file.type === 'text/csv') {
      this.csvFile = file;
      this.previewCsvFile(file);
    } else {
      this.notificationService.showError('Please select a valid CSV file');
    }
  }

  onDragOver(event: DragEvent): void {
    event.preventDefault();
    event.stopPropagation();
  }

  onDragLeave(event: DragEvent): void {
    event.preventDefault();
    event.stopPropagation();
  }

  onDrop(event: DragEvent): void {
    event.preventDefault();
    event.stopPropagation();
    
    const files = event.dataTransfer?.files;
    if (files && files.length > 0) {
      const file = files[0];
      if (file.type === 'text/csv') {
        this.csvFile = file;
        this.previewCsvFile(file);
      } else {
        this.notificationService.showError('Please drop a valid CSV file');
      }
    }
  }

  previewCsvFile(file: File): void {
    this.loading = true;
    
    this.adminService.previewCsvForEarnings(file).subscribe({
      next: (result: CsvProcessingResult) => {
        this.csvProcessingResult = result;
        // Only show rows that have matched releases
        this.csvDataAll = result.data.filter(row => row.matched_release !== null);
        // Auto-detect date and label columns from CSV headers
        if (result.data.length > 0) {
          const columns = Object.keys(result.data[0].original_data);
          this.csvDetectedDateColumn = columns.find(col => /date|period|month|year/i.test(col)) || '';
        }
        // Detect label column from backend column_mapping
        this.csvDetectedLabelColumn = !!result.summary.column_mapping['label_name'];
        this.csvDetectedSongColumn = !!(result.summary.column_mapping['song_title'] || result.summary.column_mapping['isrc']);
        this.updateCsvSummary();
        this.updatePaginatedData();
        this.loading = false;
        
        const matchedCount = result.summary.total_rows - result.summary.total_unmatched;
        this.notificationService.showSuccess(
          `CSV processed: ${result.summary.total_rows} rows, ${matchedCount} matched, ${result.summary.total_unmatched} unmatched`
        );
      },
      error: (error) => {
        console.error('CSV processing error:', error);
        this.loading = false;
        this.csvFile = null;
        this.notificationService.showError(
          error.error?.error || 'Error processing CSV file. Please check the format and try again.'
        );
      }
    });
  }

  updateCsvSummary(): void {
    if (this.csvProcessingResult) {
      this.csvTotalCount = this.csvProcessingResult.summary.total_rows;
      this.csvTotalAmount = this.csvProcessingResult.summary.total_earning_amount;
      this.csvTotalUnmatched = this.csvProcessingResult.summary.total_unmatched;
    } else {
      this.csvTotalCount = this.csvDataAll.length;
      this.csvTotalAmount = this.csvDataAll.reduce((sum, row) => sum + row.earning_amount, 0);
      this.csvTotalUnmatched = this.csvDataAll.filter(row => !row.matched_release && !row.matched_product).length;
    }
    
    // Update pagination based on matched data count
    const matchedCount = this.csvDataAll.length;
    const totalPages = Math.ceil(matchedCount / this.csvPagination.per_page);
    this.csvPagination = {
      current_page: 1,
      total_pages: totalPages,
      total_count: matchedCount,
      per_page: this.csvPagination.per_page,
      has_next: totalPages > 1,
      has_prev: false
    };
  }

  updatePaginatedData(): void {
    const startIndex = (this.csvPagination.current_page - 1) * this.csvPagination.per_page;
    const endIndex = startIndex + this.csvPagination.per_page;
    this.csvData = this.csvDataAll.slice(startIndex, endIndex);
  }

  onCsvPageChange(page: number): void {
    this.cancelEditRow();
    this.csvPagination.current_page = page;
    this.csvPagination.has_prev = page > 1;
    this.csvPagination.has_next = page < this.csvPagination.total_pages;
    this.updatePaginatedData();
  }

  removeCsvFile(): void {
    this.editingRow = null;
    this.csvFile = null;
    this.csvData = [];
    this.csvDataAll = [];
    this.csvProcessingResult = null;
    this.csvTotalAmount = 0;
    this.csvTotalCount = 0;
    this.csvTotalUnmatched = 0;
    this.csvDetectedDateColumn = '';
    this.csvDetectedLabelColumn = false;
    this.csvDetectedSongColumn = false;
    this.csvDateOverride = new Date().toISOString().split('T')[0];
    this.csvMobileEditing = false;
    this.csvPagination.current_page = 1;
    this.csvPagination.total_pages = 1;
    this.csvPagination.total_count = 0;
  }

  /** Song for a CSV row. Merch has no song splits, so rows switched to Merch post to the whole release. */
  private csvRowSongId(row: ProcessedEarningRow): number | null {
    const type = row.row_type !== undefined ? row.row_type : this.csvEarningType;
    return !row.matched_product && type !== 'Merch' ? row.matched_song?.id ?? null : null;
  }

  /** What the preview shows in the Song column. Unmatched songs are imported as release-level earnings. */
  getRowSongLabel(row: ProcessedEarningRow): string {
    if (row.matched_product) return '—';
    if (this.csvRowSongId(row)) return row.matched_song!.title;
    return this.isSongUnmatched(row) ? 'No match (whole release)' : 'Whole release';
  }

  isSongUnmatched(row: ProcessedEarningRow): boolean {
    return !row.matched_product && !row.matched_song && !!(row.song_title || row.isrc);
  }

  async saveCsvEarnings(): Promise<void> {
    if (this.csvData.length === 0) {
      this.notificationService.showError('No CSV data to save');
      return;
    }

    // Filter out rows that don't have matched releases or products
    const matchedRows = this.csvDataAll.filter(row => row.matched_release || row.matched_product);

    if (matchedRows.length === 0) {
      this.notificationService.showError('No matched releases or products to save. Please ensure your CSV contains valid catalog numbers, release titles, or product names/SKUs.');
      return;
    }

    // Convert processed CSV data to BulkEarning format
    const bulkEarnings: BulkEarning[] = matchedRows.map(row => {
      const isProductRow = !!row.matched_product;
      return {
        release_id: isProductRow ? 0 : row.matched_release!.id,
        product_id: isProductRow ? row.matched_product!.id : null,
        song_id: this.csvRowSongId(row),
        date_recorded: this.csvDetectedDateColumn
          ? this.parseCsvDate(row.original_data[this.csvDetectedDateColumn] || '')
          : this.csvDateOverride,
        type: row.row_type !== undefined ? row.row_type : (isProductRow ? 'Merch' : this.csvEarningType),
        description: row.row_description !== undefined ? row.row_description : this.csvDescription,
        amount: row.earning_amount,
        calculate_royalties: this.csvCalculateRoyalties,
      };
    });

    const totalAmount = bulkEarnings.reduce((sum, e) => sum + (e.amount || 0), 0);
    const skippedCount = this.csvDataAll.length - matchedRows.length;
    const confirmMsg = skippedCount > 0
      ? `Import ${matchedRows.length} matched earnings totalling ${this.formatCurrency(totalAmount)}? (${skippedCount} unmatched rows will be skipped.) Processing will happen in the background.`
      : `Import ${matchedRows.length} earnings totalling ${this.formatCurrency(totalAmount)}? Processing will happen in the background.`;

    const confirmed = await this.confirmationService.confirm({
      title: 'Confirm CSV Import',
      message: confirmMsg,
      confirmText: 'Import',
      cancelText: 'Cancel',
      type: 'info'
    });
    if (!confirmed) return;

    this.loading = true;

    this.adminService.bulkAddEarnings(bulkEarnings).subscribe({
      next: () => {
        this.loading = false;
        this.importStartedCount = matchedRows.length;
        this.showImportStartedModal = true;
        this.removeCsvFile();
      },
      error: (error) => {
        console.error('Error saving CSV earnings:', error);
        this.loading = false;
        this.notificationService.showError('Error importing earnings from CSV');
      }
    });
  }

  downloadUnmatchedCsv(): void {
    if (!this.csvProcessingResult) {
      return;
    }

    // Get all unmatched rows from the original processing result
    const unmatchedRows = this.csvProcessingResult.data.filter(row => !row.matched_release && !row.matched_product);
    
    if (unmatchedRows.length === 0) {
      this.notificationService.showInfo('No unmatched rows to download');
      return;
    }

    // Get headers from the first row's original_data
    const headers = Object.keys(unmatchedRows[0].original_data);
    
    // Generate CSV content
    const csvContent = this.generateCsvContent(headers, unmatchedRows.map(row => row.original_data));
    
    // Create and download file
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    
    if (link.download !== undefined) {
      const url = URL.createObjectURL(blob);
      link.setAttribute('href', url);
      
      // Generate filename with timestamp
      const timestamp = new Date().toISOString().slice(0, 19).replace(/[:.]/g, '-');
      const originalFilename = this.csvFile?.name?.replace('.csv', '') || 'earnings';
      link.setAttribute('download', `${originalFilename}_unmatched_${timestamp}.csv`);
      
      link.style.visibility = 'hidden';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      
      this.notificationService.showSuccess(`Downloaded ${unmatchedRows.length} unmatched rows as CSV`);
    }
  }

  private generateCsvContent(headers: string[], rows: { [key: string]: string }[]): string {
    // Escape CSV values that contain commas, quotes, or newlines
    const escapeCsvValue = (value: string): string => {
      if (value.includes(',') || value.includes('"') || value.includes('\n') || value.includes('\r')) {
        return `"${value.replace(/"/g, '""')}"`;
      }
      return value;
    };

    // Create header row
    const csvHeaders = headers.map(header => escapeCsvValue(header)).join(',');
    
    // Create data rows
    const csvRows = rows.map(row => 
      headers.map(header => escapeCsvValue(row[header] || '')).join(',')
    );
    
    // Combine headers and data
    return [csvHeaders, ...csvRows].join('\n');
  }

  toggleManualForm(): void {
    this.manualFormCollapsed = !this.manualFormCollapsed;
  }

  toggleAddRowsDropdown(): void {
    console.log('Toggle dropdown clicked, current state:', this.showAddRowsDropdown);
    this.showAddRowsDropdown = !this.showAddRowsDropdown;
    console.log('New state:', this.showAddRowsDropdown);
  }

  hideAddRowsDropdown(): void {
    this.showAddRowsDropdown = false;
  }

  parseCsvDate(value: string): string {
    if (!value) return this.csvDateOverride;
    const d = new Date(value);
    if (!isNaN(d.getTime())) {
      return d.toISOString().split('T')[0];
    }
    return this.csvDateOverride;
  }

  startEditRow(row: ProcessedEarningRow): void {
    this.editingRow = row;
    this.editShowDropdown = false;
    this.editFilteredReleases = [];
    const rel = row.matched_release;
    this.editDraft = {
      description: row.row_description !== undefined ? row.row_description : this.csvDescription,
      earning_amount: row.earning_amount,
      type: row.row_type !== undefined ? row.row_type : this.csvEarningType,
      release_id: rel?.id || 0,
      release_search_term: rel ? `${rel.catalog_no}: ${rel.title}` : ''
    };
  }

  confirmEditRow(): void {
    if (!this.editingRow) return;
    this.editingRow.row_description = this.editDraft.description;
    this.editingRow.row_type = this.editDraft.type;
    this.editingRow.earning_amount = this.editDraft.earning_amount;
    if (this.editDraft.release_id && this.editDraft.release_id !== this.editingRow.matched_release?.id) {
      const rel = this.editFilteredReleases.find(r => r.id === this.editDraft.release_id);
      if (rel) {
        this.editingRow.matched_release = { id: rel.id, catalog_no: rel.catalog_no, title: rel.title };
        // The song belonged to the previous release
        this.editingRow.matched_song = null;
      }
    }
    this.editingRow = null;
    this.editShowDropdown = false;
    // Recalculate totals
    this.csvTotalAmount = this.csvDataAll.reduce((sum, r) => sum + r.earning_amount, 0);
  }

  cancelEditRow(): void {
    this.editingRow = null;
    this.editShowDropdown = false;
  }

  onEditReleaseSearch(term: string): void {
    this.editDraft.release_search_term = term;
    this.editDraft.release_id = 0;
    if (term.length === 0) this.editFilteredReleases = [];
    this.editSearchSubject.next(term);
    this.editShowDropdown = true;
  }

  onEditReleaseFocus(): void {
    this.editShowDropdown = true;
    this.editSearchSubject.next(this.editDraft.release_search_term);
  }

  onEditReleaseBlur(): void {
    setTimeout(() => { this.editShowDropdown = false; }, 200);
  }

  selectEditRelease(release: { id: number; catalog_no?: string; title: string; brand?: { brand_name: string } }): void {
    this.editDraft.release_id = release.id;
    this.editDraft.release_search_term = release.catalog_no ? `${release.catalog_no}: ${release.title}` : release.title;
    this.editShowDropdown = false;
  }

  getRowDescription(row: ProcessedEarningRow): string {
    return row.row_description !== undefined ? row.row_description : this.csvDescription;
  }

  getRowType(row: ProcessedEarningRow): string {
    return row.row_type !== undefined ? row.row_type : this.csvEarningType;
  }

  hasRowOverride(row: ProcessedEarningRow): boolean {
    return row.row_description !== undefined || row.row_type !== undefined;
  }

  formatCurrency(amount: number): string {
    return '₱' + amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  getAmountClass(amount: number | undefined): string {
    return amount !== undefined && amount < 0 ? 'text-danger' : '';
  }

  private escapeHtml(text: string): string {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }
}