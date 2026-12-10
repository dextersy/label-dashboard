import { Component, Input, Output, EventEmitter, OnInit, OnDestroy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { Event } from '../../../../services/event.service';
import { IconComponent } from '../../../../components/shared/icon/icon.component';
import { VinylSpinnerComponent } from '../../../../components/shared/vinyl-spinner/vinyl-spinner.component';

@Component({
    selector: 'app-event-selection',
    imports: [CommonModule, FormsModule, IconComponent, VinylSpinnerComponent],
    templateUrl: './event-selection.component.html',
    styleUrl: './event-selection.component.scss'
})
export class EventSelectionComponent implements OnInit, OnDestroy {
  @Input() events: Event[] = [];
  @Input() selectedEvent: Event | null = null;
  @Input() loading = false;
  @Input() isAdmin = false;

  @Output() eventSelected = new EventEmitter<Event>();
  @Output() createEventRequested = new EventEmitter<void>();

  isDropdownOpen = false;
  searchTerm = '';
  brokenImages = new Set<number>();

  private readonly dotGradients = [
    'linear-gradient(135deg, #3b1f7a, #6d3fd4)',
    'linear-gradient(135deg, #0f6e56, #1d9e75)',
    'linear-gradient(135deg, #993c1d, #d85a30)',
    'linear-gradient(135deg, #1e3a8a, #3b82f6)',
    'linear-gradient(135deg, #78350f, #d97706)',
  ];

  private boundHandleOutsideClick = this.handleOutsideClick.bind(this);

  constructor(private router: Router) {}

  ngOnInit(): void {
    document.addEventListener('click', this.boundHandleOutsideClick);
  }

  ngOnDestroy(): void {
    document.removeEventListener('click', this.boundHandleOutsideClick);
  }

  toggleDropdown(): void {
    if (!this.loading) {
      if (!this.isDropdownOpen) {
        this.isDropdownOpen = true;

        // Focus search input after dropdown opens
        if (this.events.length > 5) {
          setTimeout(() => {
            const searchInput = document.querySelector('.search-input') as HTMLInputElement;
            if (searchInput) {
              searchInput.focus();
            }
          }, 50);
        }
      } else {
        this.isDropdownOpen = false;
      }
    }
  }

  selectEvent(event: Event): void {
    this.eventSelected.emit(event);
    this.isDropdownOpen = false;
    this.clearSearch();
  }

  createEvent(): void {
    this.router.navigate(['/campaigns/events/new']);
    this.isDropdownOpen = false;
  }

  clearSearch(): void {
    this.searchTerm = '';
  }

  get filteredEvents(): Event[] {
    if (!this.searchTerm.trim()) {
      return this.events;
    }
    
    const term = this.searchTerm.toLowerCase();
    return this.events.filter(event => 
      event.title.toLowerCase().includes(term) ||
      event.venue.toLowerCase().includes(term) ||
      event.description?.toLowerCase().includes(term)
    );
  }

  getEventStatusText(event: Event): string {
    if ((event as any).status === 'canceled') {
      return 'Canceled';
    }
    // Check for draft status first
    if ((event as any).status === 'draft') {
      return 'Draft';
    }
    
    const now = new Date();
    const days = (event as any).days as { date_and_time: string }[] | undefined;
    const sortedDays = days && days.length > 1
      ? [...days].sort((a, b) => new Date(a.date_and_time).getTime() - new Date(b.date_and_time).getTime())
      : days;
    const lastDate = sortedDays && sortedDays.length > 1
      ? new Date(sortedDays[sortedDays.length - 1].date_and_time)
      : new Date(event.date_and_time);
    const closeTime = event.close_time ? new Date(event.close_time) : lastDate;

    if (now > lastDate) {
      return 'Past';
    } else if (now > closeTime) {
      return 'Closed';
    } else {
      return 'Open';
    }
  }

  getEventStatusClass(event: Event): string {
    const status = this.getEventStatusText(event);
    switch (status) {
      case 'Canceled':
        return 'badge-danger';
      case 'Draft':
        return 'badge-secondary';
      case 'Open':
        return 'badge-success';
      case 'Closed':
        return 'badge-warning';
      case 'Past':
        return 'badge-secondary';
      default:
        return 'badge-primary';
    }
  }

  getEventDotStyle(index: number): Record<string, string> {
    return { background: this.dotGradients[index % this.dotGradients.length] };
  }

  onImageError(domEvent: any, eventId: number): void {
    this.brokenImages.add(eventId);
  }

  onDropdownImageError(domEvent: any, eventId: number): void {
    this.brokenImages.add(eventId);
  }

  hasValidImage(event: Event): boolean {
    return !!event.poster_url && !this.brokenImages.has(event.id);
  }

  private handleOutsideClick(domEvent: MouseEvent): void {
    const target = domEvent.target as HTMLElement;
    const dropdown = target.closest('.event-selection-container');
    
    if (!dropdown && this.isDropdownOpen) {
      this.isDropdownOpen = false;
    }
  }
}