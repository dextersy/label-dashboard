import { Component, OnInit, OnDestroy, HostListener, ViewChild } from '@angular/core';
import { environment } from '../../../environments/environment';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { Subscription, of, Observable } from 'rxjs';
import { EventService, Event, CancelEventResult, FailedRefundTicket } from '../../services/event.service';
import { AuthService } from '../../services/auth.service';
import { NotificationService } from '../../services/notification.service';
import { ConfirmationService } from '../../services/confirmation.service';
import { EventPublishedService } from '../../services/event-published.service';
import { VenueAutocompleteComponent, VenueSelection } from '../events/components/venue-autocomplete/venue-autocomplete.component';
import { TicketTypesComponent } from '../events/components/ticket-types/ticket-types.component';
import { QuillModule } from 'ngx-quill';
import { downloadQRCode } from '../../utils/qr-utils';
import QRCode from 'qrcode';
import { HasUnsavedChanges } from '../../guards/unsaved-changes.guard';
import { InPageNavComponent, InPageNavTab } from '../../components/shared/in-page-nav/in-page-nav.component';
import { FloatingActionBarComponent } from '../../components/shared/floating-action-bar/floating-action-bar.component';
import { EventWalkInSettingsComponent } from '../events/components/event-walk-in-settings/event-walk-in-settings.component';
import { IconComponent } from '../../components/shared/icon/icon.component';
import { VinylSpinnerComponent } from '../../components/shared/vinyl-spinner/vinyl-spinner.component';
import { EventListingTabComponent } from '../events/components/event-listing-tab/event-listing-tab.component';
import { EventAccessTabComponent } from '../events/components/event-access-tab/event-access-tab.component';

export interface EventDayFormItem {
  id?: number;
  _tempId?: number; // client-side proxy ID for new (unsaved) days
  date_and_time: string; // datetime-local format
  label: string;
}

export interface TicketType {
  id?: number;
  event_id?: number;
  name: string;
  price: number;
  max_tickets: number;
  start_date?: string | null;
  end_date?: string | null;
  disabled?: boolean;
  special_instructions?: string | null;
  special_instructions_for_scanner?: string | null;
  showDateRange?: boolean; // UI state
  isFree?: boolean; // UI state - whether ticket is free
  isUnlimited?: boolean; // UI state - whether ticket has unlimited capacity
  days?: { id: number; date_and_time: string; label?: string | null }[]; // server-populated association
  day_ids?: number[]; // UI state - selected event day IDs
}

// Factory function for creating default ticket type
export function createDefaultTicketType(): TicketType {
  return {
    name: 'Regular',
    price: null as any, // blank by default
    max_tickets: 0,
    isFree: false
  };
}

export type EventFormSection = 'details' | 'ticketing' | 'scanner' | 'walk-in' | 'listing' | 'collaborators';

@Component({
  selector: 'app-event-form',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    VenueAutocompleteComponent,
    TicketTypesComponent,
    QuillModule,
    InPageNavComponent,
    FloatingActionBarComponent,
    EventWalkInSettingsComponent,
    IconComponent,
    VinylSpinnerComponent,
    EventListingTabComponent,
    EventAccessTabComponent
  ],
  templateUrl: './event-form.component.html',
  styleUrl: './event-form.component.scss'
})
export class EventFormComponent implements OnInit, OnDestroy, HasUnsavedChanges {
  @ViewChild(EventListingTabComponent) listingTabRef?: EventListingTabComponent;
  @ViewChild(VenueAutocompleteComponent) venueAutocompleteRef?: VenueAutocompleteComponent;
  @ViewChild(TicketTypesComponent) ticketTypesRef?: TicketTypesComponent;

  eventId: number | null = null;
  event: any = null;
  loading = false;
  saving = false;
  isNewEvent = false;
  isAdmin = false;
  get isViewer(): boolean {
    return this.event?.user_role === 'viewer';
  }
  get isManager(): boolean {
    if (this.isViewer) return false;
    if (this.isAdmin) return true;
    const eventId = this.event?.id;
    if (!eventId) return false;
    return this.authService.getEventRole(eventId) === 'manager';
  }
  pinRefreshed = false;
  showScannerQRModal = false;
  scannerQRDataUrl: string | null = null;
  scannerQRCaption: string = '';
  activeSection: EventFormSection = 'details';
  draftExpanded = false;
  
  // Form data
  eventData: any = {
    title: '',
    date_and_time: '',
    venue: '',
    description: '',
    rsvp_link: '',
    slug: '',
    poster_url: '',
    google_place_id: '',
    venue_address: '',
    venue_latitude: null,
    venue_longitude: null,
    venue_phone: '',
    venue_website: '',
    venue_maps_url: '',
    // Ticketing
    ticketing_enabled: true,
    external_ticket_link: null as string | null,
    // Ticket purchase settings
    max_tickets: 0,
    close_time: '',
    countdown_display: '1_week',
    show_tickets_remaining: true,
    supports_gcash: true,
    supports_qrph: true,
    supports_card: true,
    supports_ubp: true,
    supports_dob: true,
    supports_maya: true,
    supports_grabpay: true,
    // Scanner settings
    verification_pin: '',
    ticket_naming: 'ticket',
    status: 'draft',
    // Walk-in settings
    walk_in_enabled: false,
    walk_in_supports_cash: true,
    walk_in_supports_gcash: false,
    walk_in_supports_card: false,
    walk_in_max_count: 0
  };
  
  // Multiday state
  eventDays: EventDayFormItem[] = [];
  isMultiDay = false;
  private nextTempId = 1;

  selectedPosterFile: File | null = null;
  listingDirty = false;
  posterPreview: string | null = null;
  currentVenueSelection: VenueSelection | null = null;
  ticketTypes: TicketType[] = [];
  walkInTypes: any[] = [];
  originalEventData: any = null;
  originalTicketTypes: TicketType[] = [];
  originalWalkInTypes: any[] = [];
  originalEventDays: EventDayFormItem[] = [];
  originalIsMultiDay = false;
  slugManuallyEdited = false;
  slugLocked = false; // true when a shortlink already exists — slug cannot be changed
  
  // Inline editing state (Details section, published events)
  editingFields: Set<string> = new Set();
  private fieldOriginals: Map<string, any> = new Map();

  // New event section skip tracking
  skippedSections = new Set<EventFormSection>();

  private skippedStorageKey(): string | null {
    return this.eventId ? `event-setup-skipped-${this.eventId}` : null;
  }

  private persistSkipped(): void {
    const key = this.skippedStorageKey();
    if (!key) return;
    localStorage.setItem(key, JSON.stringify([...this.skippedSections]));
  }

  private restoreSkipped(): void {
    this.skippedSections = new Set();
    const key = this.skippedStorageKey();
    if (!key) return;
    try {
      const stored = localStorage.getItem(key);
      if (stored) this.skippedSections = new Set(JSON.parse(stored));
    } catch {}
  }

  private clearSkipped(): void {
    const key = this.skippedStorageKey();
    if (key) localStorage.removeItem(key);
  }

  skipSection(section: EventFormSection): void {
    this.skippedSections.add(section);
    this.persistSkipped();
    this.goToNextTab();
  }


  // Cancel event state
  canceling = false;
  cancelDialogVisible = false;
  refundableAmount = 0;
  refundableTicketCount = 0;
  cancelRefundTickets = true;
  cancelNotifyHolders = true;
  cancelCustomizeMessage = false;
  cancelCustomMessage = '';
  cancelDefaultMessage = '';

  // UI state
  isMaxTicketsUnlimited = true;
  closeAtEventStart = true;
  showExternalTicketLink = false;
  
  // Expose Math for template
  Math = Math;

  paymentConfig: { min_card: number | null; min_dob: number | null } | null = null;
  shortlinkDomain: string | null = null;
  
  // Quill editor config
  quillConfig = {
    toolbar: [
      ['bold', 'italic', 'underline', 'link']
    ]
  };

  // Character limits for rich text fields (visible characters, not HTML)
  descriptionCharLimit = 5000;
  descriptionCharCount = 0;

  private subscriptions = new Subscription();

  @HostListener('window:beforeunload', ['$event'])
  onBeforeUnload(event: BeforeUnloadEvent): void {
    if (this.isFormDirty()) {
      event.preventDefault();
    }
  }

  constructor(
    private route: ActivatedRoute,
    private router: Router,
    private authService: AuthService,
    private eventService: EventService,
    private notificationService: NotificationService,
    private confirmationService: ConfirmationService,
    private eventPublishedService: EventPublishedService
  ) {}

  ngOnInit(): void {
    // Subscribe to auth state
    this.subscriptions.add(
      this.authService.currentUser.subscribe(user => {
        this.isAdmin = user ? user.is_admin : false;
      })
    );

    // Load payment config (minimum amounts for card/DOB)
    this.subscriptions.add(
      this.eventService.getPaymentConfig().subscribe(config => {
        this.paymentConfig = config;
      })
    );

    // Load shortlink domain for URL slug preview
    this.subscriptions.add(
      this.eventService.getShortlinkDomain().subscribe(config => {
        this.shortlinkDomain = config.shortlink_domain;
      })
    );

    // Check if this is /events/new or /events/details
    const currentPath = this.router.url.split('?')[0];
    this.isNewEvent = currentPath.endsWith('/new');

    if (this.isNewEvent) {
      // New event mode
      this.initializeNewEvent();
    } else {
      this.subscriptions.add(
        this.eventService.selectedEvent$.subscribe(event => {
          if (event) {
            const isEventSwitch = event.id !== this.eventId;
            this.event = event;
            this.eventId = event.id;
            // Only reload from server when switching to a different event,
            // not when setSelectedEvent is called after a save on the same event
            if (isEventSwitch) {
              this.loadEvent();
            }
          } else {
            // Auto-select first event from shared cache if nothing is selected
            const available = this.eventService.getAvailableEvents();
            if (available.length > 0) {
              this.eventService.setSelectedEvent(available[0]);
            }
          }
        })
      );
    }

    // Check for section in query params
    this.subscriptions.add(
      this.route.queryParams.subscribe(queryParams => {
        if (queryParams['section']) {
          const requestedSection = queryParams['section'] as EventFormSection;
          // Redirect from scanner section if event is draft
          if (requestedSection === 'scanner' && this.isEventDraft()) {
            this.setActiveSection('details');
          } else {
            this.activeSection = requestedSection;
          }
        }
      })
    );
  }

  ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
  }

  private loadEvent(): void {
    if (!this.eventId) return;

    this.loading = true;
    this.subscriptions.add(
      this.eventService.getEvent(this.eventId).subscribe({
        next: (event) => {
          this.event = event;
          this.populateFormFromEvent(event);
          this.restoreSkipped();
          this.loading = false;
        },
        error: (error) => {
          console.error('Error loading event:', error);
          this.notificationService.showError('Failed to load event details');
          this.loading = false;
          this.router.navigate(['/campaigns/events']);
        }
      })
    );
  }

  private initializeNewEvent(): void {
    // Initialize with default values for new event
    this.event = null;
    this.eventData = {
      title: '',
      date_and_time: '',
      venue: '',
      description: '',
      rsvp_link: '',
      slug: '',
      poster_url: '',
      google_place_id: '',
      venue_address: '',
      venue_latitude: null,
      venue_longitude: null,
      venue_phone: '',
      venue_website: '',
      venue_maps_url: '',
      close_time: '',
      countdown_display: '1_week',
      show_tickets_remaining: true,
      supports_gcash: true,
      supports_qrph: true,
      supports_card: true,
      supports_ubp: true,
      supports_dob: true,
      supports_maya: true,
      supports_grabpay: true,
      verification_pin: '',
      ticket_naming: 'ticket',
      status: 'draft',
      // Ticketing
      ticketing_enabled: true,
      // Walk-in settings
      walk_in_enabled: false,
      walk_in_supports_cash: true,
      walk_in_supports_gcash: false,
      walk_in_supports_card: false,
      walk_in_max_count: 0
    };

    // Add default ticket type for new events
    this.ticketTypes = [createDefaultTicketType()];

    // Reset multiday state
    this.isMultiDay = false;
    this.eventDays = [];
  }

  get navTabs(): InPageNavTab[] {
    const showErrors = this.isEventDraft();
    const errorStatus = (section: EventFormSection) =>
      showErrors && !this.isSectionComplete(section) ? 'error' as const : null;

    const tabs: InPageNavTab[] = [
      { id: 'details', label: 'Details', icon: 'info', status: errorStatus('details') },
      { id: 'ticketing', label: 'Ticketing', icon: 'ticket', status: errorStatus('ticketing') },
      { id: 'walk-in', label: 'Walk-in', icon: 'walking', status: errorStatus('walk-in') },
      { id: 'listing', label: 'Listing', icon: 'globe', status: errorStatus('listing') },
    ];
    if (!this.isEventDraft()) {
      tabs.push({ id: 'scanner', label: 'Scanner', icon: 'scan' });
    }
    if (!this.isNewEvent) {
      tabs.push({ id: 'collaborators', label: 'Collaborators', icon: 'users' });
    }
    return tabs;
  }

  canPublish(): boolean {
    const required: EventFormSection[] = ['details', 'ticketing', 'walk-in', 'listing'];
    return required.every(s => this.isSectionComplete(s));
  }

  onNavTabChange(id: string): void {
    this.setActiveSection(id as EventFormSection);
  }

  setActiveSection(section: EventFormSection): void {
    this.activeSection = section;
    // Update URL without navigation
    this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { section },
      queryParamsHandling: 'merge'
    });
  }

  private focusFieldAfterSwitch(action: () => void): void {
    // Wait one tick for *ngIf to render the section before focusing
    setTimeout(action, 0);
  }

  goToNextTab(): void {
    const tabOrder: EventFormSection[] = ['details', 'ticketing', 'walk-in', 'listing', 'scanner', 'collaborators'];
    const currentIndex = tabOrder.indexOf(this.activeSection);

    if (currentIndex >= 0 && currentIndex < tabOrder.length - 1) {
      const nextTab = tabOrder[currentIndex + 1];
      // Skip scanner tab if event is draft
      if (nextTab === 'scanner' && this.isEventDraft()) {
        return;
      }
      this.setActiveSection(nextTab);
    }
  }

  onCancel(): void {
    this.router.navigate(['/campaigns/events']);
  }

  onSave(): void {
    // Auto-save any ticket type currently being edited
    if (this.ticketTypesRef && this.ticketTypesRef.editingIndex !== null) {
      this.ticketTypesRef.saveEdit(this.ticketTypesRef.editingIndex);
    }

    // Use publishing validation only when saving an already-published event
    if (!this.validateForm(this.isEventPublished())) {
      return;
    }

    this.saving = true;
    // Use current status if event is already published, otherwise use 'draft'
    const isPublished = this.isEventPublished();
    const status = isPublished ? 'published' : 'draft';
    const formData = this.prepareFormData(status);
    // Capture listing state synchronously before the async API call
    const capturedListingState = this.isNewEvent && this.listingTabRef ? {
      listed_on_ticketing: this.listingTabRef.listedOnTicketing,
      show_attendee_count: this.listingTabRef.showAttendeeCount,
      event_type: this.listingTabRef.eventType || null,
      tags: [...this.listingTabRef.selectedTagIds]
    } : null;

    if (!this.isNewEvent && !this.eventId) {
      this.saving = false;
      this.notificationService.showError('No event selected');
      return;
    }

    const saveObservable = this.isNewEvent
      ? this.eventService.createEvent(formData)
      : (this.selectedPosterFile
          ? this.eventService.updateEventWithFile(this.eventId!, this.prepareFormDataForUpdate(status))
          : this.eventService.updateEvent(this.eventId!, this.prepareEventData(status)));

    this.subscriptions.add(
      saveObservable.subscribe({
        next: (event) => {
          const message = this.isEventPublished() ? 'Event updated successfully' : 'Event saved as draft';
          this.notificationService.showSuccess(message);
          this.saving = false;
          if (this.isNewEvent) {
            // Reset dirty state so the unsaved-changes guard doesn't trigger
            this.originalEventData = JSON.parse(JSON.stringify(this.eventData));
            this.originalTicketTypes = this.snapshotTicketTypes();
            this.originalWalkInTypes = JSON.parse(JSON.stringify(this.walkInTypes));
            this.originalEventDays = JSON.parse(JSON.stringify(this.eventDays));
            this.originalIsMultiDay = this.isMultiDay;
            this.selectedPosterFile = null;
            this.listingDirty = false;
            // Save listing settings then navigate (wait so tags are in DB before loadEvent runs)
            const listingSave$: Observable<Event | null> = capturedListingState
              ? this.eventService.updateEventListing(event.id, capturedListingState)
              : of(null);
            this.subscriptions.add(listingSave$.subscribe({
              next: () => {
                this.eventService.setSelectedEvent(event);
                this.router.navigate(['/campaigns/events/details']);
              },
              error: () => {
                this.eventService.setSelectedEvent(event);
                this.router.navigate(['/campaigns/events/details']);
              }
            }));
          } else {
            // Save listing settings before updating this.event so the listing tab
            // still has its local state when populateFromEvent() is triggered by ngOnChanges
            this.listingTabRef?.save(true);
            // Update the event object and reset dirty tracking without repopulating form
            this.event = event;
            // Notify subscribers (e.g. the event dropdown) so they reflect the updated title/poster
            this.eventService.setSelectedEvent(event);
            // Update originalEventData to match current form state (what was just saved)
            this.originalEventData = JSON.parse(JSON.stringify(this.eventData));
            this.originalTicketTypes = this.snapshotTicketTypes();
            this.originalEventDays = JSON.parse(JSON.stringify(this.eventDays));
            this.originalIsMultiDay = this.isMultiDay;
            // Reload walk-in types from server to get IDs for newly created ones
            this.loadWalkInTypes();
            // Clear the selected poster file since it's now uploaded
            this.selectedPosterFile = null;
            this.listingDirty = false;
            // Clear the PIN refreshed flag
            this.pinRefreshed = false;
          }
        },
        error: (error) => {
          console.error('Error saving event:', error);
          if (error?.message === 'SLUG_IN_USE') {
            this.notificationService.showError('This URL slug is already in use. Please choose a different one.');
            this.setActiveSection('details');
            this.focusFieldAfterSwitch(() => (document.getElementById('urlSlug') as HTMLElement)?.focus());
          } else {
            this.notificationService.showError('Failed to save event');
          }
          this.saving = false;
          // Refresh event data to restore form to last saved state
          if (!this.isNewEvent && this.eventId) {
            this.loadEvent();
          }
        }
      })
    );
  }

  async onPublish(): Promise<void> {
    // Auto-save any ticket type currently being edited
    if (this.ticketTypesRef && this.ticketTypesRef.editingIndex !== null) {
      this.ticketTypesRef.saveEdit(this.ticketTypesRef.editingIndex);
    }

    if (!this.validateForm(true)) {
      return;
    }

    const confirmed = await this.confirmationService.confirm({
      title: 'Publish Event',
      message: 'Are you sure you want to publish this event?',
      warning: 'Once published, the shortlinks can no longer be changed and the event will be visible to the public.',
      confirmText: 'Publish',
      cancelText: 'Cancel',
      type: 'info'
    });

    if (!confirmed) return;

    if (!this.isNewEvent && !this.eventId) {
      this.saving = false;
      this.notificationService.showError('No event selected');
      return;
    }

    this.saving = true;
    const formData = this.prepareFormData('published');
    // Capture listing state synchronously before the async API call
    const capturedListingStatePublish = this.isNewEvent && this.listingTabRef ? {
      listed_on_ticketing: this.listingTabRef.listedOnTicketing,
      show_attendee_count: this.listingTabRef.showAttendeeCount,
      event_type: this.listingTabRef.eventType || null,
      tags: [...this.listingTabRef.selectedTagIds]
    } : null;

    const saveObservable = this.isNewEvent
      ? this.eventService.createEvent(formData)
      : (this.selectedPosterFile
          ? this.eventService.updateEventWithFile(this.eventId!, this.prepareFormDataForUpdate('published'))
          : this.eventService.updateEvent(this.eventId!, this.prepareEventData('published')));

    this.subscriptions.add(
      saveObservable.subscribe({
        next: (event) => {
          this.saving = false;
          this.event = event;
          this.eventId = event.id;
          this.eventService.setSelectedEvent(event);
          this.clearSkipped();
          
          // Show the event published modal
          if (event.buy_shortlink || !event.ticketing_enabled) {
            const listingEnabled = this.isNewEvent
              ? (capturedListingStatePublish?.listed_on_ticketing ?? true)
              : (this.listingTabRef ? this.listingTabRef.listedOnTicketing : event.listed_on_ticketing !== false);
            this.eventPublishedService.show({
              eventTitle: event.title,
              buyLink: event.buy_shortlink || '',
              listingUrl: `${environment.ticketingAppUrl}/events/${event.id}`,
              ticketingEnabled: !!event.ticketing_enabled,
              listingEnabled: !!listingEnabled
            });
          }
          
          if (this.isNewEvent) {
            // Reset dirty state so the unsaved-changes guard doesn't trigger
            this.originalEventData = JSON.parse(JSON.stringify(this.eventData));
            this.originalTicketTypes = this.snapshotTicketTypes();
            this.originalWalkInTypes = JSON.parse(JSON.stringify(this.walkInTypes));
            this.originalEventDays = JSON.parse(JSON.stringify(this.eventDays));
            this.originalIsMultiDay = this.isMultiDay;
            this.selectedPosterFile = null;
            this.listingDirty = false;
            // Save listing settings then navigate (wait so tags are in DB before loadEvent runs)
            const listingSavePublish$: Observable<Event | null> = capturedListingStatePublish
              ? this.eventService.updateEventListing(event.id, capturedListingStatePublish)
              : of(null);
            this.subscriptions.add(listingSavePublish$.subscribe({
              next: () => { this.router.navigate(['/campaigns/events/details']); },
              error: () => { this.router.navigate(['/campaigns/events/details']); }
            }));
          } else {
            this.listingTabRef?.save(true);
            this.populateFormFromEvent(event);
          }
        },
        error: (error) => {
          console.error('Error publishing event:', error);
          if (error?.message === 'SLUG_IN_USE') {
            this.notificationService.showError('This URL slug is already in use. Please choose a different one.');
            this.setActiveSection('details');
            this.focusFieldAfterSwitch(() => (document.getElementById('urlSlug') as HTMLElement)?.focus());
          } else {
            this.notificationService.showError('Failed to publish event');
          }
          this.saving = false;
        }
      })
    );
  }

  onVenueSelected(venueSelection: VenueSelection | null): void {
    this.currentVenueSelection = venueSelection;
    if (venueSelection) {
      this.eventData.venue = venueSelection.venue;
      this.eventData.google_place_id = venueSelection.google_place_id;
      this.eventData.venue_address = venueSelection.venue_address;
      this.eventData.venue_latitude = venueSelection.venue_latitude;
      this.eventData.venue_longitude = venueSelection.venue_longitude;
      this.eventData.venue_phone = venueSelection.venue_phone;
      this.eventData.venue_website = venueSelection.venue_website;
      this.eventData.venue_maps_url = venueSelection.venue_maps_url;
    } else {
      this.eventData.venue = '';
      this.eventData.google_place_id = '';
      this.eventData.venue_address = '';
      this.eventData.venue_latitude = null;
      this.eventData.venue_longitude = null;
      this.eventData.venue_phone = '';
      this.eventData.venue_website = '';
      this.eventData.venue_maps_url = '';
    }
  }

  onPosterSelected(event: any): void {
    const file = event.target.files[0];
    if (file) {
      // Validate file type
      const allowedTypes = ['image/jpeg', 'image/jpg', 'image/png'];
      if (!allowedTypes.includes(file.type)) {
        this.notificationService.showError('Please select a valid image file (JPG or PNG).');
        return;
      }

      // Validate file size (max 5MB)
      if (file.size > 5 * 1024 * 1024) {
        this.notificationService.showError('File is too large. Please select an image smaller than 5MB.');
        return;
      }

      this.selectedPosterFile = file;

      // Create preview
      const reader = new FileReader();
      reader.onload = (e: any) => {
        this.posterPreview = e.target.result;
      };
      reader.readAsDataURL(file);
    }
  }

  onPosterUploadKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      // Find the poster input element and trigger click
      const posterInput = document.querySelector('input[type="file"][accept="image/*"]') as HTMLInputElement;
      if (posterInput) {
        posterInput.click();
      }
    }
  }

  removePoster(): void {
    this.selectedPosterFile = null;
    this.posterPreview = null;
    this.eventData.poster_url = '';
  }

  generateSlug(): void {
    if (this.eventData.title) {
      // Convert to PascalCase: split by spaces/special chars, capitalize each word, then join
      const pascalCase = this.eventData.title
        .split(/[\s\W]+/) // Split by spaces and non-word characters
        .filter((word: string) => word.length > 0) // Remove empty strings
        .map((word: string) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()) // Capitalize first letter, lowercase rest
        .join(''); // Join without spaces
      
      this.eventData.slug = pascalCase.slice(0, 30);
      this.slugManuallyEdited = false; // Reset flag when auto-generating
    }
  }

  onSlugChange(): void {
    if (this.slugLocked) return;
    // Strip non-alphanumeric characters and enforce limit
    this.eventData.slug = (this.eventData.slug || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 30);
    // If user cleared the field, revert to auto-generation from title
    if (!this.eventData.slug) {
      this.slugManuallyEdited = false;
      this.generateSlug();
    } else {
      this.slugManuallyEdited = true;
    }
  }

  onTitleChange(): void {
    // Auto-generate slug for draft events unless manually edited
    if (this.isEventDraft() && !this.slugManuallyEdited) {
      this.generateSlug();
    }
  }

  setSuggestedCloseTime(interval: string): void {
    if (!this.eventData.date_and_time) {
      this.notificationService.showError('Please set the event date and time first');
      return;
    }

    const eventDate = new Date(this.eventData.date_and_time);
    let closeDate: Date;

    switch (interval) {
      case '1h':
        closeDate = new Date(eventDate.getTime() - 60 * 60 * 1000);
        break;
      case '3h':
        closeDate = new Date(eventDate.getTime() - 3 * 60 * 60 * 1000);
        break;
      case '1d':
        closeDate = new Date(eventDate.getTime() - 24 * 60 * 60 * 1000);
        break;
      case '3d':
        closeDate = new Date(eventDate.getTime() - 3 * 24 * 60 * 60 * 1000);
        break;
      default:
        return;
    }

    // Format to datetime-local input format
    const year = closeDate.getFullYear();
    const month = String(closeDate.getMonth() + 1).padStart(2, '0');
    const day = String(closeDate.getDate()).padStart(2, '0');
    const hours = String(closeDate.getHours()).padStart(2, '0');
    const minutes = String(closeDate.getMinutes()).padStart(2, '0');
    
    this.eventData.close_time = `${year}-${month}-${day}T${hours}:${minutes}`;
    this.closeAtEventStart = false; // Turn off the switch when setting a specific time
  }

  onCloseAtEventStartChange(enabled: boolean): void {
    if (enabled) {
      // Clear the close time when enabling "End during show start"
      this.eventData.close_time = '';
    }
  }

  onShowExternalTicketLinkChange(enabled: boolean): void {
    if (!enabled) {
      this.eventData.external_ticket_link = null;
    }
  }

  // ── Multiday event day management ────────────────────────────────────────

  switchToMultiDay(): void {
    if (!this.eventData.date_and_time) {
      this.notificationService.showError('Set the event date first before adding another day.');
      return;
    }
    // Preserve the existing EventDay id (if any) so the backend updates rather
    // than deletes+recreates it — deletion would be blocked if scan logs exist.
    const existingFirst = this.eventDays.length > 0 ? this.eventDays[0] : null;
    // For new events (no DB id), assign _tempId so the ticket-type day picker can reference them
    const firstTempId = existingFirst?.id ? undefined : this.nextTempId++;
    const secondTempId = this.nextTempId++;
    this.eventDays = [
      { ...(existingFirst?.id ? { id: existingFirst.id } : { _tempId: firstTempId }), date_and_time: this.eventData.date_and_time, label: existingFirst?.label || '' },
      { _tempId: secondTempId, date_and_time: '', label: '' }
    ];
    this.isMultiDay = true;
  }

  addEventDay(): void {
    this.eventDays.push({ _tempId: this.nextTempId++, date_and_time: '', label: '' });
  }

  removeEventDay(i: number): void {
    if (this.eventDays.length <= 2) return;
    this.eventDays.splice(i, 1);
    // Keep eventData.date_and_time in sync with first day
    if (i === 0 && this.eventDays.length > 0) {
      this.eventData.date_and_time = this.eventDays[0].date_and_time;
    }
  }

  onEventDayDateChange(i: number): void {
    if (i === 0) {
      this.eventData.date_and_time = this.eventDays[0].date_and_time;
    }
  }

  addTicketType(): void {
    this.ticketTypes.push(createDefaultTicketType());
  }

  removeTicketType(index: number): void {
    if (this.ticketTypes.length > 1) {
      this.ticketTypes.splice(index, 1);
    }
  }

  onTicketTypesChanged(): void {
    // Mark form as dirty when ticket types change
    // (ticketTypes is already updated via two-way binding)
    this.originalEventData = this.originalEventData || JSON.parse(JSON.stringify(this.eventData));
    // No need to reload event from backend here; just update dirty state
  }

  copyToClipboard(text: string): void {
    navigator.clipboard.writeText(text).then(() => {
      this.notificationService.showSuccess('Copied to clipboard!');
    }).catch(() => {
      this.notificationService.showError('Failed to copy to clipboard');
    });
  }

  downloadLinkQR(url: string, label: string): void {
    const slug = label.replace(/[^a-z0-9]/gi, '-');
    downloadQRCode(url, slug).catch(() => {
      this.notificationService.showError('Failed to generate QR code');
    });
  }

  generateVerificationPIN(): void {
    this.eventData.verification_pin = Math.floor(100000 + Math.random() * 900000).toString();
    this.pinRefreshed = true;
  }

  private generateQRModal(content: string, caption: string): void {
    const canvas = document.createElement('canvas');
    QRCode.toCanvas(canvas, content, { errorCorrectionLevel: 'M', margin: 4, width: 300 })
      .then(() => {
        this.scannerQRDataUrl = canvas.toDataURL('image/png');
        this.scannerQRCaption = caption;
        this.showScannerQRModal = true;
      })
      .catch(() => this.notificationService.showError('Failed to generate QR code'));
  }

  showScannerQR(): void {
    if (!this.eventData.verification_pin) return;
    this.generateQRModal(this.eventData.verification_pin, 'Scan to get the PIN code.');
  }

  showScannerLinkQR(url: string): void {
    if (!url) return;
    this.generateQRModal(url, 'Scan to open the ticket scanner for this event.');
  }

  closeScannerQRModal(): void {
    this.showScannerQRModal = false;
    this.scannerQRDataUrl = null;
  }

  downloadScannerQR(): void {
    if (!this.eventId) return;
    const url = `${window.location.origin}/public/tickets/verify/${this.eventId}`;
    downloadQRCode(url, 'Scanner-' + (this.eventData.title || 'Event')).catch(() => {
      this.notificationService.showError('Failed to download QR code');
    });
  }

  copyVerificationPIN(): void {
    if (this.eventData.verification_pin) {
      navigator.clipboard.writeText(this.eventData.verification_pin).then(() => {
        this.notificationService.showSuccess('PIN copied to clipboard');
      }).catch(() => {
        this.notificationService.showError('Failed to copy PIN');
      });
    }
  }

  onDescriptionContentChanged(event: any): void {
    // event.text contains the plain text without HTML tags
    // Quill adds a trailing newline, so we trim it
    const text = event.text ? event.text.replace(/\n$/, '') : '';
    this.descriptionCharCount = text.length;
  }

  private getPlainTextLength(html: string): number {
    if (!html) return 0;
    // Create a temporary element to extract plain text from HTML
    const temp = document.createElement('div');
    temp.innerHTML = html;
    const text = temp.textContent || temp.innerText || '';
    return text.replace(/\n$/, '').length;
  }

  isEventDraft(): boolean {
    if (this.isNewEvent) return true;
    const status = (this.event as any)?.status || this.eventData?.status;
    return status === 'draft' || !status;
  }

  isEventPublished(): boolean {
    if (this.isNewEvent) return false;
    const status = (this.event as any)?.status || this.eventData?.status;
    return status === 'published';
  }

  isEventCanceled(): boolean {
    if (this.isNewEvent) return false;
    const status = (this.event as any)?.status || this.eventData?.status;
    return status === 'canceled';
  }

  hasClaimedTickets(): boolean {
    return (this.event?.tickets || []).some((t: any) => t.number_of_claimed_entries > 0);
  }

  onCancelEvent(): void {
    if (!this.eventId) return;
    this.cancelRefundTickets = true;
    this.cancelNotifyHolders = true;
    this.cancelCustomizeMessage = false;
    this.refundableTicketCount = 0;
    this.refundableAmount = 0;
    const eventDate = this.event ? new Date((this.event as any).date_and_time).toLocaleDateString('en-PH', {
      weekday: 'long', year: 'numeric', month: 'long', day: 'numeric'
    }) : '';
    const venue = (this.event as any)?.venue ? ` at <strong>${(this.event as any).venue}</strong>` : '';
    this.cancelDefaultMessage = `<p>Dear Ticket Holder,</p><p>We're sorry to inform you that <strong>${(this.event as any)?.title || 'this event'}</strong> scheduled on <strong>${eventDate}</strong>${venue} has been <strong>canceled</strong>.</p><p>We apologize for any inconvenience this may have caused.</p>`;
    this.cancelCustomMessage = this.cancelDefaultMessage;
    this.cancelDialogVisible = true;
    this.eventService.getRefundableTicketInfo(this.eventId).subscribe({
      next: (info) => {
        this.refundableTicketCount = info.count;
        this.refundableAmount = info.amount;
      },
      error: () => {} // non-critical, dialog already open with count=0
    });
  }

  onCancelConfirmed(options: { refundTickets: boolean; notifyTicketHolders: boolean }): void {
    if (!this.eventId) return;
    this.canceling = true;
    this.cancelDialogVisible = false;

    this.subscriptions.add(
      this.eventService.cancelEvent(this.eventId, {
        refund_tickets: options.refundTickets,
        notify_ticket_holders: options.notifyTicketHolders,
        custom_message: (options.notifyTicketHolders && this.cancelCustomizeMessage) ? this.cancelCustomMessage : undefined
      }).subscribe({
        next: (result: CancelEventResult) => {
          this.canceling = false;
          if (this.event) {
            (this.event as any).status = 'canceled';
          }
          const listed = this.eventService.getAvailableEvents().find(e => e.id === this.eventId);
          if (listed) {
            (listed as any).status = 'canceled';
            this.eventService.setAvailableEvents(this.eventService.getAvailableEvents());
          }
          if (result.failed_count > 0) {
            this.notificationService.showWarning(
              `Event canceled. ${result.refunded_count} refunded, ${result.failed_count} failed.`
            );
            this.downloadFailedRefundsCsv(result.failed_tickets);
          } else {
            const parts: string[] = ['Event canceled.'];
            if (result.refunded_count > 0) parts.push(`${result.refunded_count} ticket(s) refunded.`);
            if (result.manual_count > 0) parts.push(`${result.manual_count} manually-paid ticket(s) were not refunded — handle these manually.`);
            this.notificationService.showSuccess(parts.join(' '));
          }
        },
        error: (err: any) => {
          this.canceling = false;
          const msg = err?.error?.error || 'Failed to cancel event';
          this.notificationService.showError(msg);
        }
      })
    );
  }

  downloadFailedRefundsCsv(failedTickets: FailedRefundTicket[]): void {
    const rows = [
      ['Ticket Code', 'Buyer Name', 'Email', 'Amount (PHP)', 'Entries', 'Error'],
      ...failedTickets.map(t => [t.ticket_code, t.buyer_name, t.email, t.amount, t.entries, t.error])
    ];
    const csv = rows.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'failed-refunds.csv';
    a.click();
    URL.revokeObjectURL(url);
  }

  isEventPast(): boolean {
    const now = new Date();
    // For multi-day events, past only when the last day has passed
    if (this.isMultiDay && this.eventDays.length > 0) {
      const sorted = [...this.eventDays].sort((a, b) => new Date(a.date_and_time).getTime() - new Date(b.date_and_time).getTime());
      const lastDay = sorted[sorted.length - 1];
      return !!lastDay.date_and_time && new Date(lastDay.date_and_time) < now;
    }
    // Always reflect the current form value (even if unsaved)
    const dateAndTime = this.eventData?.date_and_time || this.event?.date_and_time;
    if (!dateAndTime) return false;
    return new Date(dateAndTime) < now;
  }


  hasConfirmedTickets(): boolean {
    return (this.event?.tickets?.filter((ticket: any) => 
      ticket.status === 'Payment Confirmed' || ticket.status === 'Ticket sent.'
    ).length || 0) > 0;
  }

  // ── New event progress tracking ───────────────────────────────────────────

  isSectionComplete(section: EventFormSection): boolean {
    switch (section) {
      case 'details':
        return !!(this.eventData.title?.trim() && this.eventData.date_and_time && this.eventData.venue?.trim());
      case 'ticketing':
        return !this.eventData.ticketing_enabled ||
          (this.ticketTypes.length > 0 && this.ticketTypes.some(t => t.name && t.price !== null && t.price !== undefined && !isNaN(t.price)));
      case 'walk-in':
        return !this.isEventDraft() || !!this.eventData.walk_in_enabled || this.skippedSections.has('walk-in');
      case 'collaborators':
      case 'listing':
      default:
        return true;
    }
  }

  completedSections(): number {
    const sections: EventFormSection[] = ['details', 'ticketing', 'walk-in', 'listing'];
    return sections.filter(s => this.isSectionComplete(s)).length;
  }

  progressPercent(): number {
    return Math.round((this.completedSections() / 4) * 100);
  }

  isNewEventValid(): boolean {
    const baseValid = !!(
      this.eventData.title?.trim() &&
      this.eventData.date_and_time &&
      this.eventData.venue?.trim()
    );
    if (!this.eventData.ticketing_enabled) return baseValid;
    return baseValid && (
      this.ticketTypes.length > 0 &&
      this.ticketTypes.every(t => t.name?.trim() && t.price !== null && t.price !== undefined && !isNaN(t.price) && t.price >= 0)
    );
  }

  get isDetailsViewMode(): boolean {
    return this.isEventPublished() || this.isEventCanceled();
  }

  startEditingField(field: string): void {
    if (field === 'venue') {
      this.fieldOriginals.set('venue', {
        venue: this.eventData.venue,
        google_place_id: this.eventData.google_place_id,
        venue_address: this.eventData.venue_address,
        venue_latitude: this.eventData.venue_latitude,
        venue_longitude: this.eventData.venue_longitude,
        venue_phone: this.eventData.venue_phone,
        venue_website: this.eventData.venue_website,
        venue_maps_url: this.eventData.venue_maps_url,
      });
    } else if (field === 'date_and_time') {
      this.fieldOriginals.set('date_and_time', this.eventData.date_and_time);
      this.fieldOriginals.set('_isMultiDay', this.isMultiDay);
      this.fieldOriginals.set('_eventDays', JSON.parse(JSON.stringify(this.eventDays)));
    } else {
      this.fieldOriginals.set(field, this.eventData[field]);
    }
    this.editingFields.add(field);
  }

  stopEditingField(field: string): void {
    this.fieldOriginals.delete(field);
    this.editingFields.delete(field);
  }

  cancelEditingField(field: string): void {
    if (this.fieldOriginals.has(field)) {
      if (field === 'venue') {
        const orig = this.fieldOriginals.get('venue');
        Object.assign(this.eventData, orig);
        this.currentVenueSelection = orig.venue ? {
          venue: orig.venue,
          google_place_id: orig.google_place_id || null,
          venue_address: orig.venue_address || null,
          venue_latitude: orig.venue_latitude || null,
          venue_longitude: orig.venue_longitude || null,
          venue_phone: orig.venue_phone || null,
          venue_website: orig.venue_website || null,
          venue_maps_url: orig.venue_maps_url || null,
        } : null;
      } else if (field === 'date_and_time') {
        this.eventData.date_and_time = this.fieldOriginals.get('date_and_time');
        this.isMultiDay = this.fieldOriginals.get('_isMultiDay');
        this.eventDays = this.fieldOriginals.get('_eventDays');
        this.fieldOriginals.delete('_isMultiDay');
        this.fieldOriginals.delete('_eventDays');
      } else if (field === 'description') {
        this.eventData.description = this.fieldOriginals.get(field);
        this.descriptionCharCount = this.getPlainTextLength(this.eventData.description || '');
      } else {
        this.eventData[field] = this.fieldOriginals.get(field);
      }
      this.fieldOriginals.delete(field);
    }
    this.editingFields.delete(field);
  }

  isEditingField(field: string): boolean {
    return this.editingFields.has(field);
  }

  formatEventDate(dateStr: string): string {
    if (!dateStr) return '—';
    const d = new Date(dateStr);
    return d.toLocaleString('en-US', {
      year: 'numeric', month: 'long', day: 'numeric',
      hour: 'numeric', minute: '2-digit', hour12: true
    });
  }

  formatEventDayDate(dateStr: string): string {
    if (!dateStr) return '—';
    const d = new Date(dateStr);
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', weekday: 'short' });
  }

  formatEventDayTime(dateStr: string): string {
    if (!dateStr) return '';
    const d = new Date(dateStr);
    return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
  }

  private normalizeTicketTypesForComparison(arr: TicketType[]): TicketType[] {
    return arr.map(tt => ({
      ...tt,
      day_ids: tt.day_ids ?? (tt.days ? tt.days.map(d => d.id) : []),
      showDateRange: undefined,
      isFree: undefined,
      isUnlimited: undefined,
      days: undefined
    }));
  }

  private snapshotTicketTypes(): TicketType[] {
    return JSON.parse(JSON.stringify(this.normalizeTicketTypesForComparison(this.ticketTypes)));
  }

  isFormDirty(): boolean {
    if (!this.originalEventData) return false;
    // Compare eventData
    const eventDataChanged = JSON.stringify(this.eventData) !== JSON.stringify(this.originalEventData);
    // Compare ticketTypes (deep compare, ignoring UI-only fields)
    const stripUiFields = (arr: TicketType[]) => this.normalizeTicketTypesForComparison(arr);
    const ticketTypesChanged = JSON.stringify(stripUiFields(this.ticketTypes)) !== JSON.stringify(stripUiFields(this.originalTicketTypes));
    const walkInTypesChanged = JSON.stringify(this.walkInTypes) !== JSON.stringify(this.originalWalkInTypes);
    const eventDaysChanged = this.isMultiDay !== this.originalIsMultiDay ||
      JSON.stringify(this.eventDays) !== JSON.stringify(this.originalEventDays);
    return eventDataChanged || ticketTypesChanged || walkInTypesChanged || eventDaysChanged || this.selectedPosterFile !== null || this.listingDirty;
  }

  async onUnpublish(): Promise<void> {
    if (!this.eventId) return;

    const confirmed = await this.confirmationService.confirm({
      title: 'Unpublish Event',
      message: 'Are you sure you want to unpublish this event? It will no longer be visible to the public and ticket sales will stop.',
      confirmText: 'Unpublish',
      cancelText: 'Cancel',
      type: 'warning'
    });

    if (!confirmed) return;

    this.saving = true;

    this.subscriptions.add(
      this.eventService.unpublishEvent(this.eventId).subscribe({
        next: (event) => {
          this.saving = false;
          this.event = event;
          this.eventService.setSelectedEvent(event);
          this.populateFormFromEvent(event);
          this.notificationService.showSuccess('Event unpublished successfully');
        },
        error: (error) => {
          console.error('Error unpublishing event:', error);
          this.notificationService.showError('Failed to unpublish event');
          this.saving = false;
        }
      })
    );
  }

  private validateForm(isPublishing: boolean = false): boolean {
    if (!this.eventData.title || !this.eventData.title.trim()) {
      this.notificationService.showError('Event title is required — check the Details tab');
      this.setActiveSection('details');
      this.focusFieldAfterSwitch(() => (document.getElementById('eventTitle') as HTMLElement)?.focus());
      return false;
    }

    if (!this.eventData.date_and_time) {
      this.notificationService.showError('Event date and time is required — check the Details tab');
      this.setActiveSection('details');
      this.focusFieldAfterSwitch(() => (document.getElementById('eventDateTime') as HTMLElement)?.focus());
      return false;
    }

    if (this.isMultiDay) {
      for (let i = 1; i < this.eventDays.length; i++) {
        if (!this.eventDays[i].date_and_time) {
          this.notificationService.showError(`Day ${i + 1} is missing a date — check the Details tab`);
          this.setActiveSection('details');
          return false;
        }
      }
    }

    if (!this.eventData.venue || !this.eventData.venue.trim()) {
      this.notificationService.showError('Venue is required — check the Details tab');
      this.setActiveSection('details');
      this.focusFieldAfterSwitch(() => this.venueAutocompleteRef?.focus());
      return false;
    }

    if (this.descriptionCharCount > this.descriptionCharLimit) {
      this.notificationService.showError(`Description exceeds the ${this.descriptionCharLimit.toLocaleString()} character limit — check the Details tab`);
      this.setActiveSection('details');
      this.focusFieldAfterSwitch(() => (document.getElementById('eventDescription') as HTMLElement)?.focus());
      return false;
    }

    // Slug is only required for draft/new events, not for published events being updated
    if (this.isEventDraft() && (!this.eventData.slug || !this.eventData.slug.trim())) {
      this.notificationService.showError('URL slug is required — check the Details tab');
      this.setActiveSection('details');
      this.focusFieldAfterSwitch(() => (document.getElementById('urlSlug') as HTMLElement)?.focus());
      return false;
    }

    // Skip ticket type and payment validation if ticketing is disabled
    if (!this.eventData.ticketing_enabled) {
      return true;
    }

    // Validate any ticket types that exist, regardless of draft/publish state
    for (let i = 0; i < this.ticketTypes.length; i++) {
      const ticketType = this.ticketTypes[i];
      const idx = i;
      if (!ticketType.name || !ticketType.name.trim()) {
        this.notificationService.showError('Every ticket type needs a name — check the Ticketing tab');
        this.setActiveSection('ticketing');
        this.focusFieldAfterSwitch(() => this.ticketTypesRef?.focusTicketField(idx, 'name'));
        return false;
      }
      if (typeof ticketType.price !== 'number' || !isFinite(ticketType.price)) {
        this.notificationService.showError(`"${ticketType.name || 'Unnamed ticket'}" is missing a price — check the Ticketing tab`);
        this.setActiveSection('ticketing');
        this.focusFieldAfterSwitch(() => this.ticketTypesRef?.focusTicketField(idx, 'price'));
        return false;
      }
      if (ticketType.price < 0) {
        this.notificationService.showError(`"${ticketType.name}" has a negative price — check the Ticketing tab`);
        this.setActiveSection('ticketing');
        this.focusFieldAfterSwitch(() => this.ticketTypesRef?.focusTicketField(idx, 'price'));
        return false;
      }
      if (ticketType.max_tickets < 0) {
        this.notificationService.showError(`"${ticketType.name}" has an invalid ticket limit — check the Ticketing tab`);
        this.setActiveSection('ticketing');
        this.focusFieldAfterSwitch(() => this.ticketTypesRef?.focusTicketField(idx, 'name'));
        return false;
      }
    }

    if (isPublishing) {
      if (this.ticketTypes.length === 0) {
        this.notificationService.showError('Add at least one ticket type in the Ticketing tab before publishing');
        this.setActiveSection('ticketing');
        this.focusFieldAfterSwitch(() => this.ticketTypesRef?.focusAddButton());
        return false;
      }

      // Check if at least one payment method is enabled (accept any truthy value)
      const hasPaymentMethod = !!this.eventData.supports_gcash ||
                               !!this.eventData.supports_qrph ||
                               !!this.eventData.supports_card ||
                               !!this.eventData.supports_ubp ||
                               !!this.eventData.supports_dob ||
                               !!this.eventData.supports_maya ||
                               !!this.eventData.supports_grabpay;

      if (!hasPaymentMethod) {
        this.notificationService.showError('Enable at least one payment method in the Ticketing tab before publishing');
        this.setActiveSection('ticketing');
        this.focusFieldAfterSwitch(() => (document.getElementById('gcash') as HTMLElement)?.focus());
        return false;
      }
    }

    return true;
  }

  private prepareFormData(status: 'draft' | 'published'): any {
    // Convert ticketTypes date fields to ISO string for API
    const ticketTypesForApi = this.ticketTypes.map(tt => ({
      ...tt,
      start_date: tt.start_date ? new Date(tt.start_date).toISOString() : null,
      end_date: tt.end_date ? new Date(tt.end_date).toISOString() : null,
      special_instructions: tt.special_instructions ?? null
    }));

    const formData: any = {
      title: this.eventData.title,
      date_and_time: this.formatDateForAPI(this.eventData.date_and_time),
      venue: this.currentVenueSelection?.venue || this.eventData.venue,
      description: this.eventData.description || '',
      ticket_price: this.ticketTypes.length > 0 ? this.ticketTypes[0].price : 0,
      max_tickets: this.isMaxTicketsUnlimited ? 0 : Number(this.eventData.max_tickets),
      close_time: this.closeAtEventStart ? '' : (this.eventData.close_time ? this.formatDateForAPI(this.eventData.close_time) : ''),
      rsvp_link: this.eventData.rsvp_link || '',
      slug: this.eventData.slug,
      status: status,
      countdown_display: this.eventData.countdown_display,
      show_tickets_remaining: this.eventData.show_tickets_remaining,
      supports_gcash: this.eventData.supports_gcash,
      supports_qrph: this.eventData.supports_qrph,
      supports_card: this.eventData.supports_card,
      supports_ubp: this.eventData.supports_ubp,
      supports_dob: this.eventData.supports_dob,
      supports_maya: this.eventData.supports_maya,
      supports_grabpay: this.eventData.supports_grabpay,
      verification_pin: this.eventData.verification_pin || '',
      ticket_naming: this.eventData.ticket_naming || 'ticket',
      ticketTypes: ticketTypesForApi,
      ticketing_enabled: this.eventData.ticketing_enabled !== undefined ? this.eventData.ticketing_enabled : true,
      external_ticket_link: this.eventData.external_ticket_link || null,
      // Walk-in settings
      walk_in_enabled: this.eventData.walk_in_enabled,
      walk_in_supports_cash: this.eventData.walk_in_supports_cash,
      walk_in_supports_gcash: this.eventData.walk_in_supports_gcash,
      walk_in_supports_card: this.eventData.walk_in_supports_card,
      walk_in_max_count: this.eventData.walk_in_max_count || 0,
      walkInTypes: this.walkInTypes,
      // Listing settings (read from listing tab if available)
      event_type: this.listingTabRef ? (this.listingTabRef.eventType || null) : null,
      listed_on_ticketing: this.listingTabRef ? this.listingTabRef.listedOnTicketing : true,
      tags: this.listingTabRef ? this.listingTabRef.selectedTagIds : []
    };

    if (this.currentVenueSelection) {
      formData.google_place_id = this.currentVenueSelection.google_place_id;
      formData.venue_address = this.currentVenueSelection.venue_address;
      formData.venue_latitude = this.currentVenueSelection.venue_latitude;
      formData.venue_longitude = this.currentVenueSelection.venue_longitude;
      formData.venue_phone = this.currentVenueSelection.venue_phone;
      formData.venue_website = this.currentVenueSelection.venue_website;
      formData.venue_maps_url = this.currentVenueSelection.venue_maps_url;
    }

    if (this.isMultiDay && this.eventDays.length > 0) {
      formData.days = this.eventDays
        .filter(d => d.date_and_time)
        .map(d => ({
          ...(d.id ? { id: d.id } : {}),
          ...(!d.id && d._tempId ? { _temp_id: d._tempId } : {}),
          date_and_time: this.formatDateForAPI(d.date_and_time),
          label: d.label || null
        }));
    }

    if (this.selectedPosterFile) {
      formData.poster_file = this.selectedPosterFile;
    }

    return formData;
  }

  private prepareFormDataForUpdate(status: 'draft' | 'published'): FormData {
    const formData = new FormData();
    const eventData = this.prepareEventData(status);

    Object.keys(eventData).forEach(key => {
      if (key === 'ticketTypes' || key === 'walkInTypes' || key === 'days') {
        formData.append(key, JSON.stringify(eventData[key]));
      } else if (eventData[key] !== null && eventData[key] !== undefined) {
        const val = eventData[key];
        formData.append(key, typeof val === 'boolean' ? (val ? '1' : '0') : val.toString());
      }
    });

    if (this.selectedPosterFile) {
      formData.append('poster', this.selectedPosterFile);
    }

    return formData;
  }

  private prepareEventData(status: 'draft' | 'published'): any {
    // Convert ticketTypes date fields to ISO string for API
    const ticketTypesForApi = this.ticketTypes.map(tt => ({
      ...tt,
      start_date: tt.start_date ? new Date(tt.start_date).toISOString() : null,
      end_date: tt.end_date ? new Date(tt.end_date).toISOString() : null,
      special_instructions: tt.special_instructions ?? null
    }));

    const eventData: any = {
      title: this.eventData.title,
      date_and_time: this.formatDateForAPI(this.eventData.date_and_time),
      venue: this.eventData.venue,
      description: this.eventData.description || '',
      ticket_price: this.ticketTypes.length > 0 ? this.ticketTypes[0].price : 0,
      max_tickets: this.isMaxTicketsUnlimited ? 0 : Number(this.eventData.max_tickets),
      close_time: this.closeAtEventStart ? '' : (this.eventData.close_time ? this.formatDateForAPI(this.eventData.close_time) : ''),
      rsvp_link: this.eventData.rsvp_link || '',
      slug: this.eventData.slug,
      status: status,
      countdown_display: this.eventData.countdown_display,
      show_tickets_remaining: this.eventData.show_tickets_remaining,
      supports_gcash: this.eventData.supports_gcash,
      supports_qrph: this.eventData.supports_qrph,
      supports_card: this.eventData.supports_card,
      supports_ubp: this.eventData.supports_ubp,
      supports_dob: this.eventData.supports_dob,
      supports_maya: this.eventData.supports_maya,
      supports_grabpay: this.eventData.supports_grabpay,
      verification_pin: this.eventData.verification_pin || '',
      ticket_naming: this.eventData.ticket_naming || 'ticket',
      ticketTypes: ticketTypesForApi,
      ticketing_enabled: this.eventData.ticketing_enabled !== undefined ? this.eventData.ticketing_enabled : true,
      external_ticket_link: this.eventData.external_ticket_link || null,
      // Walk-in settings
      walk_in_enabled: this.eventData.walk_in_enabled,
      walk_in_supports_cash: this.eventData.walk_in_supports_cash,
      walk_in_supports_gcash: this.eventData.walk_in_supports_gcash,
      walk_in_supports_card: this.eventData.walk_in_supports_card,
      walk_in_max_count: this.eventData.walk_in_max_count || 0,
      walkInTypes: this.walkInTypes
    };

    if (this.currentVenueSelection) {
      eventData.google_place_id = this.currentVenueSelection.google_place_id;
      eventData.venue_address = this.currentVenueSelection.venue_address;
      eventData.venue_latitude = this.currentVenueSelection.venue_latitude;
      eventData.venue_longitude = this.currentVenueSelection.venue_longitude;
      eventData.venue_phone = this.currentVenueSelection.venue_phone;
      eventData.venue_website = this.currentVenueSelection.venue_website;
      eventData.venue_maps_url = this.currentVenueSelection.venue_maps_url;
    }

    if (this.isMultiDay && this.eventDays.length > 0) {
      eventData.days = this.eventDays
        .filter(d => d.date_and_time)
        .map(d => ({
          ...(d.id ? { id: d.id } : {}),
          ...(!d.id && d._tempId ? { _temp_id: d._tempId } : {}),
          date_and_time: this.formatDateForAPI(d.date_and_time),
          label: d.label || null
        }));
    }

    return eventData;
  }

  private populateFormFromEvent(event: any): void {
    // Clear poster preview when loading a new event
    this.posterPreview = null;
    this.selectedPosterFile = null;

    this.eventData = {
      title: event.title || '',
      date_and_time: this.formatDateForInput(event.date_and_time),
      venue: event.venue || '',
      description: event.description || '',
      rsvp_link: event.rsvp_link || '',
      slug: event.url_slug || '',
      poster_url: event.poster_url || '',
      google_place_id: event.google_place_id || '',
      venue_address: event.venue_address || '',
      venue_latitude: event.venue_latitude || null,
      venue_longitude: event.venue_longitude || null,
      venue_phone: event.venue_phone || '',
      venue_website: event.venue_website || '',
      venue_maps_url: event.venue_maps_url || '',
      max_tickets: event.max_tickets || 0,
      close_time: event.close_time ? this.formatDateForInput(event.close_time) : '',
      countdown_display: event.countdown_display || '1_week',
      show_tickets_remaining: event.show_tickets_remaining,
      supports_gcash: event.supports_gcash,
      supports_qrph: event.supports_qrph,
      supports_card: event.supports_card,
      supports_ubp: event.supports_ubp,
      supports_dob: event.supports_dob,
      supports_maya: event.supports_maya,
      supports_grabpay: event.supports_grabpay,
      verification_pin: event.verification_pin || '',
      ticket_naming: event.ticket_naming || 'ticket',
      status: (event as any).status || 'draft',
      // Ticketing
      ticketing_enabled: event.ticketing_enabled !== undefined ? event.ticketing_enabled : true,
      external_ticket_link: event.external_ticket_link || null,
      // Walk-in settings
      walk_in_enabled: !!event.walk_in_enabled,
      walk_in_supports_cash: !!event.walk_in_supports_cash,
      walk_in_supports_gcash: !!event.walk_in_supports_gcash,
      walk_in_supports_card: !!event.walk_in_supports_card,
      walk_in_max_count: event.walk_in_max_count || 0
    };

    // Initialize external ticket link toggle state
    this.showExternalTicketLink = !!event.external_ticket_link;

    // Initialize description character count from loaded content
    this.descriptionCharCount = this.getPlainTextLength(event.description || '');

    // Set unlimited state based on max_tickets
    this.isMaxTicketsUnlimited = !event.max_tickets || event.max_tickets === 0;
    
    // Set close at event start state based on close_time
    this.closeAtEventStart = !event.close_time;

    if (event.google_place_id) {
      this.currentVenueSelection = {
        venue: event.venue,
        google_place_id: event.google_place_id,
        venue_address: event.venue_address,
        venue_latitude: event.venue_latitude,
        venue_longitude: event.venue_longitude,
        venue_phone: event.venue_phone,
        venue_website: event.venue_website,
        venue_maps_url: event.venue_maps_url
      };
    }

    // Load multiday state — always populate eventDays so existing day ids are
    // preserved when the user later switches a single-day event to multiday.
    if (event.days && event.days.length > 0) {
      this.eventDays = event.days.map((d: any) => ({
        id: d.id,
        date_and_time: this.formatDateForInput(d.date_and_time),
        label: d.label || ''
      }));
      this.isMultiDay = event.days.length > 1;
    } else {
      this.isMultiDay = false;
      this.eventDays = [];
    }

    if (this.eventId) {
      this.loadTicketTypes();
      this.loadWalkInTypes();
    }

    if (event.poster_url) {
      this.posterPreview = event.poster_url;
    }

    // Lock the slug field if a shortlink already exists — it can't be changed
    this.slugLocked = !!event.buy_shortlink;

    // If a slug was stored, mark it as manually set so it won't be overwritten by title changes
    if (this.eventData.slug) {
      this.slugManuallyEdited = true;
    } else if (!this.slugLocked && this.isEventDraft() && this.eventData.title) {
      this.generateSlug();
    }

    // Store original data for dirty checking
    this.originalEventData = JSON.parse(JSON.stringify(this.eventData));
    this.originalEventDays = JSON.parse(JSON.stringify(this.eventDays));
    this.originalIsMultiDay = this.isMultiDay;

    // Reset inline editing state
    this.editingFields.clear();
    this.fieldOriginals.clear();
  }

  private loadTicketTypes(): void {
    if (!this.eventId) return;

    this.subscriptions.add(
      this.eventService.getTicketTypes(this.eventId).subscribe({
        next: (response) => {
          this.ticketTypes = response.ticketTypes || [];
          this.originalTicketTypes = this.snapshotTicketTypes();
        },
        error: (error) => {
          console.error('Error loading ticket types:', error);
          this.notificationService.showError('Failed to load ticket types');
        }
      })
    );
  }

  private loadWalkInTypes(): void {
    if (!this.eventId) return;

    this.subscriptions.add(
      this.eventService.getWalkInTypes(this.eventId).subscribe({
        next: (response) => {
          this.walkInTypes = (response.walkInTypes || []).map((wt: any) => ({
            id: wt.id,
            name: wt.name,
            price: wt.price,
            max_slots: wt.max_slots
          }));
          this.originalWalkInTypes = JSON.parse(JSON.stringify(this.walkInTypes));
        },
        error: (error) => {
          console.error('Error loading walk-in types:', error);
        }
      })
    );
  }

  private formatDateForAPI(dateString: string): string {
    if (!dateString) return '';

    try {
      const date = new Date(dateString);
      if (isNaN(date.getTime())) {
        return '';
      }
      return date.toISOString();
    } catch (error) {
      console.error('Error formatting date for API:', dateString, error);
      return '';
    }
  }

  private formatDateForInput(isoString: string): string {
    if (!isoString) return '';

    try {
      const date = new Date(isoString);
      if (isNaN(date.getTime())) {
        return '';
      }

      const year = date.getFullYear();
      const month = String(date.getMonth() + 1).padStart(2, '0');
      const day = String(date.getDate()).padStart(2, '0');
      const hours = String(date.getHours()).padStart(2, '0');
      const minutes = String(date.getMinutes()).padStart(2, '0');

      return `${year}-${month}-${day}T${hours}:${minutes}`;
    } catch (error) {
      console.error('Error formatting date for input:', isoString, error);
      return '';
    }
  }

  formatMinAmount(amount: number): string {
    return 'P' + amount.toLocaleString('en-PH', { maximumFractionDigits: 0 });
  }

  previewBuyPage(): void {
    if (!this.eventId) return;
    window.open(`/public/tickets/buy/${this.eventId}?preview=true`, '_blank');
  }

}
