import { Component, Input, Output, EventEmitter, OnInit, OnDestroy, ElementRef, ViewChild, forwardRef, Renderer2 } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule, NG_VALUE_ACCESSOR, ControlValueAccessor } from '@angular/forms';
import { GooglePlacesService, GooglePlacesPrediction, GooglePlaceDetails } from '../../../../services/google-places.service';
import { Subject, BehaviorSubject, of } from 'rxjs';
import { catchError, debounceTime, distinctUntilChanged, switchMap, takeUntil } from 'rxjs/operators';
import { IconComponent } from '../../../../components/shared/icon/icon.component';

export interface VenueSelection {
  venue: string;
  google_place_id?: string;
  venue_address?: string;
  venue_latitude?: number;
  venue_longitude?: number;
  venue_phone?: string;
  venue_website?: string;
  venue_maps_url?: string;
}

@Component({
    selector: 'app-venue-autocomplete',
    imports: [CommonModule, FormsModule, IconComponent],
    providers: [
        {
            provide: NG_VALUE_ACCESSOR,
            useExisting: forwardRef(() => VenueAutocompleteComponent),
            multi: true
        }
    ],
    templateUrl: './venue-autocomplete.component.html',
    styles: [`
    .venue-autocomplete-container {
      position: relative;
      z-index: 1000;
    }
    
    .dropdown-menu {
      display: block !important;
      position: fixed !important;
      z-index: 99999 !important;
      background: white !important;
      border: 1px solid #dee2e6 !important;
      border-radius: 0.375rem !important;
      box-shadow: 0 4px 6px rgba(0, 0, 0, 0.1) !important;
      min-width: 200px !important;
    }
    
    .venue-autocomplete-dropdown {
      border: 1px solid #ccc !important;
      border-radius: 4px !important;
      background: white !important;
      box-shadow: 0 4px 8px rgba(0, 0, 0, 0.15) !important;
    }
    
    .dropdown-item {
      border: none !important;
      padding: 0.75rem 1rem !important;
      text-align: left !important;
      background: white !important;
      width: 100% !important;
      display: block !important;
      color: #333 !important;
    }
    
    .dropdown-item:hover {
      background-color: #f8f9fa !important;
      color: #333 !important;
    }
    
    .dropdown-item.active {
      background-color: #0d6efd !important;
      color: white !important;
    }
    
    /* ── Input wrapper (positions hint overlay over the input) ──────────────── */
    .venue-input-wrapper {
      position: relative;
    }
    .venue-input-wrapper input {
      min-height: 64px;
    }

    /* ── Empty hint — overlay with pointer-events:none so clicks reach the input */
    .venue-empty-hint {
      position: absolute;
      inset: 1px; /* stay inside the input border */
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 0 14px;
      border-radius: 7px;
      cursor: text;
      pointer-events: none;
      z-index: 1;
      background: #f9fafb; /* matches tw-input bg-input-bg */
    }
    .venue-empty-icon {
      width: 32px;
      height: 32px;
      border-radius: 8px;
      background: color-mix(in srgb, var(--brand-color-adjusted, #3b82f6) 8%, white);
      display: flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
      color: var(--brand-color-adjusted, #3b82f6);
      font-size: 14px;
    }
    .venue-empty-text {
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .venue-hint-primary {
      font-size: 13px;
      color: #9ca3af;
      font-weight: 400;
    }
    .venue-hint-secondary {
      font-size: 11px;
      color: color-mix(in srgb, var(--brand-color-adjusted, #3b82f6) 15%, #d1d5db);
    }
    /* ── Filled card ─────────────────────────────────────────────────────────── */
    .venue-filled {
      display: flex;
      align-items: flex-start;
      gap: 10px;
      padding: 12px 14px;
      border: 1px solid color-mix(in srgb, var(--brand-color-adjusted, #3b82f6) 15%, #e5e7eb);
      border-radius: 8px;
      background: color-mix(in srgb, var(--brand-color-adjusted, #3b82f6) 2%, white);
    }
    .venue-filled-icon {
      width: 32px;
      height: 32px;
      border-radius: 8px;
      background: color-mix(in srgb, var(--brand-color-adjusted, #3b82f6) 10%, white);
      display: flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
      color: var(--brand-color-adjusted, #3b82f6);
      font-size: 14px;
      margin-top: 1px;
    }
    .venue-filled-body {
      flex: 1;
      min-width: 0;
    }
    .venue-filled-name {
      font-size: 14px;
      font-weight: 600;
      color: #1f2937;
      margin: 0 0 2px;
      line-height: 1.3;
    }
    .venue-filled-address {
      font-size: 12px;
      color: #9ca3af;
      margin: 0 0 6px;
    }
    .venue-filled-pills {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .venue-pill {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 2px 8px;
      border-radius: 20px;
      font-size: 11px;
      font-weight: 500;
      text-decoration: none;
    }
    .venue-pill--phone {
      background: color-mix(in srgb, var(--brand-color-adjusted, #3b82f6) 10%, white);
      color: var(--brand-color-adjusted, #3b82f6);
    }
    .venue-pill--website {
      background: var(--brand-color-adjusted, #3b82f6);
      color: #fff;
    }
    .venue-pill--website:hover {
      background: color-mix(in srgb, var(--brand-color-adjusted, #3b82f6) 85%, black);
      color: #fff;
    }
    .venue-dismiss {
      flex-shrink: 0;
      width: 28px;
      height: 28px;
      border: none;
      background: transparent;
      color: color-mix(in srgb, var(--brand-color-adjusted, #3b82f6) 15%, #d1d5db);
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      border-radius: 6px;
      transition: color 0.15s, background 0.15s;
      padding: 0;
      margin-top: 1px;
    }
    .venue-dismiss:hover {
      color: var(--brand-color-adjusted, #3b82f6);
      background: color-mix(in srgb, var(--brand-color-adjusted, #3b82f6) 10%, white);
    }
    .venue-dismiss:disabled {
      opacity: 0.4;
      cursor: not-allowed;
    }

    .has-error .venue-empty-hint,
    .has-error .venue-filled {
      border-color: #FCA5A5; // semantic — not brand
    }
  `]
})
export class VenueAutocompleteComponent implements OnInit, OnDestroy, ControlValueAccessor {
  @Input() placeholder = 'Search for a venue...';
  @Input() required = false;
  @Input() hasError = false;
  @Input() disabled = false;
  @Output() venueSelected = new EventEmitter<VenueSelection>();
  
  @ViewChild('searchInput', { static: true }) searchInput!: ElementRef<HTMLInputElement>;
  
  searchQuery = '';
  displayValue = '';
  predictions: GooglePlacesPrediction[] = [];
  selectedVenue: VenueSelection | null = null;
  showDropdown = false;
  isLoading = false;
  selectedIndex = -1;
  isFocused = false;
  dropdownTop: number | null = 0;
  dropdownBottom: number | null = null;
  dropdownMaxHeight = 400;
  dropdownLeft = 0;
  dropdownWidth = 0;
  dropdownElement: HTMLElement | null = null;
  
  private searchSubject = new BehaviorSubject<string>('');
  private destroy$ = new Subject<void>();
  
  // ControlValueAccessor implementation
  private onChange = (value: VenueSelection | null) => {};
  private onTouched = () => {};
  
  constructor(
    private googlePlacesService: GooglePlacesService,
    private renderer: Renderer2,
    private elementRef: ElementRef
  ) {}
  
  focus(): void {
    this.searchInput.nativeElement.focus();
  }

  ngOnInit(): void {
    this.setupSearch();
    this.setupWindowEvents();
  }
  
  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
    this.removeDropdownFromBody();
  }
  
  // ControlValueAccessor methods
  writeValue(value: VenueSelection | null): void {
    if (value) {
      this.selectedVenue = value;
      this.displayValue = value.venue;
      this.searchQuery = value.venue;
    } else {
      this.selectedVenue = null;
      this.displayValue = '';
      this.searchQuery = '';
    }
  }
  
  registerOnChange(fn: (value: VenueSelection | null) => void): void {
    this.onChange = fn;
  }
  
  registerOnTouched(fn: () => void): void {
    this.onTouched = fn;
  }
  
  setDisabledState(isDisabled: boolean): void {
    if (this.searchInput) {
      this.searchInput.nativeElement.disabled = isDisabled;
    }
  }
  
  private setupSearch(): void {
    this.searchSubject.pipe(
      debounceTime(300),
      distinctUntilChanged(),
      switchMap(query => {
        if (query.length < 3) {
          return of([]);
        }
        this.isLoading = true;
        return this.googlePlacesService.getPlacePredictions(query).pipe(
          // Handle errors here: letting one through would end the stream and stop all later searches
          catchError(error => {
            console.error('Error getting place predictions:', error);
            return of([] as GooglePlacesPrediction[]);
          })
        );
      }),
      takeUntil(this.destroy$)
    ).subscribe({
      next: (predictions) => {
        this.predictions = predictions || [];
        this.isLoading = false;
        this.selectedIndex = -1;
        if (this.predictions.length > 0) {
          setTimeout(() => {
            this.calculateDropdownPosition();
          }, 0);
        } else {
          this.removeDropdownFromBody();
        }
      }
    });
  }
  
  onInputChange(event: any): void {
    const value = event.target.value;
    this.searchQuery = value;
    this.displayValue = value;
    
    // If user is typing and we have a selected venue, clear it
    if (this.selectedVenue && value !== this.selectedVenue.venue) {
      this.selectedVenue = null;
      this.onChange(null);
      this.venueSelected.emit({ venue: value });
    }
    
    // Update the form control value for manual entry
    if (!this.selectedVenue) {
      const manualVenue: VenueSelection = { 
        venue: value,
        google_place_id: undefined,
        venue_address: undefined,
        venue_latitude: undefined,
        venue_longitude: undefined,
        venue_phone: undefined,
        venue_website: undefined,
        venue_maps_url: undefined
      };
      this.onChange(manualVenue);
      this.venueSelected.emit(manualVenue);
    }
    
    this.searchSubject.next(value);
    this.showDropdown = true;
    setTimeout(() => this.calculateDropdownPosition(), 0);
  }
  
  onFocus(): void {
    this.isFocused = true;
    this.showDropdown = this.predictions.length > 0 || this.searchQuery.length >= 3;
    if (this.showDropdown) {
      this.calculateDropdownPosition();
    }
  }


  private isInputVisible(): boolean {
    // Check if input should be visible based on our conditional logic
    return !this.selectedVenue || !this.selectedVenue.google_place_id;
  }
  
  onBlur(): void {
    // Delay hiding dropdown to allow click events on dropdown items
    setTimeout(() => {
      this.isFocused = false;
      this.removeDropdownFromBody();
      this.onTouched();
    }, 200);
  }
  
  selectPlace(prediction: GooglePlacesPrediction): void {
    this.isLoading = true;
    this.removeDropdownFromBody();
    
    this.googlePlacesService.getPlaceDetails(prediction.place_id).subscribe({
      next: (placeDetails: GooglePlaceDetails) => {
        const venueData = this.googlePlacesService.convertPlaceToVenueData(placeDetails);
        this.selectedVenue = venueData;
        this.displayValue = venueData.venue;
        this.searchQuery = venueData.venue;
        
        this.onChange(venueData);
        this.venueSelected.emit(venueData);
        this.isLoading = false;
      },
      error: (error) => {
        console.error('Error getting place details:', error);
        // Fallback to basic venue info
        const basicVenue: VenueSelection = { venue: prediction.description };
        this.selectedVenue = basicVenue;
        this.displayValue = prediction.description;
        this.searchQuery = prediction.description;
        
        this.onChange(basicVenue);
        this.venueSelected.emit(basicVenue);
        this.isLoading = false;
      }
    });
  }
  
  clearSelection(): void {
    this.selectedVenue = null;
    this.displayValue = '';
    this.searchQuery = '';
    this.predictions = [];
    this.showDropdown = false;
    
    // Remove any existing dropdown
    this.removeDropdownFromBody();
    
    const emptyVenue: VenueSelection = { venue: '' };
    this.onChange(emptyVenue);
    this.venueSelected.emit(emptyVenue);
    
    // Focus the input after the DOM updates to show it
    setTimeout(() => {
      if (this.searchInput && this.searchInput.nativeElement) {
        this.searchInput.nativeElement.focus();
      }
    }, 0);
  }
  
  trackByPlaceId(index: number, prediction: GooglePlacesPrediction): string {
    return prediction.place_id;
  }

  private setupWindowEvents(): void {
    // Recalculate dropdown position on window resize or scroll
    const handlePositionUpdate = () => {
      if (this.dropdownElement) {
        this.calculateDropdownPosition();
        this.createOrUpdateDropdown();
      }
    };

    window.addEventListener('resize', handlePositionUpdate);
    window.addEventListener('scroll', handlePositionUpdate, true);
    
    // Clean up listeners on destroy
    this.destroy$.subscribe(() => {
      window.removeEventListener('resize', handlePositionUpdate);
      window.removeEventListener('scroll', handlePositionUpdate, true);
    });
  }

  private calculateDropdownPosition(): void {
    // Don't show dropdown if we have a selected Google Place
    if (this.selectedVenue && this.selectedVenue.google_place_id) {
      this.removeDropdownFromBody();
      return;
    }
    
    let inputElement: HTMLElement | null = null;
    
    // Try ViewChild first
    if (this.searchInput && this.searchInput.nativeElement) {
      inputElement = this.searchInput.nativeElement;
    } else {
      // Fallback: find input in our component's element
      const containerElement = this.elementRef.nativeElement;
      inputElement = containerElement.querySelector('input[type="text"]') as HTMLElement;
    }
    
    if (!inputElement) {
      return;
    }
    
    // Wait a tick to ensure element is rendered
    setTimeout(() => {
      const rect = inputElement!.getBoundingClientRect();
      
      // Ensure we have valid dimensions
      if (rect.width === 0 || rect.height === 0) {
        // Retry once after a short delay
        setTimeout(() => {
          const retryRect = inputElement!.getBoundingClientRect();
          if (retryRect.width > 0 && retryRect.height > 0) {
            this.setDropdownPosition(retryRect);
          }
        }, 50);
        return;
      }
      
      this.setDropdownPosition(rect);
    }, 0);
  }
  
  private setDropdownPosition(rect: DOMRect): void {
    // The dropdown is position: fixed, so use viewport coordinates without scroll offsets
    const gap = 2;
    this.dropdownTop = rect.bottom + gap;
    this.dropdownBottom = null;
    this.dropdownLeft = rect.left;
    this.dropdownWidth = rect.width;
    
    // Ensure dropdown doesn't go off screen
    const minSpace = 300;
    const viewportHeight = window.innerHeight;
    const spaceBelow = viewportHeight - rect.bottom;
    const spaceAbove = rect.top;
    
    // If not enough space below but more space above, position above the input
    const placeAbove = spaceBelow < minSpace && spaceAbove > spaceBelow;
    if (placeAbove) {
      this.dropdownTop = null;
      this.dropdownBottom = viewportHeight - rect.top + gap;
    }
    this.dropdownMaxHeight = Math.max(100, Math.min(400, (placeAbove ? spaceAbove : spaceBelow) - 10));
    
    // Now create or update the dropdown with the calculated position
    this.createOrUpdateDropdown();
  }

  private createOrUpdateDropdown(): void {
    if (this.predictions.length === 0) {
      this.removeDropdownFromBody();
      return;
    }

    if (!this.dropdownElement) {
      // Create dropdown element
      this.dropdownElement = this.renderer.createElement('div');
      this.renderer.addClass(this.dropdownElement, 'venue-autocomplete-portal-dropdown');
      
      // Set styles with explicit font settings
      this.renderer.setStyle(this.dropdownElement, 'position', 'fixed');
      this.renderer.setStyle(this.dropdownElement, 'background', '#fff');
      this.renderer.setStyle(this.dropdownElement, 'border', '2px solid #007bff');
      this.renderer.setStyle(this.dropdownElement, 'border-radius', '8px');
      this.renderer.setStyle(this.dropdownElement, 'box-shadow', '0 8px 16px rgba(0,0,0,0.2)');
      this.renderer.setStyle(this.dropdownElement, 'z-index', '2147483647');
      this.renderer.setStyle(this.dropdownElement, 'overflow-y', 'auto');
      this.renderer.setStyle(this.dropdownElement, 'pointer-events', 'auto');
      
      // Add explicit font and text styling to ensure visibility
      this.renderer.setStyle(this.dropdownElement, 'font-family', 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif');
      this.renderer.setStyle(this.dropdownElement, 'font-size', '14px');
      this.renderer.setStyle(this.dropdownElement, 'line-height', '1.5');
      this.renderer.setStyle(this.dropdownElement, 'color', '#212529');
      
      // Add to body
      this.renderer.appendChild(document.body, this.dropdownElement);
    }
    
    // Update position
    this.renderer.setStyle(this.dropdownElement, 'top', this.dropdownTop === null ? 'auto' : `${this.dropdownTop}px`);
    this.renderer.setStyle(this.dropdownElement, 'bottom', this.dropdownBottom === null ? 'auto' : `${this.dropdownBottom}px`);
    this.renderer.setStyle(this.dropdownElement, 'max-height', `${this.dropdownMaxHeight}px`);
    this.renderer.setStyle(this.dropdownElement, 'left', `${this.dropdownLeft}px`);
    this.renderer.setStyle(this.dropdownElement, 'width', `${this.dropdownWidth}px`);
    
    // Update content
    this.updateDropdownContent();
  }

  private updateDropdownContent(): void {
    if (!this.dropdownElement) return;
    
    // Clear existing content
    this.dropdownElement.innerHTML = '';
    
    // Add header using innerHTML for simplicity
    const header = this.renderer.createElement('div');
    this.renderer.setStyle(header, 'padding', '12px');
    this.renderer.setStyle(header, 'background', '#f8f9fa');
    this.renderer.setStyle(header, 'border-bottom', '1px solid #dee2e6');
    this.renderer.setStyle(header, 'font-size', '12px');
    this.renderer.setStyle(header, 'color', '#6c757d');
    this.renderer.setStyle(header, 'font-family', 'inherit');
    this.renderer.setStyle(header, 'font-weight', '400');
    
    // Use simple text content first to test visibility
    header.textContent = `📍 Found ${this.predictions.length} venue suggestions:`;
    
    this.renderer.appendChild(this.dropdownElement, header);
    
    // Add predictions
    this.predictions.forEach((prediction) => {
      const item = this.renderer.createElement('div');
      this.renderer.setStyle(item, 'padding', '12px 16px');
      this.renderer.setStyle(item, 'cursor', 'pointer');
      this.renderer.setStyle(item, 'border-bottom', '1px solid #eee');
      this.renderer.setStyle(item, 'transition', 'background-color 0.2s');
      
      // Add hover effects
      this.renderer.listen(item, 'mouseenter', () => {
        this.renderer.setStyle(item, 'background-color', '#f8f9fa');
      });
      this.renderer.listen(item, 'mouseleave', () => {
        this.renderer.setStyle(item, 'background-color', 'white');
      });
      
      // Add click handler
      this.renderer.listen(item, 'click', () => {
        this.selectPlace(prediction);
      });
      
      // Create a simple text representation using structured formatting
      const mainText = prediction.structured_formatting?.main_text || '';
      const secondaryText = prediction.structured_formatting?.secondary_text || '';
      const displayText = secondaryText ? `${mainText} - ${secondaryText}` : (mainText || prediction.description || 'Unknown venue');
      item.textContent = displayText;
      
      // Add explicit styling to ensure text is visible
      this.renderer.setStyle(item, 'color', '#212529');
      this.renderer.setStyle(item, 'font-family', 'inherit');
      this.renderer.setStyle(item, 'font-size', '14px');
      this.renderer.setStyle(item, 'line-height', '1.5');
      
      this.renderer.appendChild(this.dropdownElement, item);
    });
  }

  private escapeHtml(text: string): string {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  private removeDropdownFromBody(): void {
    if (this.dropdownElement) {
      this.renderer.removeChild(document.body, this.dropdownElement);
      this.dropdownElement = null;
    }
  }
}