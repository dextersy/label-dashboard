import { Component, OnInit, OnDestroy, ViewChild } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { Subscription } from 'rxjs';
import { HttpClient } from '@angular/common/http';
import { AuthService } from '../../services/auth.service';
import { NotificationService } from '../../services/notification.service';
import { ConfirmationService } from '../../services/confirmation.service';
import { EventService, Event } from '../../services/event.service';
import { environment } from '../../../environments/environment';

// Import tab components
import { EventTicketsTabComponent } from './components/event-tickets-tab/event-tickets-tab.component';
import { EventWalkInsTabComponent } from './components/event-walk-ins-tab/event-walk-ins-tab.component';
import { EventAbandonedOrdersTabComponent } from './components/event-abandoned-orders-tab/event-abandoned-orders-tab.component';
import { EventReferralsTabComponent } from './components/event-referrals-tab/event-referrals-tab.component';
import { EventEmailTabComponent } from './components/event-email-tab/event-email-tab.component';
import { EventSelectionComponent } from './components/event-selection/event-selection.component';
import { EventFormComponent } from '../event-form/event-form.component';
import { EventAddOnsComponent } from './event-add-ons/event-add-ons.component';
import { BreadcrumbComponent } from '../../shared/breadcrumb/breadcrumb.component';
import { IconComponent } from '../../components/shared/icon/icon.component';
import { VinylSpinnerComponent } from '../../components/shared/vinyl-spinner/vinyl-spinner.component';
import { HasUnsavedChanges } from '../../guards/unsaved-changes.guard';
import { InPageNavComponent, InPageNavTab } from '../../components/shared/in-page-nav/in-page-nav.component';

export type EventsTabType = 'tickets' | 'walk-ins' | 'abandoned' | 'referrals' | 'email' | 'listing' | 'access' | 'details' | 'add-ons';
export type EventsSectionType = 'sales' | 'email' | 'settings' | 'add-ons';

// Using the Event interface from EventService directly
export type EventSelection = Event;

/**
 * Events Component
 * 
 * Manages events for the current brand/label. Events are brand-based, not artist-based.
 * This component loads all events belonging to the user's brand and provides functionality
 * for event management, ticket tracking, and referral management.
 */
@Component({
    standalone: true,
    selector: 'app-events',
    imports: [
        CommonModule,
        FormsModule,
        EventTicketsTabComponent,
        EventWalkInsTabComponent,
        EventAbandonedOrdersTabComponent,
        EventReferralsTabComponent,
        EventEmailTabComponent,
        EventSelectionComponent,
        EventFormComponent,
        EventAddOnsComponent,
        BreadcrumbComponent,
        IconComponent,
        InPageNavComponent,
        VinylSpinnerComponent],
    templateUrl: './events.component.html',
    styleUrl: './events.component.scss'
})
export class EventsComponent implements OnInit, OnDestroy, HasUnsavedChanges {
  @ViewChild(EventFormComponent) private eventFormRef?: EventFormComponent;

  selectedEvent: EventSelection | null = null;
  activeTab: EventsTabType = 'tickets';
  isAdmin = false;
  get isViewer(): boolean {
    return this.selectedEvent?.user_role === 'viewer';
  }
  get isManager(): boolean {
    if (this.isViewer) return false;
    if (this.isAdmin) return true;
    const eventId = this.selectedEvent?.id ?? null;
    return eventId ? this.authService.getEventRole(eventId) === 'manager' : false;
  }
  loading = false;
  retryCount = 0;
  maxRetries = 3;
  
  // Subscriptions for cleanup
  private subscriptions = new Subscription();

  // Remove tab-specific data since tabs now handle their own data

  // Available events for selection
  availableEvents: EventSelection[] = [];

  salesNavTabs: InPageNavTab[] = [
    { id: 'tickets', label: 'Tickets', icon: 'ticket' },
    { id: 'walk-ins', label: 'Walk-ins', icon: 'walking' },
    { id: 'abandoned', label: 'Pending Orders', icon: 'cart' },
    { id: 'referrals', label: 'Referrals', icon: 'user-plus' },
  ];

  private static readonly TAB_SECTION_MAP: Record<EventsTabType, EventsSectionType> = {
    'tickets': 'sales',
    'walk-ins': 'sales',
    'abandoned': 'sales',
    'referrals': 'sales',
    'email': 'email',
    'listing': 'settings',
    'access': 'settings',
    'details': 'settings',
    'add-ons': 'add-ons',
  };

  get activeSection(): EventsSectionType {
    return EventsComponent.TAB_SECTION_MAP[this.activeTab] ?? 'sales';
  }

  constructor(
    private authService: AuthService,
    private notificationService: NotificationService,
    private confirmationService: ConfirmationService,
    private eventService: EventService,
    private http: HttpClient,
    private route: ActivatedRoute,
    private router: Router
  ) {}

  isEventPast(event: EventSelection | null): boolean {
    if (!event) return false;
    const now = new Date();
    const days = (event as any).days as { date_and_time: string }[] | undefined;
    const sortedDays = days && days.length > 1
      ? [...days].sort((a, b) => new Date(a.date_and_time).getTime() - new Date(b.date_and_time).getTime())
      : days;
    const lastDate = sortedDays && sortedDays.length > 1
      ? new Date(sortedDays[sortedDays.length - 1].date_and_time)
      : new Date(event.date_and_time);
    return lastDate < now;
  }

  ngOnInit(): void {
    // Refresh auth data once on page load so event roles reflect any admin changes
    // made since the user's last login (e.g. role downgrade from manager to viewer).
    this.authService.refreshUserData().subscribe({ error: () => {} });

    // Subscribe to auth state
    this.subscriptions.add(
      this.authService.currentUser.subscribe(user => {
        this.isAdmin = user ? user.is_admin : false;
      })
    );

    // Subscribe to selected event changes (also fired after saving an existing event)
    this.subscriptions.add(
      this.eventService.selectedEvent$.subscribe(event => {
        if (event && event !== this.selectedEvent) {
          this.selectedEvent = event;
          // Keep the dropdown list in sync when an event is updated (title, poster, etc.)
          const index = this.availableEvents.findIndex(e => e.id === event.id);
          if (index !== -1) {
            this.availableEvents = [
              ...this.availableEvents.slice(0, index),
              event,
              ...this.availableEvents.slice(index + 1),
            ];
          }
        }
      })
    );

    // Subscribe to route data changes to determine active tab
    this.subscriptions.add(
      this.route.data.subscribe(data => {
        if (data['tab']) {
          this.activeTab = data['tab'] as EventsTabType;
        }
      })
    );

    // Load events on component init - events are brand-based, not artist-based
    this.loadAvailableEvents();
  }

  ngOnDestroy(): void {
    this.cleanup();
  }

  loadAvailableEvents(): void {
    this.loading = true;
    this.retryCount = 0;
    
    this.subscriptions.add(
      this.eventService.getEvents().subscribe({
        next: (events) => {
          this.availableEvents = events;
          this.eventService.setAvailableEvents(events);

          // Check if a specific event was requested via query param (e.g. from a notification link)
          const eventParam = this.route.snapshot.queryParamMap.get('event');
          const requestedEventId = eventParam ? parseInt(eventParam, 10) : null;

          // Check if we have a previously selected event from localStorage
          const currentSelected = this.eventService.getSelectedEvent();
          let eventToSelect: Event | null = null;

          if (requestedEventId) {
            eventToSelect = events.find(e => e.id === requestedEventId) || null;
          }

          if (!eventToSelect && currentSelected && events.find(e => e.id === currentSelected.id)) {
            // Stored event still exists in the list
            eventToSelect = events.find(e => e.id === currentSelected.id) || null;
          }

          // Auto-select first event if no valid selection exists
          if (events.length > 0 && !eventToSelect) {
            eventToSelect = events[0];
          }

          // Non-admin with no accessible events should not be on the campaigns workspace
          if (events.length === 0 && !this.isAdmin) {
            this.router.navigate(['/dashboard']);
            return;
          }

          // Set the selected event
          if (eventToSelect) {
            this.selectedEvent = eventToSelect;
            this.eventService.setSelectedEvent(eventToSelect);
          }

          this.loading = false;
          this.retryCount = 0;
        },
        error: (error) => {
          console.error('Failed to load events:', error);
          this.notificationService.showError(error.message || 'Failed to load events');
          this.loading = false;
          
          // Show fallback data only in development mode
          if (this.isDevelopmentMode()) {
            this.notificationService.showInfo('Loading fallback data for development');
            this.loadPlaceholderEvents();
          }
        }
      })
    );
  }

  private loadPlaceholderEvents(): void {
    // Placeholder data - to be replaced with actual API calls
    this.availableEvents = [
      {
        id: 1,
        brand_id: 1,
        title: 'Summer Festival 2024',
        date_and_time: '2024-07-15T19:00',
        venue: 'Main Stage Arena',
        ticket_price: 500,
        description: 'Amazing summer festival with live music',
        poster_url: '',
        rsvp_link: '',
        buy_shortlink: '',
        close_time: '2024-07-15T17:00',
        verification_pin: '123456',
        verification_link: 'https://verify.example.com/123456',
        supports_gcash: true,
        supports_qrph: true,
        supports_card: true,
        supports_ubp: false,
        supports_dob: false,
        supports_maya: false,
        supports_grabpay: false,
        max_tickets: 200,
        ticket_naming: 'General Admission'
      },
      {
        id: 2,
        brand_id: 1,
        title: 'Spring Concert',
        date_and_time: '2024-03-20T20:00',
        venue: 'City Hall',
        ticket_price: 400,
        description: 'Spring concert featuring local artists',
        poster_url: '',
        rsvp_link: '',
        buy_shortlink: '',
        close_time: '2024-03-20T18:00',
        verification_pin: '654321',
        verification_link: 'https://verify.example.com/654321',
        supports_gcash: true,
        supports_qrph: true,
        supports_card: true,
        supports_ubp: false,
        supports_dob: false,
        supports_maya: false,
        supports_grabpay: false,
        max_tickets: 150,
        ticket_naming: 'General Admission'
      }
    ];

    // Auto-select first event if available
    if (this.availableEvents.length > 0) {
      this.selectedEvent = this.availableEvents[0];
    }
  }

  // Removed loadEventData and loadPlaceholderEventData - tabs now handle their own data loading

  onEventSelection(event: EventSelection): void {
    this.selectedEvent = event;
    this.eventService.setSelectedEvent(event);
    // Auto-refresh data when event selection changes
    this.refreshCurrentTabData();
  }

  onEventSelectionChange(event: any): void {
    const eventId = parseInt(event.target.value);
    const selectedEvent = this.availableEvents.find(e => e.id === eventId);
    if (selectedEvent) {
      this.onEventSelection(selectedEvent);
    }
  }
  
  
  /**
   * Refresh events from the API
   */
  refreshEvents(): void {
    this.loadAvailableEvents();
  }
  
  /**
   * Navigate to create new event page
   */
  openCreateEventModal(): void {
    this.router.navigate(['/campaigns/events/new']);
  }
  
  
  /**
   * Check if running in development mode
   */
  private isDevelopmentMode(): boolean {
    return !environment.production;
  }
  
  /**
   * Handle component cleanup
   */
  private cleanup(): void {
    this.subscriptions.unsubscribe();
    // Clear any temporary data but preserve selected event
  }
  
  // Utility methods moved to individual tab components

  setActiveTab(tabId: EventsTabType): void {
    this.activeTab = tabId;
    this.router.navigate(['/campaigns/events', tabId]);
    // Auto-refresh data when tab changes
    this.refreshCurrentTabData();
  }

  getTabClass(tabId: EventsTabType): string {
    return this.activeTab === tabId ? 'active' : '';
  }

  shouldShowTab(tab: any): boolean {
    return !tab.adminOnly || this.isManager;
  }

  // Simplified event handlers - tabs now handle their own logic
  onEventUpdated(updatedEvent: Event): void {
    // Replace the array reference so Angular detects the change and re-renders
    // the event-selection dropdown with updated title/poster/etc.
    const index = this.availableEvents.findIndex(e => e.id === updatedEvent.id);
    if (index !== -1) {
      this.availableEvents = [
        ...this.availableEvents.slice(0, index),
        updatedEvent,
        ...this.availableEvents.slice(index + 1),
      ];
      this.eventService.setAvailableEvents(this.availableEvents);
    }

    // Update the selected event reference to keep it in sync
    if (this.selectedEvent && this.selectedEvent.id === updatedEvent.id) {
      this.selectedEvent = updatedEvent;
      this.eventService.setSelectedEvent(updatedEvent);
    }
  }

  leaveCollaboration(): void {
    if (!this.selectedEvent) return;
    const currentUser = JSON.parse(localStorage.getItem('currentUser') || '{}');
    const brandId = currentUser.brand_id;
    if (!brandId) return;

    this.confirmationService.confirm({
      title: 'Leave event',
      message: `Remove your access to "${this.selectedEvent.title}"? This cannot be undone.`,
      confirmText: 'Leave Event',
      type: 'danger',
    }).then(confirmed => {
      if (!confirmed) return;
      const eventId = this.selectedEvent!.id;
      const request$ = currentUser.is_admin
        ? this.http.delete<any>(`${environment.apiUrl}/event-brand-collab/${eventId}/brand-collaborators`, { body: { brand_id: brandId } })
        : this.http.delete<any>(`${environment.apiUrl}/event-access/${eventId}/leave`);
      request$.subscribe({
        next: () => {
          this.notificationService.showSuccess('You have left the event.');
          this.authService.refreshUserData().subscribe({ error: () => {} });
          this.loadAvailableEvents();
        },
        error: () => this.notificationService.showError('Failed to leave event.'),
      });
    });
  }

  isFormDirty(): boolean {
    return this.eventFormRef?.isFormDirty() ?? false;
  }

  onAlertMessage(message: { type: string; text: string }): void {
    if (message.type === 'success') {
      this.notificationService.showSuccess(message.text);
    } else if (message.type === 'error') {
      this.notificationService.showError(message.text);
    } else if (message.type === 'info') {
      this.notificationService.showInfo(message.text);
    }
  }

  /**
   * Auto-refresh data for the current active tab
   */
  private refreshCurrentTabData(): void {
    // Add a small delay to ensure the tab component is ready
    setTimeout(() => {
      // Emit a refresh event that tab components can listen to
      // This triggers the individual tab components to reload their data
      this.eventService.triggerDataRefresh();
    }, 100);
  }
}
