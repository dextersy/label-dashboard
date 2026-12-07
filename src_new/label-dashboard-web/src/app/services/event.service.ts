import { Injectable } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { BehaviorSubject, Observable, throwError } from 'rxjs';
import { environment } from '../../environments/environment';
import { map, catchError, switchMap } from 'rxjs/operators';

export interface FailedRefundTicket {
  ticket_id: number;
  ticket_code: string;
  buyer_name: string;
  email: string;
  amount: number;
  entries: number;
  error: string;
}

export interface CancelEventResult {
  success: boolean;
  refunded_count: number;
  failed_count: number;
  manual_count: number;
  failed_tickets: FailedRefundTicket[];
}

export interface WristbandColor {
  id: number;
  slug: string;
  label: string;
  image_path: string;
  bg_color: string;
  available_quantity: number;
  sort_order: number;
}

export interface WristbandOrderItem {
  id: number;
  order_id: number;
  wristband_color_id: number;
  quantity: number;
  color?: WristbandColor;
}

export interface WristbandOrder {
  id: number;
  event_id: number;
  is_public: boolean;
  public_token: string | null;
  customer_name: string | null;
  customer_email: string | null;
  status: 'draft' | 'placed' | 'rejected' | 'confirmed' | 'shipped';
  design_url: string | null;
  design_x: number | null;
  design_y: number | null;
  design_width: number | null;
  design_height: number | null;
  canvas_width: number | null;
  disclaimer_acknowledged: boolean;
  notes: string | null;
  shipping_fee: number | null;
  discount: number | null;
  tracking_url: string | null;
  rejection_reason: string | null;
  created_by: number | null;
  createdAt: string;
  updatedAt: string;
  items?: WristbandOrderItem[];
}

export interface EventWristbandSettings {
  id?: number;
  event_id: number;
  delivery_name: string | null;
  delivery_street: string | null;
  delivery_city: string | null;
  delivery_country: string | null;
  delivery_zip: string | null;
  delivery_phone: string | null;
}

export interface EventAddOnPayment {
  id: number;
  event_id: number;
  amount: number;
  method: 'balance' | 'paymongo';
  status: 'pending' | 'succeeded' | 'failed';
  reference_number: string | null;
  notes: string | null;
  created_by: number | null;
  createdAt: string;
  updatedAt: string;
  creator?: { id: number; first_name: string; last_name: string; email_address: string };
}


export interface SavedDeliveryAddress {
  id: number;
  user_id: number;
  label: string | null;
  name: string | null;
  street: string | null;
  city: string | null;
  country: string | null;
  zip: string | null;
  phone: string | null;
  latitude: number | null;
  longitude: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface TicketTypeForm {
  name: string;
  price: number;
  isFree?: boolean;
  disabled?: boolean;
}

export interface CreateEventForm {
  title: string;
  date_and_time: string;
  venue: string;
  description: string;
  ticket_price: number; // Keep for backward compatibility with legacy code
  ticketTypes: TicketTypeForm[];
  close_time: string;
  poster_url?: string;
  poster_file?: File;
  rsvp_link: string;
  slug: string;
  status: 'draft' | 'published' | 'canceled';
  google_place_id?: string;
  venue_address?: string;
  venue_latitude?: number;
  venue_longitude?: number;
  venue_phone?: string;
  venue_website?: string;
  venue_maps_url?: string;
  supports_gcash?: boolean;
  supports_qrph?: boolean;
  supports_card?: boolean;
  supports_ubp?: boolean;
  supports_dob?: boolean;
  supports_maya?: boolean;
  supports_grabpay?: boolean;
}

export interface Event {
  id: number;
  brand_id: number;
  title: string;
  date_and_time: string;
  venue: string;
  description?: string;
  poster_url?: string;
  rsvp_link?: string;
  ticket_price: number;
  buy_shortlink?: string;
  url_slug?: string;
  close_time?: string;
  verification_pin: string;
  verification_link: string;
  supports_gcash: boolean;
  supports_qrph: boolean;
  supports_card: boolean;
  supports_ubp: boolean;
  supports_dob: boolean;
  supports_maya: boolean;
  supports_grabpay: boolean;
  max_tickets?: number;
  ticket_naming: string;
  walk_in_enabled?: boolean;
  walk_in_supports_cash?: boolean;
  walk_in_supports_gcash?: boolean;
  walk_in_supports_card?: boolean;
  tickets?: EventTicket[];
  referrers?: EventReferrer[];
  google_place_id?: string | null;
  venue_address?: string | null;
  venue_latitude?: number | null;
  venue_longitude?: number | null;
  venue_phone?: string | null;
  venue_website?: string | null;
  venue_maps_url?: string | null;
  status?: 'draft' | 'published' | 'canceled';
  // Tagging & listing
  event_type?: string | null;
  ticketing_enabled?: boolean;
  external_ticket_link?: string | null;
  listed_on_ticketing?: boolean;
  show_attendee_count?: boolean;
  tags?: EventTag[];
  // Member discount
  member_discount_type?: 'fixed' | 'percent' | null;
  member_discount_amount?: number | null;
  user_role?: 'owner' | 'manager' | 'viewer';
  days?: { id: number; date_and_time: string; label?: string | null }[];
}

export interface EventTag {
  id: number;
  name: string;
  is_custom: boolean;
}

export interface EventTicket {
  id: number;
  event_id: number;
  ticket_type_id?: number;
  name: string;
  email_address: string;
  contact_number?: string;
  number_of_entries: number;
  number_of_claimed_entries: number;
  ticket_code: string;
  status: string;
  price_per_ticket: number;
  payment_processing_fee: number;
  platform_fee?: number;
  payment_id?: string;
  payment_link?: string;
  referrer_id?: number;
  order_timestamp: string;
  date_paid?: string;
  ticketType?: {
    id: number;
    name: string;
    days?: { id: number }[];
  };
  scanLogs?: { id: number; ticket_id: number; event_day_id: number; entries_claimed: number; scanned_at: string; eventDay?: { id: number; date_and_time: string; label?: string | null } }[];
}

export interface EventReferrer {
  id: number;
  name: string;
  referral_code: string;
  tickets_sold: number;
  gross_amount_sold: number;
  net_amount_sold: number;
  referral_shortlink: string;
}

export interface EventSummary {
  total_tickets_sold: number;
  total_revenue: number;
  pending_orders: number;
  active_referrers: number;
}

@Injectable({
  providedIn: 'root'
})
export class EventService {
  private selectedEventSubject = new BehaviorSubject<Event | null>(null);
  public selectedEvent$ = this.selectedEventSubject.asObservable();
  private dataRefreshSubject = new BehaviorSubject<void>(undefined);
  public dataRefresh$ = this.dataRefreshSubject.asObservable();
  private readonly SELECTED_EVENT_KEY = 'melt_selected_event';

  // Shared events list cache — populated by EventsComponent, consumed by all event pages
  private availableEventsSubject = new BehaviorSubject<Event[]>([]);
  public availableEvents$ = this.availableEventsSubject.asObservable();
  private eventsLoadingSubject = new BehaviorSubject<boolean>(false);
  public eventsLoading$ = this.eventsLoadingSubject.asObservable();

  constructor(private http: HttpClient) {
    // Load previously selected event from localStorage on service init
    this.loadSelectedEventFromStorage();
  }
  
  /**
   * Load previously selected event from localStorage
   */
  private loadSelectedEventFromStorage(): void {
    try {
      const storedEvent = localStorage.getItem(this.SELECTED_EVENT_KEY);
      if (storedEvent) {
        const event = JSON.parse(storedEvent);
        this.selectedEventSubject.next(event);
      }
    } catch (error) {
      console.warn('Failed to load selected event from storage:', error);
      localStorage.removeItem(this.SELECTED_EVENT_KEY);
    }
  }
  
  /**
   * Save selected event to localStorage
   */
  private saveSelectedEventToStorage(event: Event | null): void {
    try {
      if (event) {
        localStorage.setItem(this.SELECTED_EVENT_KEY, JSON.stringify(event));
      } else {
        localStorage.removeItem(this.SELECTED_EVENT_KEY);
      }
    } catch (error) {
      console.warn('Failed to save selected event to storage:', error);
    }
  }

  private getAuthHeaders(contentType?: string): HttpHeaders {
    const token = localStorage.getItem('auth_token');
    const headers: any = {
      'Authorization': `Bearer ${token}`
    };
    
    if (contentType) {
      headers['Content-Type'] = contentType;
    } else {
      headers['Content-Type'] = 'application/json';
    }
    
    return new HttpHeaders(headers);
  }

  private getAuthHeadersForFormData(): HttpHeaders {
    const token = localStorage.getItem('auth_token');
    return new HttpHeaders({
      'Authorization': `Bearer ${token}`
      // Don't set Content-Type for FormData - let browser set it with boundary
    });
  }

  /**
   * Get all events for the current user's brand
   */
  getEvents(): Observable<Event[]> {
    return this.http.get<{events: Event[]}>(`${environment.apiUrl}/events`, {
      headers: this.getAuthHeaders()
    }).pipe(
      map(response => response.events),
      catchError(this.handleError)
    );
  }

  /**
   * Update the shared available events cache. Call this after any getEvents() load.
   */
  setAvailableEvents(events: Event[]): void {
    this.availableEventsSubject.next(events);
  }

  /**
   * Synchronous read of the current cached events list.
   */
  getAvailableEvents(): Event[] {
    return this.availableEventsSubject.value;
  }

  /**
   * Lazy-load the events list into the shared cache.
   * No-op if a load is already in progress or the cache is already populated.
   * Use this from pages that may load before EventsComponent has populated the cache.
   */
  loadEvents(): void {
    if (this.eventsLoadingSubject.value || this.availableEventsSubject.value.length > 0) return;
    this.eventsLoadingSubject.next(true);
    this.getEvents().subscribe({
      next: (events) => {
        this.availableEventsSubject.next(events);
        this.eventsLoadingSubject.next(false);
      },
      error: () => this.eventsLoadingSubject.next(false),
    });
  }

  /**
   * Get a specific event by ID
   */
  getEvent(eventId: number): Observable<Event> {
    if (!eventId || isNaN(eventId) || eventId <= 0) {
      return throwError(() => new Error('Invalid event ID provided'));
    }
    
    return this.http.get<{event: Event}>(`${environment.apiUrl}/events/${eventId}`, {
      headers: this.getAuthHeaders()
    }).pipe(
      map(response => response.event),
      catchError(this.handleError)
    );
  }

  /**
   * Set the currently selected event
   */
  setSelectedEvent(event: Event | null): void {
    this.selectedEventSubject.next(event);
    this.saveSelectedEventToStorage(event);
    
    // Also notify the backend about the selection
    if (event) {
      this.notifyBackendEventSelection(event.id).subscribe({
        next: () => {},
        error: (error) => console.error('Failed to notify backend:', error)
      });
    }
  }

  /**
   * Get the currently selected event
   */
  getSelectedEvent(): Event | null {
    return this.selectedEventSubject.value;
  }

  /**
   * Notify backend about event selection (for session management)
   */
  private notifyBackendEventSelection(eventId: number): Observable<any> {
    return this.http.post(`${environment.apiUrl}/events/set-selected`, 
      { event_id: eventId },
      { headers: this.getAuthHeaders() }
    ).pipe(
      catchError(this.handleError)
    );
  }

  /**
   * Get tickets for a specific event with pagination and filtering
   */
  getEventTickets(
    eventId: number, 
    params?: {
      page?: number;
      per_page?: number;
      sort_column?: string;
      sort_direction?: 'asc' | 'desc';
      status_filter?: 'sent' | 'pending' | string;
      filters?: { [key: string]: string };
    }
  ): Observable<{ tickets: EventTicket[], pagination?: any }> {
    if (!eventId || isNaN(eventId) || eventId <= 0) {
      return throwError(() => new Error('Invalid event ID provided'));
    }
    
    const queryParams: any = { event_id: eventId.toString() };
    
    if (params) {
      if (params.page) queryParams.page = params.page.toString();
      if (params.per_page) queryParams.per_page = params.per_page.toString();
      if (params.sort_column) queryParams.sort_column = params.sort_column;
      if (params.sort_direction) queryParams.sort_direction = params.sort_direction;
      if (params.status_filter) queryParams.status_filter = params.status_filter;
      
      // Add filter parameters
      if (params.filters) {
        Object.keys(params.filters).forEach(key => {
          if (params.filters![key]) {
            queryParams[key] = params.filters![key];
          }
        });
      }
    }
    
    return this.http.get<{tickets: EventTicket[], pagination?: any}>(`${environment.apiUrl}/events/tickets`, {
      headers: this.getAuthHeaders(),
      params: queryParams
    }).pipe(
      catchError(this.handleError)
    );
  }

  /**
   * Create a new event
   */
  createEvent(eventData: CreateEventForm | Partial<Event>): Observable<Event> {
    // Check if eventData has a poster_file property
    const formEventData = eventData as CreateEventForm;
    
    if (formEventData.poster_file) {
      // Use FormData for file upload
      const formData = new FormData();
      
      // Add all form fields
      formData.append('title', formEventData.title);
      formData.append('date_and_time', formEventData.date_and_time);
      formData.append('venue', formEventData.venue);
      formData.append('description', formEventData.description || '');
      formData.append('ticket_price', formEventData.ticket_price.toString());
      formData.append('close_time', formEventData.close_time || '');
      formData.append('rsvp_link', formEventData.rsvp_link || '');
      formData.append('slug', formEventData.slug);
      formData.append('status', formEventData.status || 'draft');
      
      // Add venue data if available
      if (formEventData.google_place_id) formData.append('google_place_id', formEventData.google_place_id);
      if (formEventData.venue_address) formData.append('venue_address', formEventData.venue_address);
      if (formEventData.venue_latitude !== undefined) formData.append('venue_latitude', formEventData.venue_latitude.toString());
      if (formEventData.venue_longitude !== undefined) formData.append('venue_longitude', formEventData.venue_longitude.toString());
      if (formEventData.venue_phone) formData.append('venue_phone', formEventData.venue_phone);
      if (formEventData.venue_website) formData.append('venue_website', formEventData.venue_website);
      if (formEventData.venue_maps_url) formData.append('venue_maps_url', formEventData.venue_maps_url);
      
      // Add payment method flags (convert booleans to '1'/'0' for TINYINT fields)
      const boolToInt = (val: any, def = true) => (val !== undefined ? !!val : def) ? '1' : '0';
      formData.append('supports_gcash', boolToInt(formEventData.supports_gcash));
      formData.append('supports_qrph', boolToInt(formEventData.supports_qrph));
      formData.append('supports_card', boolToInt(formEventData.supports_card));
      formData.append('supports_ubp', boolToInt(formEventData.supports_ubp));
      formData.append('supports_dob', boolToInt(formEventData.supports_dob));
      formData.append('supports_maya', boolToInt(formEventData.supports_maya));
      formData.append('supports_grabpay', boolToInt(formEventData.supports_grabpay));
      formData.append('show_tickets_remaining', boolToInt((formEventData as any).show_tickets_remaining));

      // Add ticket types if available
      if (formEventData.ticketTypes && Array.isArray(formEventData.ticketTypes)) {
        formData.append('ticketTypes', JSON.stringify(formEventData.ticketTypes));
      }

      // Add walk-in settings
      const d = formEventData as any;
      formData.append('walk_in_enabled', boolToInt(d.walk_in_enabled, false));
      formData.append('walk_in_supports_cash', boolToInt(d.walk_in_supports_cash));
      formData.append('walk_in_supports_gcash', boolToInt(d.walk_in_supports_gcash, false));
      formData.append('walk_in_supports_card', boolToInt(d.walk_in_supports_card, false));
      formData.append('walk_in_max_count', (d.walk_in_max_count ?? 0).toString());
      if (d.walkInTypes && Array.isArray(d.walkInTypes)) {
        formData.append('walkInTypes', JSON.stringify(d.walkInTypes));
      }

      // Add listing settings
      if (d.event_type) formData.append('event_type', d.event_type);
      formData.append('listed_on_ticketing', boolToInt(d.listed_on_ticketing));
      if (d.tags && Array.isArray(d.tags)) {
        formData.append('tags', JSON.stringify(d.tags));
      }

      // Add the poster file
      formData.append('poster', formEventData.poster_file);
      
      return this.http.post<{event: Event}>(`${environment.apiUrl}/events`, formData, {
        headers: this.getAuthHeadersForFormData()
      }).pipe(
        map(response => response.event),
        catchError(this.handleError)
      );
    } else {
      // Use regular JSON for non-file uploads
      return this.http.post<{event: Event}>(`${environment.apiUrl}/events`, eventData, {
        headers: this.getAuthHeaders()
      }).pipe(
        map(response => response.event),
        catchError(this.handleError)
      );
    }
  }

  /**
   * Update an existing event
   */
  updateEvent(eventId: number, eventData: Partial<Event>): Observable<Event> {
    return this.http.put<{event: Event}>(`${environment.apiUrl}/events/${eventId}`, eventData, {
      headers: this.getAuthHeaders()
    }).pipe(
      map(response => response.event),
      catchError(this.handleError)
    );
  }

  /**
   * Update an existing event with file upload
   */
  updateEventWithFile(eventId: number, formData: FormData): Observable<Event> {
    return this.http.put<{event: Event}>(`${environment.apiUrl}/events/${eventId}`, formData, {
      headers: this.getAuthHeadersForFormData()
    }).pipe(
      map(response => response.event),
      catchError(this.handleError)
    );
  }

  /**
   * Add a ticket to an event (supports both single ticket and array of tickets)
   */
  addTicket(ticketData: any | any[]): Observable<any> {
    return this.http.post(`${environment.apiUrl}/events/tickets`, ticketData, {
      headers: this.getAuthHeaders()
    }).pipe(
      catchError(this.handleError)
    );
  }

  /**
   * Mark ticket(s) as paid - accepts single ID or array of IDs
   */
  markTicketPaid(ticketId: number | number[]): Observable<any> {
    const ticketIds = Array.isArray(ticketId) ? ticketId : [ticketId];
    return this.http.post(`${environment.apiUrl}/events/tickets/mark-paid`, 
      { ticket_ids: ticketIds },
      { headers: this.getAuthHeaders() }
    ).pipe(
      catchError(this.handleError)
    );
  }

  /**
   * Cancel ticket(s) - accepts single ID or array of IDs
   */
  cancelTicket(ticketId: number | number[]): Observable<any> {
    const ticketIds = Array.isArray(ticketId) ? ticketId : [ticketId];
    return this.http.post(`${environment.apiUrl}/events/tickets/cancel`, 
      { ticket_ids: ticketIds },
      { headers: this.getAuthHeaders() }
    ).pipe(
      catchError(this.handleError)
    );
  }

  /**
   * Resend ticket(s) email - accepts single ID or array of IDs
   */
  resendTicket(ticketId: number | number[]): Observable<any> {
    const ticketIds = Array.isArray(ticketId) ? ticketId : [ticketId];
    return this.http.post(`${environment.apiUrl}/events/tickets/resend`, 
      { ticket_ids: ticketIds },
      { headers: this.getAuthHeaders() }
    ).pipe(
      catchError(this.handleError)
    );
  }

  /**
   * Refund ticket(s) - accepts single ID or array of IDs
   */
  refundTicket(ticketId: number | number[]): Observable<any> {
    const ticketIds = Array.isArray(ticketId) ? ticketId : [ticketId];
    const body = { ticket_ids: ticketIds };
    return this.http.post(`${environment.apiUrl}/events/tickets/refund`,
      body,
      { headers: this.getAuthHeaders() }
    ).pipe(
      catchError(this.handleError)
    );
  }

  /**
   * Cancel all unpaid tickets for an event
   */
  cancelAllUnpaidTickets(eventId: number): Observable<any> {
    return this.http.post(`${environment.apiUrl}/events/tickets/cancel-all-unpaid`, 
      { event_id: eventId },
      { headers: this.getAuthHeaders() }
    ).pipe(
      catchError(this.handleError)
    );
  }

  /**
   * Verify all payments for pending tickets in an event
   */
  verifyAllPayments(eventId: number): Observable<any> {
    return this.http.post(`${environment.apiUrl}/events/tickets/verify-payments`, 
      { event_id: eventId },
      { headers: this.getAuthHeaders() }
    ).pipe(
      catchError(this.handleError)
    );
  }

  /**
   * Refresh verification PIN for an event
   */
  refreshVerificationPIN(eventId: number): Observable<{verification_pin: string}> {
    return this.http.post<{verification_pin: string}>(`${environment.apiUrl}/events/${eventId}/refresh-pin`, 
      {},
      { headers: this.getAuthHeaders() }
    ).pipe(
      catchError(this.handleError)
    );
  }

  /**
   * Get event referrers for a specific event
   */
  getEventReferrers(eventId: number): Observable<EventReferrer[]> {
    if (!eventId || isNaN(eventId) || eventId <= 0) {
      return throwError(() => new Error('Invalid event ID provided'));
    }
    
    return this.http.get<{referrers: EventReferrer[]}>(`${environment.apiUrl}/events/referrers`, {
      headers: this.getAuthHeaders(),
      params: { event_id: eventId.toString() }
    }).pipe(
      map(response => response.referrers),
      catchError(this.handleError)
    );
  }

  /**
   * Create a new event referrer
   */
  createEventReferrer(eventId: number, referrerData: { name: string; referral_code: string; slug: string }): Observable<EventReferrer> {
    if (!eventId || isNaN(eventId) || eventId <= 0) {
      return throwError(() => new Error('Invalid event ID provided'));
    }
    
    return this.http.post<{referrer: EventReferrer}>(`${environment.apiUrl}/events/referrers`, {
      event_id: eventId,
      ...referrerData
    }, {
      headers: this.getAuthHeaders()
    }).pipe(
      map(response => response.referrer),
      catchError(this.handleError)
    );
  }

  /**
   * Update an existing event referrer
   */
  updateEventReferrer(referrerId: number, referrerData: { name: string; referral_code: string }): Observable<EventReferrer> {
    if (!referrerId || isNaN(referrerId) || referrerId <= 0) {
      return throwError(() => new Error('Invalid referrer ID provided'));
    }
    
    return this.http.put<{referrer: EventReferrer}>(`${environment.apiUrl}/events/referrers/${referrerId}`, referrerData, {
      headers: this.getAuthHeaders()
    }).pipe(
      map(response => response.referrer),
      catchError(this.handleError)
    );
  }

  /**
   * Delete an event referrer
   */
  deleteEventReferrer(referrerId: number): Observable<any> {
    if (!referrerId || isNaN(referrerId) || referrerId <= 0) {
      return throwError(() => new Error('Invalid referrer ID provided'));
    }
    
    return this.http.delete(`${environment.apiUrl}/events/referrers/${referrerId}`, {
      headers: this.getAuthHeaders()
    }).pipe(
      catchError(this.handleError)
    );
  }

  /**
   * Get ticket holders count for an event
   */
  getEventTicketHoldersCount(eventId: number): Observable<{recipients_count: number, total_confirmed_tickets: number}> {
    if (!eventId || isNaN(eventId) || eventId <= 0) {
      return throwError(() => new Error('Invalid event ID provided'));
    }
    
    return this.http.get<{recipients_count: number, total_confirmed_tickets: number}>(`${environment.apiUrl}/events/ticket-holders-count`, {
      headers: this.getAuthHeaders(),
      params: { event_id: eventId.toString() }
    }).pipe(
      catchError(this.handleError)
    );
  }

  /**
   * Get ticket summary statistics for an event (always includes all tickets)
   */
  getRefundableTicketInfo(eventId: number): Observable<{ count: number; amount: number }> {
    return this.http.get<{ count: number; amount: number }>(
      `${environment.apiUrl}/events/${eventId}/refundable-tickets`,
      { headers: this.getAuthHeaders() }
    ).pipe(catchError(this.handleError));
  }

  getEventTicketSummary(eventId: number): Observable<{
    total_tickets_sold: number;
    total_checked_in: number;
    total_revenue: number;
    total_processing_fee: number;
    net_revenue: number;
    platform_fee: number;
    grand_total: number;
    tax: number;
    admin_grand_total: number;
    checked_in_by_day?: { day_id: number; label: string | null; date: string; count: number; valid_tickets: number }[];
  }> {
    if (!eventId || isNaN(eventId) || eventId <= 0) {
      return throwError(() => new Error('Invalid event ID provided'));
    }
    
    return this.http.get<{summary: any}>(`${environment.apiUrl}/events/ticket-summary`, {
      headers: this.getAuthHeaders(),
      params: { event_id: eventId.toString() }
    }).pipe(
      map(response => response.summary),
      catchError(this.handleError)
    );
  }

  /**
   * Export all tickets for an event to CSV (bypasses pagination and filters)
   */
  exportEventTicketsCsv(eventId: number): Observable<{
    event_id: number;
    event_title: string;
    tickets: any[];
    total_count: number;
  }> {
    if (!eventId || isNaN(eventId) || eventId <= 0) {
      return throwError(() => new Error('Invalid event ID provided'));
    }
    
    return this.http.get<{
      event_id: number;
      event_title: string;
      tickets: any[];
      total_count: number;
    }>(`${environment.apiUrl}/events/tickets/csv`, {
      headers: this.getAuthHeaders(),
      params: { event_id: eventId.toString() }
    }).pipe(
      catchError(this.handleError)
    );
  }

  /**
   * Export all pending tickets for an event to CSV (bypasses pagination and filters)
   */
  exportEventPendingTicketsCsv(eventId: number): Observable<{
    event_id: number;
    event_title: string;
    tickets: any[];
    total_count: number;
  }> {
    if (!eventId || isNaN(eventId) || eventId <= 0) {
      return throwError(() => new Error('Invalid event ID provided'));
    }
    
    return this.http.get<{
      event_id: number;
      event_title: string;
      tickets: any[];
      total_count: number;
    }>(`${environment.apiUrl}/events/tickets/pending/csv`, {
      headers: this.getAuthHeaders(),
      params: { event_id: eventId.toString() }
    }).pipe(
      catchError(this.handleError)
    );
  }

  /**
   * Send email to all confirmed ticket holders for an event
   */
  sendEventEmail(eventId: number, emailData: { subject: string; message: string; include_banner?: boolean }): Observable<any> {
    if (!eventId || isNaN(eventId) || eventId <= 0) {
      return throwError(() => new Error('Invalid event ID provided'));
    }

    return this.http.post(`${environment.apiUrl}/events/send-email`, {
      event_id: eventId,
      ...emailData
    }, {
      headers: this.getAuthHeaders()
    }).pipe(
      catchError(this.handleError)
    );
  }

  /**
   * Send test email to specified email addresses
   */
  sendTestEventEmail(eventId: number, emailData: { subject: string; message: string; emails: string[]; include_banner?: boolean }): Observable<any> {
    if (!eventId || isNaN(eventId) || eventId <= 0) {
      return throwError(() => new Error('Invalid event ID provided'));
    }

    if (!emailData.emails || !Array.isArray(emailData.emails) || emailData.emails.length === 0) {
      return throwError(() => new Error('Email addresses are required'));
    }

    return this.http.post(`${environment.apiUrl}/events/send-test-email`, {
      event_id: eventId,
      ...emailData
    }, {
      headers: this.getAuthHeaders()
    }).pipe(
      catchError(this.handleError)
    );
  }

  /**
   * Trigger data refresh for all tab components
   */
  triggerDataRefresh(): void {
    this.dataRefreshSubject.next();
  }

  /**
   * Clear all cached data (useful for logout)
   */
  clearCache(): void {
    this.selectedEventSubject.next(null);
    localStorage.removeItem(this.SELECTED_EVENT_KEY);
  }

  /**
   * Publish an event
   */
  publishEvent(eventId: number, slug?: string): Observable<Event> {
    if (!eventId || isNaN(eventId) || eventId <= 0) {
      return throwError(() => new Error('Invalid event ID provided'));
    }
    
    const requestBody = slug ? { slug } : {};
    
    return this.http.post<{event: Event}>(`${environment.apiUrl}/events/${eventId}/publish`, requestBody, {
      headers: this.getAuthHeaders()
    }).pipe(
      map(response => response.event),
      catchError(this.handleError)
    );
  }

  /**
   * Unpublish an event
   */
  unpublishEvent(eventId: number): Observable<Event> {
    if (!eventId || isNaN(eventId) || eventId <= 0) {
      return throwError(() => new Error('Invalid event ID provided'));
    }
    
    return this.http.post<{event: Event}>(`${environment.apiUrl}/events/${eventId}/unpublish`, {}, {
      headers: this.getAuthHeaders()
    }).pipe(
      map(response => response.event),
      catchError(this.handleError)
    );
  }
  
  /**
   * Cancel an event with optional refund and notification
   */
  cancelEvent(eventId: number, options: { refund_tickets: boolean; notify_ticket_holders: boolean; custom_message?: string }): Observable<CancelEventResult> {
    return this.http.post<CancelEventResult>(`${environment.apiUrl}/events/${eventId}/cancel`, options, {
      headers: this.getAuthHeaders()
    }).pipe(catchError(this.handleError));
  }

  /**
   * Transfer ticket using existing services
   * This method combines cancel + create to achieve the transfer
   */
  transferTicket(originalTicket: any, transferData: {name: string, contact_number: string, email_address: string}): Observable<any> {
    // Create new ticket with same details but new info
    const newTicketData = {
      event_id: originalTicket.event_id || originalTicket.id, // Handle both formats
      ticket_type_id: originalTicket.ticket_type_id,
      name: transferData.name,
      email_address: transferData.email_address,
      contact_number: transferData.contact_number,
      number_of_entries: originalTicket.number_of_entries,
      price_per_ticket: originalTicket.price_per_ticket,
      payment_processing_fee: originalTicket.payment_processing_fee,
      platform_fee: originalTicket.platform_fee ?? 0, // Ensure it's always a number
      ticket_paid: true, // Mark as paid since we're transferring from a paid ticket
      send_email: false, // Don't send payment link email
      order_timestamp: originalTicket.order_timestamp // Preserve the original order timestamp
    };

    // Create the new ticket first
    return this.addTicket(newTicketData).pipe(
      switchMap(createResponse => {
        const newTicketId = createResponse.ticket?.id;
        if (!newTicketId) {
          throw new Error('Failed to get new ticket ID');
        }
        
        // Send the actual ticket to the customer using resendTicket
        return this.resendTicket(newTicketId).pipe(
          switchMap(() => {
            // Then cancel the original ticket
            return this.cancelTicket(originalTicket.id).pipe(
              map(() => ({
                message: 'Ticket transferred successfully',
                new_ticket_code: createResponse.ticket?.ticket_code || 'Generated',
                original_ticket_id: originalTicket.id,
                new_ticket_id: newTicketId
              }))
            );
          })
        );
      }),
      catchError(this.handleError)
    );
  }

  /**
   * Get events with enhanced error information
   */
  getEventsWithRetry(retries: number = 3): Observable<Event[]> {
    return this.getEvents().pipe(
      catchError((error) => {
        if (retries > 0) {
          console.warn(`Event service error, retrying... (${retries} attempts left)`);
          return this.getEventsWithRetry(retries - 1);
        }
        return this.handleError(error);
      })
    );
  }

  /**
   * Get ticket types for an event
   */
  getTicketTypes(eventId: number): Observable<{ ticketTypes: any[] }> {
    if (!eventId || isNaN(eventId) || eventId <= 0) {
      return throwError(() => new Error('Invalid event ID provided'));
    }
    
    return this.http.get<{ ticketTypes: any[] }>(`${environment.apiUrl}/events/ticket-types`, {
      headers: this.getAuthHeaders(),
      params: { event_id: eventId.toString() }
    }).pipe(
      catchError(this.handleError)
    );
  }

  /**
   * Get available ticket types for an event (respects availability rules)
   * @param eventId Event ID
   * @param includeCustom If true, includes ticket types for custom ticket creation (bypasses date restrictions but respects sold out status)
   */
  getAvailableTicketTypes(eventId: number, includeCustom: boolean = false): Observable<{ ticketTypes: any[] }> {
    if (!eventId || isNaN(eventId) || eventId <= 0) {
      return throwError(() => new Error('Invalid event ID provided'));
    }

    const params: any = { event_id: eventId.toString() };
    if (includeCustom) {
      params.include_custom = 'true';
    }

    return this.http.get<{ ticketTypes: any[] }>(`${environment.apiUrl}/events/ticket-types/available`, {
      headers: this.getAuthHeaders(),
      params: params
    }).pipe(
      catchError(this.handleError)
    );
  }

  /**
   * Create a new ticket type for an event
   */
  createTicketType(ticketTypeData: { event_id: number; name: string; price: number; disabled?: boolean }): Observable<{ ticketType: any }> {
    return this.http.post<{ ticketType: any }>(`${environment.apiUrl}/events/ticket-types`, ticketTypeData, {
      headers: this.getAuthHeaders()
    }).pipe(
      catchError(this.handleError)
    );
  }

  /**
   * Update a ticket type
   */
  updateTicketType(ticketTypeId: number, updateData: { name: string; price: number; disabled?: boolean }): Observable<{ ticketType: any }> {
    if (!ticketTypeId || isNaN(ticketTypeId) || ticketTypeId <= 0) {
      return throwError(() => new Error('Invalid ticket type ID provided'));
    }

    return this.http.put<{ ticketType: any }>(`${environment.apiUrl}/events/ticket-types/${ticketTypeId}`, updateData, {
      headers: this.getAuthHeaders()
    }).pipe(
      catchError(this.handleError)
    );
  }

  /**
   * Delete a ticket type
   */
  deleteTicketType(ticketTypeId: number): Observable<{ message: string }> {
    if (!ticketTypeId || isNaN(ticketTypeId) || ticketTypeId <= 0) {
      return throwError(() => new Error('Invalid ticket type ID provided'));
    }

    return this.http.delete<{ message: string }>(`${environment.apiUrl}/events/ticket-types/${ticketTypeId}`, {
      headers: this.getAuthHeaders()
    }).pipe(
      catchError(this.handleError)
    );
  }
  
  getTags(): Observable<EventTag[]> {
    return this.http.get<{ tags: EventTag[] }>(`${environment.apiUrl}/events/tags`, {
      headers: this.getAuthHeaders()
    }).pipe(
      map(response => response.tags),
      catchError(this.handleError)
    );
  }

  createTag(name: string): Observable<EventTag> {
    return this.http.post<{ tag: EventTag }>(`${environment.apiUrl}/events/tags`, { name }, {
      headers: this.getAuthHeaders()
    }).pipe(
      map(response => response.tag),
      catchError(this.handleError)
    );
  }

  updateEventListing(eventId: number, data: { listed_on_ticketing: boolean; show_attendee_count: boolean; event_type?: string | null; tags?: number[] }): Observable<Event> {
    if (!eventId || isNaN(eventId) || eventId <= 0) {
      return throwError(() => new Error('Invalid event ID provided'));
    }
    return this.http.put<{ event: Event }>(`${environment.apiUrl}/events/${eventId}`, data, {
      headers: this.getAuthHeaders()
    }).pipe(
      map(response => response.event),
      catchError(this.handleError)
    );
  }

  updateEventMemberDiscount(eventId: number, data: { member_discount_type: 'fixed' | 'percent' | null; member_discount_amount: number | null }): Observable<Event> {
    if (!eventId || isNaN(eventId) || eventId <= 0) {
      return throwError(() => new Error('Invalid event ID provided'));
    }
    return this.http.put<{ event: Event }>(`${environment.apiUrl}/events/${eventId}/member-discount`, data, {
      headers: this.getAuthHeaders()
    }).pipe(
      map(response => response.event),
      catchError(this.handleError)
    );
  }

  getWristbandColors(): Observable<WristbandColor[]> {
    return this.http.get<WristbandColor[]>(
      `${environment.apiUrl}/events/wristband-colors`,
      { headers: this.getAuthHeaders() }
    );
  }

  getWristbandSettings(eventId: number): Observable<EventWristbandSettings> {
    return this.http.get<{ settings: EventWristbandSettings }>(
      `${environment.apiUrl}/events/wristband-settings`,
      { headers: this.getAuthHeaders(), params: { event_id: eventId.toString() } }
    ).pipe(map(r => r.settings), catchError(this.handleError));
  }

  upsertWristbandSettings(eventId: number, data: {
    delivery_name?: string | null;
    delivery_street?: string | null;
    delivery_city?: string | null;
    delivery_country?: string | null;
    delivery_zip?: string | null;
    delivery_phone?: string | null;
  }): Observable<EventWristbandSettings> {
    return this.http.put<{ settings: EventWristbandSettings }>(
      `${environment.apiUrl}/events/wristband-settings`,
      data,
      { headers: this.getAuthHeaders(), params: { event_id: eventId.toString() } }
    ).pipe(map(r => r.settings), catchError(this.handleError));
  }

  getWristbandOrders(eventId: number): Observable<WristbandOrder[]> {
    return this.http.get<{ orders: WristbandOrder[] }>(
      `${environment.apiUrl}/events/wristband-orders`,
      { headers: this.getAuthHeaders(), params: { event_id: eventId.toString() } }
    ).pipe(map(r => r.orders), catchError(this.handleError));
  }

  createWristbandOrder(eventId: number, formData: FormData): Observable<WristbandOrder> {
    return this.http.post<{ order: WristbandOrder }>(
      `${environment.apiUrl}/events/wristband-orders`,
      formData,
      { headers: this.getAuthHeadersForFormData(), params: { event_id: eventId.toString() } }
    ).pipe(map(r => r.order), catchError(this.handleError));
  }

  updateWristbandOrder(id: number, formData: FormData): Observable<WristbandOrder> {
    return this.http.put<{ order: WristbandOrder }>(
      `${environment.apiUrl}/events/wristband-orders/${id}`,
      formData,
      { headers: this.getAuthHeadersForFormData() }
    ).pipe(map(r => r.order), catchError(this.handleError));
  }

  deleteWristbandOrder(id: number): Observable<any> {
    return this.http.delete(
      `${environment.apiUrl}/events/wristband-orders/${id}`,
      { headers: this.getAuthHeaders() }
    ).pipe(catchError(this.handleError));
  }

  getWristbandOrderById(orderId: number): Observable<WristbandOrder> {
    return this.http.get<{ order: WristbandOrder }>(
      `${environment.apiUrl}/events/wristband-orders/${orderId}`,
      { headers: this.getAuthHeaders() }
    ).pipe(map(r => r.order), catchError(this.handleError));
  }

  confirmWristbandOrder(orderId: number): Observable<any> {
    return this.http.post(
      `${environment.apiUrl}/events/wristband-orders/${orderId}/confirm`,
      {},
      { headers: this.getAuthHeaders() }
    ).pipe(catchError(this.handleError));
  }

  rejectWristbandOrder(orderId: number, reason?: string | null): Observable<any> {
    return this.http.post(
      `${environment.apiUrl}/events/wristband-orders/${orderId}/reject`,
      { reason: reason ?? null },
      { headers: this.getAuthHeaders() }
    ).pipe(catchError(this.handleError));
  }

  markWristbandOrderAsShipped(orderId: number, trackingUrl?: string | null): Observable<any> {
    return this.http.post(
      `${environment.apiUrl}/events/wristband-orders/${orderId}/ship`,
      { tracking_url: trackingUrl ?? null },
      { headers: this.getAuthHeaders() }
    ).pipe(catchError(this.handleError));
  }

  setWristbandShippingFee(orderId: number, shippingFee: number | null): Observable<WristbandOrder> {
    return this.http.patch<{ order: WristbandOrder }>(
      `${environment.apiUrl}/events/wristband-orders/${orderId}/shipping-fee`,
      { shipping_fee: shippingFee },
      { headers: this.getAuthHeaders() }
    ).pipe(map(r => r.order), catchError(this.handleError));
  }

  setWristbandDiscount(orderId: number, discount: number | null): Observable<WristbandOrder> {
    return this.http.patch<{ order: WristbandOrder }>(
      `${environment.apiUrl}/events/wristband-orders/${orderId}/discount`,
      { discount },
      { headers: this.getAuthHeaders() }
    ).pipe(map(r => r.order), catchError(this.handleError));
  }

  // ─── Saved Delivery Addresses ────────────────────────────────────────────

  getSavedDeliveryAddresses(): Observable<SavedDeliveryAddress[]> {
    return this.http.get<{ addresses: SavedDeliveryAddress[] }>(
      `${environment.apiUrl}/delivery-addresses`,
      { headers: this.getAuthHeaders() }
    ).pipe(map(r => r.addresses), catchError(this.handleError));
  }

  createSavedDeliveryAddress(data: {
    label?: string;
    name?: string | null;
    street?: string | null;
    city?: string | null;
    country?: string | null;
    zip?: string | null;
    phone?: string | null;
    latitude?: number | null;
    longitude?: number | null;
  }): Observable<SavedDeliveryAddress> {
    return this.http.post<{ address: SavedDeliveryAddress }>(
      `${environment.apiUrl}/delivery-addresses`,
      data,
      { headers: this.getAuthHeaders() }
    ).pipe(map(r => r.address), catchError(this.handleError));
  }

  updateSavedDeliveryAddress(id: number, data: {
    label?: string | null;
    name?: string | null;
    street?: string | null;
    city?: string | null;
    country?: string | null;
    zip?: string | null;
    phone?: string | null;
    latitude?: number | null;
    longitude?: number | null;
  }): Observable<SavedDeliveryAddress> {
    return this.http.put<{ address: SavedDeliveryAddress }>(
      `${environment.apiUrl}/delivery-addresses/${id}`,
      data,
      { headers: this.getAuthHeaders() }
    ).pipe(map(r => r.address), catchError(this.handleError));
  }

  deleteSavedDeliveryAddress(id: number): Observable<any> {
    return this.http.delete(
      `${environment.apiUrl}/delivery-addresses/${id}`,
      { headers: this.getAuthHeaders() }
    ).pipe(catchError(this.handleError));
  }

  getPaymentConfig(): Observable<{ min_card: number | null; min_dob: number | null }> {
    return this.http.get<{ min_card: number | null; min_dob: number | null }>(
      `${environment.apiUrl}/events/payment-config`,
      { headers: this.getAuthHeaders() }
    );
  }

  getShortlinkDomain(): Observable<{ shortlink_domain: string | null }> {
    return this.http.get<{ shortlink_domain: string | null }>(
      `${environment.apiUrl}/events/shortlink-domain`,
      { headers: this.getAuthHeaders() }
    );
  }

  // Walk-in type CRUD methods
  getWalkInTypes(eventId: number): Observable<{ walkInTypes: any[]; by_payment_method: { method: string; total: number }[] }> {
    return this.http.get<{ walkInTypes: any[]; by_payment_method: { method: string; total: number }[] }>(`${environment.apiUrl}/events/walk-in-types`, {
      headers: this.getAuthHeaders(),
      params: { event_id: eventId.toString() }
    }).pipe(catchError(this.handleError));
  }

  createWalkInType(data: { event_id: number; name: string; price: number; max_slots: number }): Observable<{ walkInType: any }> {
    return this.http.post<{ walkInType: any }>(`${environment.apiUrl}/events/walk-in-types`, data, {
      headers: this.getAuthHeaders()
    }).pipe(catchError(this.handleError));
  }

  updateWalkInType(id: number, data: { name: string; price: number; max_slots: number }): Observable<{ walkInType: any }> {
    return this.http.put<{ walkInType: any }>(`${environment.apiUrl}/events/walk-in-types/${id}`, data, {
      headers: this.getAuthHeaders()
    }).pipe(catchError(this.handleError));
  }

  deleteWalkInType(id: number): Observable<{ message: string }> {
    return this.http.delete<{ message: string }>(`${environment.apiUrl}/events/walk-in-types/${id}`, {
      headers: this.getAuthHeaders()
    }).pipe(catchError(this.handleError));
  }

  getWalkInTransactions(eventId: number, page: number = 1, perPage: number = 15): Observable<{ transactions: any[], pagination: any }> {
    return this.http.get<{ transactions: any[], pagination: any }>(`${environment.apiUrl}/events/walk-in-transactions`, {
      headers: this.getAuthHeaders(),
      params: { event_id: eventId.toString(), page: page.toString(), per_page: perPage.toString() }
    }).pipe(catchError(this.handleError));
  }

  /**
   * Get event data for admin preview mode (returns PublicEvent shape from secured endpoint)
   */
  getEventForPreview(eventId: number): Observable<{event: any}> {
    if (!eventId || isNaN(eventId) || eventId <= 0) {
      return throwError(() => new Error('Invalid event ID provided'));
    }

    return this.http.get<{event: any}>(`${environment.apiUrl}/events/${eventId}/preview`, {
      headers: this.getAuthHeaders()
    }).pipe(
      catchError(this.handleError)
    );
  }

  getAddOnPayments(eventId: number): Observable<{ payments: EventAddOnPayment[]; total_paid: number }> {
    return this.http.get<{ payments: EventAddOnPayment[]; total_paid: number }>(
      `${environment.apiUrl}/events/addon-payments`,
      { headers: this.getAuthHeaders(), params: { event_id: eventId.toString() } }
    ).pipe(catchError(this.handleError));
  }

  createAddOnPayment(data: { event_id: number; amount: number; method: 'balance' | 'paymongo'; reference_number?: string; notes?: string }): Observable<{ payment: EventAddOnPayment }> {
    return this.http.post<{ payment: EventAddOnPayment }>(
      `${environment.apiUrl}/events/addon-payments`,
      data,
      { headers: this.getAuthHeaders() }
    ).pipe(catchError(this.handleError));
  }

  initiateAddOnPayment(data: { event_id: number; amount: number; notes?: string }): Observable<{ payment_id: number; checkout_url: string }> {
    return this.http.post<{ payment_id: number; checkout_url: string }>(
      `${environment.apiUrl}/events/addon-payments/initiate`,
      data,
      { headers: this.getAuthHeaders() }
    ).pipe(catchError(this.handleError));
  }

  downloadAddOnInvoicePdf(eventId: number): Observable<Blob> {
    return this.http.get(
      `${environment.apiUrl}/events/addon-payments/invoice/${eventId}/pdf`,
      { headers: this.getAuthHeaders(), responseType: 'blob' }
    );
  }

  private handleError(error: any): Observable<never> {
    console.error('Event service error:', error);
    
    let errorMessage = 'An error occurred';
    if (error.status === 0) {
      errorMessage = 'Unable to connect to server. Please check your internet connection.';
    } else if (error.status === 401) {
      errorMessage = 'You are not authorized to access this resource. Please log in again.';
    } else if (error.status === 403) {
      errorMessage = 'You do not have permission to access events.';
    } else if (error.status === 404) {
      errorMessage = 'Events not found.';
    } else if (error.status >= 500) {
      errorMessage = 'Server error. Please try again later.';
    } else if (error.error?.error) {
      errorMessage = error.error.error;
    }
    
    return throwError(() => new Error(errorMessage));
  }
}