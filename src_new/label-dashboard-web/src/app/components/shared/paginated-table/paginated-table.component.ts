import { Component, Input, Output, EventEmitter, OnInit, OnChanges, OnDestroy, SimpleChanges, TemplateRef, ContentChild, HostListener, HostBinding, SecurityContext } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { IconComponent } from '../icon/icon.component';
import { VinylSpinnerComponent } from '../vinyl-spinner/vinyl-spinner.component';
import { SafeHtml, DomSanitizer } from '@angular/platform-browser';

export interface PaginationInfo {
  current_page: number;
  total_pages: number;
  total_count: number;
  per_page: number;
  has_next: boolean;
  has_prev: boolean;
}

export interface TableAction {
  icon: string;                          // app-icon name e.g. 'trash'
  label: string;
  handler: (item: any) => void;
  type?: 'primary' | 'secondary' | 'danger';
  hidden?: (item: any) => boolean;       // Return true to hide for a given row
  primary?: boolean;                     // Mark as the row's primary action (executed on row click)
  group?: string;                        // Group name for visual grouping in the kebab menu
}

export interface HeaderAction {
  icon: string | (() => string);         // app-icon name, or function for dynamic icon names (e.g. 'spinner')
  label: string | (() => string);        // Button label, or function for dynamic text
  handler: () => void;
  type?: 'primary' | 'secondary' | 'danger';
  disabled?: () => boolean;
  hidden?: () => boolean;
  title?: string | (() => string);
}

export interface TableColumn {
  key: string;
  label: string;
  searchable?: boolean;
  sortable?: boolean;
  type?: 'text' | 'number' | 'date' | 'select';
  options?: { value: string; label: string }[]; // For select type
  formatter?: (item: any) => string | SafeHtml; // Custom formatter function
  align?: 'left' | 'center' | 'right'; // Column alignment
  mobileClass?: string; // CSS classes for mobile responsiveness
  tabletClass?: string; // CSS classes for tablet responsiveness
  showBreakdownButton?: boolean; // Show breakdown button for earnings columns
  showBreakdownAlways?: boolean; // Show breakdown button even when value is 0 (e.g. for columns that may have pending records)
  /**
   * Render formatter output as HTML instead of plain text.
   *
   * SECURITY CONTRACT:
   * - If the formatter returns a plain string, it goes through Angular's sanitizer which strips
   *   inline styles. This is safe for formatters that only use CSS classes.
   * - If the formatter needs inline styles, it MUST return
   *   `this.sanitizer.bypassSecurityTrustHtml(html)` (a SafeHtml object) instead of a plain string.
   *   In that case, ALL user-supplied data embedded in the HTML string MUST be escaped with
   *   escapeHtml() before insertion. Failure to do so creates XSS vulnerabilities.
   * - Static strings, CSS class names, and numeric values do not need escaping.
   */
  renderHtml?: boolean;
  cardHeader?: boolean; // Use this column as the card title in mobile view
  hideDataLabel?: boolean; // Hide the data-label prefix in mobile card view
  maxWidth?: string; // Cap column width and wrap text (e.g. '200px')
  minWidth?: string; // Set a minimum column width (e.g. '220px')
  hidden?: boolean; // Exclude from table rendering but keep in search filters
  mergeCell?: boolean; // When item[key] is truthy, render row as a full-width merged cell (mobile only)
  mobileGroup?: string; // Collapse this column into the group's main column on mobile
  mobileGroupMain?: boolean; // This column is the prominent one; other group members render as secondary text inside it
}

export interface SearchFilters {
  [key: string]: string;
}

export interface SortInfo {
  column: string;
  direction: 'asc' | 'desc';
}

@Component({
    selector: 'app-paginated-table',
    imports: [CommonModule, FormsModule, IconComponent, VinylSpinnerComponent],
    templateUrl: './paginated-table.component.html',
    styleUrl: './paginated-table.component.scss'
})
export class PaginatedTableComponent implements OnInit, OnChanges, OnDestroy {
  // Prevent the `title` @Input from leaking onto the host element as an HTML attribute,
  // which would override all inner title tooltips with the table's title text.
  @HostBinding('attr.title') protected readonly hostTitle = null;

  constructor(private sanitizer: DomSanitizer) {}
  @Input() title: string = '';
  @Input() data: any[] = [];
  @Input() pagination: PaginationInfo | null = null;
  @Input() loading: boolean = false;
  @Input() columns: TableColumn[] = [];
  @Input() showSearch: boolean = true;
  @Input() showSortableHeaders: boolean = false;
  @Input() sortInfo: SortInfo | null = null;
  @Input() showActionsColumn: boolean = false;
  @Input() actions: TableAction[] = [];  // Structured actions rendered as a list in the kebab menu
  @Input() responsiveMode: 'card' | 'financial' = 'card'; // Choose responsive behavior
  @Input() enableBulkOperations: boolean = false; // Enable bulk operations functionality
  @Input() bulkOperationsLoading: boolean = false; // Loading state for all operations (single and bulk)
  @Input() rowClassGetter?: (item: any) => string; // Function to get CSS classes for each row
  @Input() headerActions: HeaderAction[] = []; // Action buttons rendered above the table
  @Input() rowClickable: boolean = false;
  @Input() compact: boolean = false;
  @Input() maxHeight: string = '70vh';
  @Input() initialFilters: SearchFilters = {};
  @Output() pageChange = new EventEmitter<number>();
  @Output() filtersChange = new EventEmitter<SearchFilters>();
  @Output() sortChange = new EventEmitter<SortInfo | null>();
  @Output() selectedItemsChange = new EventEmitter<any[]>(); // Emit selected items for bulk operations
  @Output() breakdownButtonClick = new EventEmitter<{item: any, columnKey: string}>();
  @Output() rowClick = new EventEmitter<any>();

  @ContentChild('tableContent', { static: false }) tableContent!: TemplateRef<any>;
  @ContentChild('actionsContent', { static: false }) actionsContent!: TemplateRef<any>;
  @ContentChild('customButtons', { static: false }) customButtons!: TemplateRef<any>;
  @ContentChild('bulkOperationsContent', { static: false }) bulkOperationsContent!: TemplateRef<any>;
  @ContentChild('mobileRowTemplate', { static: false }) mobileRowTemplate!: TemplateRef<any>;
  @ContentChild('mobileHeaderTemplate', { static: false }) mobileHeaderTemplate!: TemplateRef<any>;
  @ContentChild('toolbarContent', { static: false }) toolbarContent!: TemplateRef<any>;

  displayColumns: TableColumn[] = [];

  searchFilters: SearchFilters = {};
  private searchTimeout: any;
  showSearchFilters: boolean = false;
  
  // Bulk operations state
  selectedItems: Set<any> = new Set();
  selectAllChecked: boolean = false;
  selectAllIndeterminate: boolean = false;

  // Expose Math to template
  Math = Math;

  // Kebab menu state
  openKebabItem: any = null;
  dropdownPosition: { top: number | null; bottom: number | null; right: number; maxHeight: number; measuring: boolean } | null = null;

  // Mobile actions dropdown state
  mobileActionsOpen: boolean = false;
  mobileActionsPosition: { top: number; right: number } | null = null;

  // Close dropdown on any scroll (capture phase catches scrolling within nested containers too)
  private readonly scrollCloseHandler = () => this.closeAllKebabs();

  @HostListener('document:click', ['$event'])
  closeAllKebabs(event?: MouseEvent): void {
    // Don't close if the click originated inside a kebab dropdown or button
    // (handles native scrollbar clicks which bypass stopPropagation on the div)
    if (event && (event.target as Element).closest('.kebab-dropdown, .kebab-btn')) return;
    this.openKebabItem = null;
    this.dropdownPosition = null;
    this.mobileActionsOpen = false;
    this.mobileActionsPosition = null;
  }

  toggleMobileActions(event: Event): void {
    event.stopPropagation();
    if (this.mobileActionsOpen) {
      this.mobileActionsOpen = false;
      this.mobileActionsPosition = null;
    } else {
      const btn = (event.target as HTMLElement).closest('button') as HTMLElement;
      const rect = btn.getBoundingClientRect();
      this.mobileActionsOpen = true;
      this.mobileActionsPosition = {
        top: rect.bottom + 2,
        right: document.documentElement.clientWidth - rect.right
      };
    }
  }

  toggleKebab(item: any, event: Event): void {
    event.stopPropagation();
    if (this.openKebabItem === item) {
      this.openKebabItem = null;
      this.dropdownPosition = null;
    } else {
      const btn = (event.target as HTMLElement).closest('.kebab-btn') as HTMLElement;
      const rect = btn.getBoundingClientRect();
      const viewportHeight = document.documentElement.clientHeight;
      // Account for the mobile bottom nav bar so the dropdown doesn't open underneath it
      const bottomNavEl = document.querySelector('.mobile-bottom-nav') as HTMLElement | null;
      const bottomNavHeight = (bottomNavEl && bottomNavEl.offsetParent !== null) ? bottomNavEl.offsetHeight : 0;
      const effectiveBottom = viewportHeight - bottomNavHeight;
      const margin = 8;
      const clientWidth = document.documentElement.clientWidth;
      const right = clientWidth - rect.right;
      const spaceBelow = effectiveBottom - rect.bottom - margin;
      const spaceAbove = rect.top - margin;
      this.openKebabItem = item;
      // Phase 1: render off-screen invisibly to measure actual menu height
      this.dropdownPosition = { top: -9999, bottom: null, right, maxHeight: 9999, measuring: true };
      setTimeout(() => {
        if (this.openKebabItem !== item) return; // closed before we could measure
        const el = document.querySelector('.kebab-dropdown') as HTMLElement | null;
        const menuHeight = el ? el.scrollHeight : 300;
        // Phase 2: position using actual height
        if (spaceBelow >= menuHeight && spaceBelow >= spaceAbove) {
          // Enough room below — open downward
          this.dropdownPosition = { top: rect.bottom + 2, bottom: null, right, maxHeight: spaceBelow, measuring: false };
        } else if (spaceAbove >= menuHeight) {
          // Enough room above — flip upward
          this.dropdownPosition = { top: null, bottom: viewportHeight - rect.top + 2, right, maxHeight: spaceAbove, measuring: false };
        } else {
          // Neither direction fits the full menu — fly out to the left
          const maxHeight = effectiveBottom - margin - margin;
          const top = Math.max(margin, Math.min(rect.top, effectiveBottom - margin - maxHeight));
          this.dropdownPosition = { top, bottom: null, right: clientWidth - rect.left + 4, maxHeight, measuring: false };
        }
      });
    }
  }

  isKebabOpen(item: any): boolean {
    return this.openKebabItem === item;
  }

  resolveHeaderActionIcon(action: HeaderAction): string {
    return typeof action.icon === 'function' ? action.icon() : action.icon;
  }

  resolveHeaderActionLabel(action: HeaderAction): string {
    return typeof action.label === 'function' ? action.label() : action.label;
  }

  resolveHeaderActionTitle(action: HeaderAction): string {
    if (!action.title) return this.resolveHeaderActionLabel(action);
    return typeof action.title === 'function' ? action.title() : action.title;
  }

  isHeaderActionHidden(action: HeaderAction): boolean {
    return action.hidden ? action.hidden() : false;
  }

  isHeaderActionDisabled(action: HeaderAction): boolean {
    return action.disabled ? action.disabled() : false;
  }

  hasNonPrimaryVisibleHeaderActions(): boolean {
    return this.headerActions.some(a => a.type !== 'primary' && !this.isHeaderActionHidden(a));
  }

  hasActionsColumn(): boolean {
    return this.showActionsColumn || this.actions.length > 0;
  }

  getVisibleActions(item: any): TableAction[] {
    return this.actions.filter(a => !a.hidden || !a.hidden(item));
  }

  getVisibleActionsGrouped(item: any): { group: string | null; actions: TableAction[] }[] {
    const visible = this.getVisibleActions(item);
    const hasGroups = visible.some(a => a.group);
    if (!hasGroups) {
      return visible.length > 0 ? [{ group: null, actions: visible }] : [];
    }
    const buckets: Map<string | null, TableAction[]> = new Map();
    for (const action of visible) {
      const key = action.group ?? null;
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key)!.push(action);
    }
    return Array.from(buckets.entries()).map(([group, actions]) => ({ group, actions }));
  }

  getPrimaryAction(item: any): TableAction | null {
    return this.getVisibleActions(item).find(a => a.primary) ?? null;
  }

  isRowClickable(item: any): boolean {
    return this.rowClickable || this.getPrimaryAction(item) !== null;
  }

  onRowClick(item: any): void {
    const primary = this.getPrimaryAction(item);
    if (primary) {
      primary.handler(item);
    } else if (this.rowClickable) {
      this.rowClick.emit(item);
    }
  }

  ngOnDestroy(): void {
    document.removeEventListener('scroll', this.scrollCloseHandler, true);
  }

  private updateDisplayColumns(): void {
    this.displayColumns = this.columns.filter(c => !c.mergeCell);
  }

  ngOnInit() {
    document.addEventListener('scroll', this.scrollCloseHandler, true);
    this.updateDisplayColumns();
    // Initialize search filters for searchable columns
    let hasInitialFilter = false;
    this.displayColumns.forEach(column => {
      if (column.searchable !== false) {
        const initialValue = this.initialFilters[column.key] ?? '';
        this.searchFilters[column.key] = initialValue;
        if (initialValue) hasInitialFilter = true;
      }
    });
    // If initial filters were provided, open the search panel so filters are visible
    if (hasInitialFilter) {
      this.showSearchFilters = true;
    }
  }

  ngOnChanges(changes: SimpleChanges) {
    if (changes['columns']) {
      this.updateDisplayColumns();
    }
    if (changes['initialFilters'] && !changes['initialFilters'].firstChange) {
      const newFilters = changes['initialFilters'].currentValue as SearchFilters;
      let hasFilter = false;
      this.displayColumns.forEach(column => {
        if (column.searchable !== false) {
          const value = newFilters[column.key] ?? '';
          this.searchFilters[column.key] = value;
          if (value) hasFilter = true;
        }
      });
      if (hasFilter) {
        this.showSearchFilters = true;
      }
    }
    // Clear selection when data changes (e.g., after refresh, filter, or bulk operations)
    if (changes['data'] && !changes['data'].firstChange) {
      this.clearSelection();
    }
  }
  
  // Bulk operations methods
  onSelectAll(checked: boolean): void {
    if (checked) {
      this.data.forEach(item => this.selectedItems.add(item));
    } else {
      this.selectedItems.clear();
    }
    this.updateSelectAllState();
    this.selectedItemsChange.emit(Array.from(this.selectedItems));
  }
  
  onSelectItem(item: any, checked: boolean): void {
    if (checked) {
      this.selectedItems.add(item);
    } else {
      this.selectedItems.delete(item);
    }
    this.updateSelectAllState();
    this.selectedItemsChange.emit(Array.from(this.selectedItems));
  }
  
  isItemSelected(item: any): boolean {
    return this.selectedItems.has(item);
  }
  
  private updateSelectAllState(): void {
    const selectedCount = this.selectedItems.size;
    const totalCount = this.data.length;
    
    this.selectAllChecked = selectedCount === totalCount && totalCount > 0;
    this.selectAllIndeterminate = selectedCount > 0 && selectedCount < totalCount;
  }
  
  getSelectedCount(): number {
    return this.selectedItems.size;
  }
  
  clearSelection(): void {
    this.selectedItems.clear();
    this.updateSelectAllState();
    this.selectedItemsChange.emit([]);
  }
  
  isAnyOperationLoading(): boolean {
    return this.bulkOperationsLoading || this.loading;
  }
  
  getSelectedItemsArray(): any[] {
    return Array.from(this.selectedItems);
  }
  
  isOperationsDisabled(): boolean {
    return this.isAnyOperationLoading();
  }

  loadPage(page: number): void {
    // Clear selection when changing pages
    this.clearSelection();
    this.pageChange.emit(page);
  }

  onFilterChange(columnKey: string, value: string): void {
    this.searchFilters[columnKey] = value;
    
    // Clear existing timeout
    if (this.searchTimeout) {
      clearTimeout(this.searchTimeout);
    }
    
    // Debounce search to avoid too many API calls
    this.searchTimeout = setTimeout(() => {
      this.clearSelection();
      this.filtersChange.emit({ ...this.searchFilters });
    }, 500);
  }

  clearFilters(): void {
    this.searchFilters = {};
    this.displayColumns.forEach(column => {
      if (column.searchable !== false) {
        this.searchFilters[column.key] = '';
      }
    });
    this.clearSelection();
    this.filtersChange.emit({ ...this.searchFilters });
  }

  hasActiveFilters(): boolean {
    return Object.values(this.searchFilters).some(value => value && value.trim() !== '');
  }

  toggleSearchFilters(): void {
    this.showSearchFilters = !this.showSearchFilters;
  }

  onSort(column: TableColumn): void {
    if (!column.sortable) return;

    let newSortInfo: SortInfo | null = null;
    
    // If already sorting by this column, cycle through: asc → desc → no sort
    if (this.sortInfo && this.sortInfo.column === column.key) {
      if (this.sortInfo.direction === 'asc') {
        newSortInfo = { column: column.key, direction: 'desc' };
      } else if (this.sortInfo.direction === 'desc') {
        // Remove sort (no sort state)
        newSortInfo = null;
      }
    } else {
      // For new column, start with ascending
      newSortInfo = { column: column.key, direction: 'asc' };
    }

    this.clearSelection();
    this.sortChange.emit(newSortInfo);
  }

  getSortIconName(column: TableColumn): string {
    if (!this.sortInfo || this.sortInfo.column !== column.key) {
      return 'sort';
    }
    return this.sortInfo.direction === 'asc' ? 'sort-asc' : 'sort-desc';
  }

  getSortIconClass(column: TableColumn): string {
    if (!this.sortInfo || this.sortInfo.column !== column.key) {
      return 'tw-text-muted';
    }
    return 'tw-text-primary';
  }

  getColumnValue(item: any, column: TableColumn): any {
    // Use custom formatter if provided
    if (column.formatter) {
      const result = column.formatter(item);
      if (column.renderHtml && typeof result === 'string') {
        return this.sanitizer.sanitize(SecurityContext.HTML, result) ?? '';
      }
      return result;
    }
    
    const value = item[column.key];
    
    if (value === null || value === undefined) {
      return '';
    }
    
    // Format based on column type and key
    switch (column.type) {
      case 'date':
        if (!value) return 'Never';
        const date = new Date(value);
        // For financial responsive mode, show only date without time
        if (this.responsiveMode === 'financial') {
          return date.toLocaleDateString('en-US');
        }
        return date.toLocaleDateString('en-US') + ' ' + date.toLocaleTimeString('en-US');
      case 'number':
        // Special formatting for currency columns
        if (column.key === 'amount' || column.key === 'payment_processing_fee') {
          return new Intl.NumberFormat('en-PH', {
            style: 'currency',
            currency: 'PHP'
          }).format(typeof value === 'number' ? value : parseFloat(value) || 0);
        }
        return typeof value === 'number' ? value.toLocaleString() : value.toString();
      default:
        // Special handling for boolean columns
        if (column.key === 'is_admin') {
          return value ? '✔️' : '';
        }
        return value.toString();
    }
  }

  isNonMainGroupColumn(column: TableColumn): boolean {
    return !!column.mobileGroup && !column.mobileGroupMain;
  }

  getMobileGroupBefore(mainCol: TableColumn): TableColumn[] {
    if (!mainCol.mobileGroup || !mainCol.mobileGroupMain) return [];
    const mainIdx = this.displayColumns.indexOf(mainCol);
    return this.displayColumns.filter(
      (c, i) => c.mobileGroup === mainCol.mobileGroup && !c.mobileGroupMain && i < mainIdx
    );
  }

  getMobileGroupAfter(mainCol: TableColumn): TableColumn[] {
    if (!mainCol.mobileGroup || !mainCol.mobileGroupMain) return [];
    const mainIdx = this.displayColumns.indexOf(mainCol);
    return this.displayColumns.filter(
      (c, i) => c.mobileGroup === mainCol.mobileGroup && !c.mobileGroupMain && i > mainIdx
    );
  }

  getMergeCellValue(item: any): string | null {
    const col = this.columns.find(c => c.mergeCell);
    if (!col) return null;
    const val = item[col.key];
    return val ? String(val) : null;
  }

  getTotalColspan(): number {
    return this.displayColumns.filter(c => !c.hidden).length
      + (this.hasActionsColumn() ? 1 : 0)
      + (this.enableBulkOperations ? 1 : 0);
  }

  getPageNumbers(): number[] {
    if (!this.pagination) return [];
    
    const pages: number[] = [];
    const totalPages = this.pagination.total_pages;
    const currentPage = this.pagination.current_page;
    
    // Show up to 5 pages around current page
    const startPage = Math.max(1, currentPage - 2);
    const endPage = Math.min(totalPages, currentPage + 2);
    
    for (let i = startPage; i <= endPage; i++) {
      pages.push(i);
    }
    
    return pages;
  }

  getTableClasses(): string {
    const classes = ['table'];
    if (this.responsiveMode === 'financial') {
      classes.push('table-financial');
    }
    if (this.compact) {
      classes.push('table-compact');
    }
    return classes.join(' ');
  }

  getColumnClasses(column: TableColumn): string {
    const classes: string[] = [];
    
    if (column.mobileClass) {
      classes.push(column.mobileClass);
    }
    
    if (column.tabletClass) {
      classes.push(column.tabletClass);
    }
    
    return classes.join(' ');
  }

  onBreakdownButtonClick(item: any, columnKey: string): void {
    this.breakdownButtonClick.emit({ item, columnKey });
  }

  getMobileRowContext(item: any): any {
    return {
      $implicit: item,
      toggleKebab: (event: Event) => this.toggleKebab(item, event),
      isKebabOpen: this.isKebabOpen(item),
      visibleActions: this.getVisibleActions(item),
      onRowClick: () => this.onRowClick(item),
      isClickable: this.isRowClickable(item)
    };
  }

  getAmountClass(value: any): string {
    if (value === undefined || value === null) return '';
    const numValue = typeof value === 'number' ? value : parseFloat(value);
    return !isNaN(numValue) && numValue < 0 ? 'text-danger' : '';
  }
}