import { Component, OnInit, OnDestroy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Subject, takeUntil } from 'rxjs';
import { PublicService, TicketDetails, PublicEvent } from '../../../services/public.service';
import { IconComponent } from '../../../components/shared/icon/icon.component';
import { AudienceAuthService, AudienceUser } from '../../../services/audience-auth.service';
import { environment } from '../../../../environments/environment';


@Component({
    selector: 'app-ticket-success',
    imports: [CommonModule, IconComponent],
    templateUrl: './ticket-success.component.html',
    styleUrls: ['./ticket-success.component.scss']
})
export class TicketSuccessComponent implements OnInit, OnDestroy {
  private destroy$ = new Subject<void>();
  private popupMessageHandler: ((e: MessageEvent) => void) | null = null;
  private popup: Window | null = null;
  private popupPoll: ReturnType<typeof setInterval> | null = null;
  
  isLoading = true;
  isSuccess = false;
  isError = false;
  isDownloading = false;
  downloadError = false;
  ticketDetails: TicketDetails | null = null;
  event: Partial<PublicEvent> | null = null;
  ticketLinked = false;
  ticketingAppUrl = environment.ticketingAppUrl;
  recommendations: Array<{ id: number; title: string; date_and_time: string; venue: string; poster_url?: string | null; buy_shortlink?: string | null; tags: { id: number; name: string }[]; brand: { id: number; name: string } }> = [];

  constructor(
    private publicService: PublicService,
    public audienceAuthService: AudienceAuthService
  ) {}

  ngOnInit() {
    // Load ticket details from cookie (no route params needed)
    this.loadTicketFromCookie();

    // Handle Google OAuth code returned directly to this page (popup redirected the opener here).
    const params = new URLSearchParams(window.location.search);
    const audienceCode = params.get('audience_code');
    if (audienceCode) {
      const url = new URL(window.location.href);
      url.searchParams.delete('audience_code');
      window.history.replaceState(null, '', url.toString());
      this.audienceAuthService.exchangeGoogleCode(audienceCode)
        .pipe(takeUntil(this.destroy$))
        .subscribe({ next: (res) => this.onAudienceLoggedIn(res.user), error: () => {} });
    }

    // Handle fragment fallback (connect page without opener redirected here with auth in hash).
    const authResult = this.audienceAuthService.consumeAuthFragment();
    if (authResult) {
      this.onAudienceLoggedIn(authResult.user);
    } else if (this.audienceAuthService.isLoggedIn()) {
      // Auto-claim if audience user is already logged in
      this.claimTicket();
    }
  }

  onAudienceLoggedIn(user: AudienceUser): void {
    this.claimTicket();
  }

  claimTicket(): void {
    this.audienceAuthService.claimTicketsByEmail()
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: () => { this.ticketLinked = true; },
        error: () => { /* silent — ticket still purchased */ }
      });
  }

  openConnectPopup(): void {
    const connectUrl = `${environment.ticketingAppUrl}/connect?return_to=${encodeURIComponent(window.location.href)}`;
    this.popup = window.open(connectUrl, 'ys_connect', 'width=480,height=660,left=200,top=80');

    this.popupMessageHandler = (event: MessageEvent) => {
      if (event.origin !== new URL(environment.ticketingAppUrl).origin) return;
      if (event.data?.type !== 'ys_auth') return;
      this.cleanupPopup();
      this.audienceAuthService.storeSession(event.data.token, event.data.user);
      this.onAudienceLoggedIn(event.data.user);
    };
    window.addEventListener('message', this.popupMessageHandler);

    // COOP fallback: popup loads this page with auth in fragment, stores session, closes itself.
    this.popupPoll = setInterval(() => {
      if (this.popup?.closed) {
        this.cleanupPopup();
        if (this.audienceAuthService.isLoggedIn() && !this.ticketLinked) {
          this.claimTicket();
        }
      }
    }, 500);
  }

  private cleanupPopup(): void {
    if (this.popupMessageHandler) { window.removeEventListener('message', this.popupMessageHandler); }
    this.popupMessageHandler = null;
    if (this.popupPoll) { clearInterval(this.popupPoll); this.popupPoll = null; }
    this.popup = null;
  }

  ngOnDestroy() {
    this.destroy$.next();
    this.destroy$.complete();
    this.cleanupPopup();
  }

  loadTicketFromCookie() {
    this.publicService.getTicketFromCookie()
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (response) => {
          this.isLoading = false;
          if (response.success && response.ticket) {
            this.isSuccess = true;
            // Convert the ticket response to TicketDetails format
            this.ticketDetails = {
              ticket_code: response.ticket.ticket_code,
              name: response.ticket.name,
              number_of_entries: response.ticket.number_of_entries,
              status: response.ticket.status,
              event: {
                title: response.ticket.event?.title || '',
                date_and_time: response.ticket.event?.date_and_time || '',
                venue: response.ticket.event?.venue || ''
              }
            };
            // Store event data separately (only fields provided by backend or needed for display)
            if (response.ticket.event) {
              const eventId = response.ticket.event.id;
              if (eventId) {
                this.publicService.getEventRecommendations(eventId)
                  .pipe(takeUntil(this.destroy$))
                  .subscribe({ next: (r) => { this.recommendations = r.recommendations || []; }, error: () => {} });
              }
              this.event = {
                id: response.ticket.event.id,
                title: response.ticket.event.title,
                date_and_time: response.ticket.event.date_and_time,
                venue: response.ticket.event.venue,
                venue_address: response.ticket.event.venue_address,
                venue_maps_url: response.ticket.event.venue_maps_url,
                poster_url: response.ticket.event.poster_url,
                ticket_price: response.ticket.price_per_ticket,
                ticket_naming: response.ticket.ticketType?.name || 'Regular',
                buy_shortlink: response.ticket.event.buy_shortlink,
                days: response.ticket.event.days,
                brand: response.ticket.event.brand ? {
                  id: response.ticket.event.brand.id,
                  name: response.ticket.event.brand.name,
                  color: response.ticket.event.brand.color,
                  logo_url: response.ticket.event.brand.logo_url
                } : undefined
              };
            }
          } else {
            this.isSuccess = false;
            this.showError();
          }
        },
        error: (error) => {
          console.error('Error loading ticket from cookie:', error);
          this.isLoading = false;
          this.isSuccess = false;
          this.showError();
        }
      });
  }

  downloadPDF() {
    if (this.isDownloading) return; // Prevent multiple simultaneous downloads

    this.isDownloading = true;
    this.downloadError = false;

    this.publicService.downloadTicketPDF()
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (blob) => {
          this.isDownloading = false;

          // Sanitize ticket code for filename (match backend sanitization)
          const ticketCode = this.ticketDetails?.ticket_code || 'download';
          const sanitizedCode = ticketCode.replace(/[^A-Z0-9]/gi, '');

          // Create a blob URL and trigger download
          const url = window.URL.createObjectURL(blob);
          let link: HTMLAnchorElement | null = null;

          try {
            link = document.createElement('a');
            link.href = url;
            link.download = `ticket-${sanitizedCode}.pdf`;
            document.body.appendChild(link);
            link.click();
          } finally {
            // Always cleanup, even if download fails
            if (link) {
              try {
                document.body.removeChild(link);
              } catch (e) {
                // Element may not be in DOM if error occurred before appendChild
              }
            }
            window.URL.revokeObjectURL(url);
          }
        },
        error: (error) => {
          console.error('Error downloading PDF:', error);
          this.isDownloading = false;
          this.downloadError = true;
          // Error message is displayed inline via downloadError state
        }
      });
  }

  showError() {
    this.isLoading = false;
    this.isSuccess = false;
    this.isError = true;
  }

  formatRecDate(dateString: string): string {
    return new Date(dateString).toLocaleDateString('en-US', {
      weekday: 'short', month: 'short', day: 'numeric', timeZone: 'Asia/Manila'
    });
  }

  getRecUrl(rec: { id: number; buy_shortlink?: string | null }): string {
    return `${this.ticketingAppUrl}/events/${rec.id}`;
  }

  formatEventDate(dateString?: string): string {
    if (!dateString) return '';
    const date = new Date(dateString);
    return date.toLocaleDateString('en-US', { 
      year: 'numeric', 
      month: 'long', 
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  }

  checkEmail() {
    // Open default email client
    window.location.href = 'mailto:';
  }

  goToEventPage() {
    // Navigate back to event info or close window
    window.history.back();
  }

  contactSupport() {
    const eventTitle = this.event?.title || (this.ticketDetails?.event?.title) || 'Unknown Event';
    const subject = `Problem with my ticket to ${eventTitle}`;
    
    window.location.href = `mailto:support@melt-records.com?subject=${encodeURIComponent(subject)}`;
  }

  getGoogleCalendarUrl(): string {
    if (!this.event?.date_and_time) return '';
    const pad = (n: number) => n.toString().padStart(2, '0');
    const location = [this.event.venue, this.event.venue_address].filter(Boolean).join(', ');
    let dates: string;
    if (this.event.days && this.event.days.length > 1) {
      // All-day event spanning all days; Google Calendar all-day end date is exclusive
      const fmtDate = (iso: string) => {
        const d = new Date(iso);
        return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
      };
      const firstDay = this.event.days[0].date_and_time;
      const lastDay = this.event.days[this.event.days.length - 1].date_and_time;
      const endExclusive = new Date(lastDay);
      endExclusive.setDate(endExclusive.getDate() + 1);
      const endStr = `${endExclusive.getFullYear()}${pad(endExclusive.getMonth() + 1)}${pad(endExclusive.getDate())}`;
      dates = `${fmtDate(firstDay)}/${endStr}`;
    } else {
      const start = new Date(this.event.date_and_time);
      const end = new Date(start.getTime() + 3 * 60 * 60 * 1000);
      const fmt = (d: Date) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}T${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
      dates = `${fmt(start)}/${fmt(end)}`;
    }
    const params = new URLSearchParams({
      action: 'TEMPLATE',
      text: this.event.title || '',
      dates,
      location,
      details: `Event by ${this.event.brand?.name || 'the organizer'}`
    });
    return `https://calendar.google.com/calendar/render?${params.toString()}`;
  }

  shareOnFacebook() {
    if (!this.event?.buy_shortlink) return;
    
    const url = `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(this.event.buy_shortlink)}`;
    window.open(url, '_blank', 'width=600,height=400');
  }

  shareOnTwitter() {
    if (!this.event) return;

    const text = `Join me at ${this.event.title}! You can get your ticket here: ${this.event.buy_shortlink || ''}`;
    const url = `https://twitter.com/intent/tweet?text=${encodeURIComponent(text)}`;
    window.open(url, '_blank', 'width=600,height=400');
  }

  /**
   * Calculate contrasting text color (white or black) based on background color luminance
   */
  getContrastingColor(hexColor?: string): string {
    if (!hexColor) return '#ffffff';

    // Remove # if present
    const hex = hexColor.replace('#', '');

    // Convert to RGB
    const r = parseInt(hex.substring(0, 2), 16);
    const g = parseInt(hex.substring(2, 4), 16);
    const b = parseInt(hex.substring(4, 6), 16);

    // Calculate luminance using relative luminance formula
    const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;

    // Return white for dark backgrounds, black for light backgrounds
    return luminance > 0.5 ? '#000000' : '#ffffff';
  }
}