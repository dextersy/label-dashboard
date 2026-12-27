import { Component, ElementRef, EventEmitter, Input, OnChanges, OnDestroy, Output, SimpleChanges, ViewChild } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subject, Subscription, catchError, map, of, switchMap, takeUntil, timer } from 'rxjs';
import { ProductService } from '../../../services/product.service';
import { Product } from '../../../models/product.model';
import { IconComponent } from '../../../components/shared/icon/icon.component';
import { VinylSpinnerComponent } from '../../../components/shared/vinyl-spinner/vinyl-spinner.component';

/** Searchable product picker. Usage: `<app-product-autocomplete inputId="x" [(productId)]="id" />` */
@Component({
  selector: 'app-product-autocomplete',
  standalone: true,
  imports: [CommonModule, FormsModule, IconComponent, VinylSpinnerComponent],
  templateUrl: './product-autocomplete.component.html',
})
export class ProductAutocompleteComponent implements OnChanges, OnDestroy {
  /** Id for the text input, so a `<label for>` can point to it. Must be unique on the page. */
  @Input({ required: true }) inputId!: string;
  /** Selected product. The parent can set it to preselect a product, or to null to clear the field. */
  @Input() productId: number | null = null;
  @Output() productIdChange = new EventEmitter<number | null>();

  @ViewChild('listbox') listbox?: ElementRef<HTMLElement>;

  query = '';
  results: Product[] = [];
  hasMore = false;
  open = false;
  loading = false;
  failed = false;
  activeIndex = -1;
  preselecting = false;
  /** Why the preselected product couldn't be shown: it no longer exists, or the request failed. */
  preselectError: 'missing' | 'failed' | null = null;

  private selected: Product | null = null;
  private readonly search$ = new Subject<string>();
  private replacingAll = false;
  private preselectSub?: Subscription;
  private readonly destroy$ = new Subject<void>();

  constructor(private productService: ProductService) {
    this.search$.pipe(
      switchMap(search => timer(search ? 300 : 0).pipe(
        switchMap(() => this.productService.getProducts({ search, limit: 20 })),
        map(({ products, total }) => ({ products, total, failed: false })),
        catchError(() => of({ products: [] as Product[], total: 0, failed: true })),
      )),
      takeUntil(this.destroy$),
    ).subscribe(({ products, total, failed }) => {
      const exact = this.findExactMatch(products);
      this.results = exact ? [exact, ...products.filter(p => p !== exact)] : products;
      this.hasMore = total > products.length;
      this.failed = failed;
      this.loading = false;
      // Only an exact match is highlighted, so Enter can't pick a merely similar product
      this.activeIndex = exact ? 0 : -1;
    });
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (!changes['productId']) return;
    if (this.productId === null) this.cancelPreselect();
    // The user's own changes are already in `selected`. Anything else came from the parent.
    if (this.productId === (this.selected?.id ?? null)) return;

    this.cancelPreselect();
    this.preselectError = null;
    this.selected = null;
    this.query = '';
    if (this.productId !== null) this.preselect(this.productId);
  }

  ngOnDestroy(): void {
    this.cancelPreselect();
    this.destroy$.next();
    this.destroy$.complete();
  }

  get hasSelection(): boolean {
    return !!this.selected;
  }

  label(product: Product): string {
    return product.sku ? `${product.sku} : ${product.name}` : product.name;
  }

  onFocus(input: HTMLInputElement): void {
    if (this.selected) {
      input.select(); // typing replaces the current product
    } else {
      this.openList();
    }
  }

  onBeforeInput(input: HTMLInputElement): void {
    this.replacingAll = input.selectionStart === 0 && input.selectionEnd === input.value.length;
  }

  onQueryChange(): void {
    // Part of a chosen product's label is not a useful search, so keep only what was typed
    if (this.selected && !this.replacingAll) {
      this.query = this.insertedText(this.label(this.selected), this.query);
    }
    this.deselect();
    this.openList();
  }

  onBlur(): void {
    this.open = false;
    // Leftover text would look like a chosen product
    if (!this.selected) this.query = '';
  }

  onKeydown(event: KeyboardEvent): void {
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp':
        event.preventDefault();
        if (!this.open) {
          if (!this.selected) this.openList();
        } else {
          this.moveActive(event.key === 'ArrowDown' ? 1 : -1);
        }
        break;
      case 'Enter':
        if (this.open) {
          event.preventDefault(); // don't submit the form
          const product = this.results[this.activeIndex];
          if (!this.loading && product) this.select(product);
        }
        break;
      case 'Escape':
        this.open = false;
        break;
    }
  }

  select(product: Product): void {
    this.cancelPreselect();
    this.setSelected(product);
    this.productIdChange.emit(product.id);
  }

  clear(input: HTMLInputElement): void {
    this.deselect();
    this.query = '';
    input.focus();
    this.openList();
  }

  private setSelected(product: Product): void {
    this.selected = product;
    this.query = this.label(product);
    this.open = false;
    this.preselectError = null;
  }

  retryPreselect(): void {
    if (this.productId !== null) this.preselect(this.productId);
  }

  private preselect(id: number): void {
    this.preselectError = null;
    this.preselecting = true;
    this.preselectSub = this.productService.getProduct(id).subscribe({
      next: product => {
        this.preselecting = false;
        this.setSelected(product);
      },
      error: (error: HttpErrorResponse) => {
        this.preselecting = false;
        if (error.status === 403 || error.status === 404) {
          this.preselectError = 'missing';
          this.productIdChange.emit(null);
        } else {
          // The product is still valid, only its name couldn't be loaded
          this.preselectError = 'failed';
        }
      },
    });
  }

  private cancelPreselect(): void {
    this.preselectSub?.unsubscribe();
    this.preselecting = false;
  }

  /** The one product whose SKU, barcode or name is exactly the search text, if any. */
  private findExactMatch(products: Product[]): Product | null {
    const search = this.query.trim().toLowerCase();
    if (!search) return null;
    for (const key of ['sku', 'barcode', 'name'] as const) {
      const matches = products.filter(p => p[key]?.trim().toLowerCase() === search);
      if (matches.length) return matches.length === 1 ? matches[0] : null;
    }
    return null;
  }

  /** What an edit added to `before` to make `after`. Empty for a deletion. */
  private insertedText(before: string, after: string): string {
    const max = Math.min(before.length, after.length);
    let start = 0;
    while (start < max && before[start] === after[start]) start++;
    let end = 0;
    while (end < max - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
    return after.slice(start, after.length - end);
  }

  private deselect(): void {
    this.cancelPreselect();
    this.preselectError = null;
    if (!this.selected && this.productId === null) return;
    this.selected = null;
    this.productIdChange.emit(null);
  }

  private openList(): void {
    this.open = true;
    this.loading = true;
    this.activeIndex = -1;
    this.search$.next(this.query.trim());
  }

  private moveActive(step: 1 | -1): void {
    const count = this.results.length;
    if (this.loading || !count) return;
    this.activeIndex = this.activeIndex < 0
      ? (step === 1 ? 0 : count - 1)
      : (this.activeIndex + step + count) % count;
    this.listbox?.nativeElement.querySelectorAll('[role="option"]')[this.activeIndex]
      ?.scrollIntoView({ block: 'nearest' });
  }
}
