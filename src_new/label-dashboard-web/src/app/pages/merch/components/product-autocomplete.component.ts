import { Component, ElementRef, EventEmitter, Input, OnChanges, OnDestroy, Output, SimpleChanges, ViewChild } from '@angular/core';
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

  private selected: Product | null = null;
  private readonly search$ = new Subject<string>();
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
      this.results = products;
      this.hasMore = total > products.length;
      this.failed = failed;
      this.loading = false;
      this.activeIndex = this.query.trim() && products.length ? 0 : -1;
    });
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (!changes['productId'] || this.productId === (this.selected?.id ?? null)) return;

    // The parent changed the value. The user's own changes are already in `selected`.
    this.cancelPreselect();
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

  onQueryChange(): void {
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
  }

  private preselect(id: number): void {
    this.preselecting = true;
    this.preselectSub = this.productService.getProduct(id).subscribe({
      next: product => {
        this.preselecting = false;
        this.setSelected(product);
      },
      error: () => {
        // Leave the field empty so the user can search instead
        this.preselecting = false;
        this.productIdChange.emit(null);
      },
    });
  }

  private cancelPreselect(): void {
    this.preselectSub?.unsubscribe();
    this.preselecting = false;
  }

  private deselect(): void {
    this.cancelPreselect();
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
