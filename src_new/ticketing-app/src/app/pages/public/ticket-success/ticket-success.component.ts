import { Component, OnInit, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { RouterModule } from '@angular/router';
import { environment } from '../../../../environments/environment';

interface TicketInfo {
  ticket_code: string;
  name: string;
  number_of_entries: number;
  status: string;
  ticket_type?: { name: string } | null;
  event: {
    id: number;
    title: string;
    date_and_time: string;
    venue: string;
    venue_address?: string;
    poster_url?: string;
  };
  brand?: { brand_name?: string; brand_color?: string };
}

interface RecommendedEvent {
  id: number;
  title: string;
  date_and_time: string;
  venue: string;
  poster_url?: string | null;
  buy_shortlink?: string | null;
  external_ticket_link?: string | null;
  tags: { id: number; name: string }[];
  brand: { id: number; name: string };
}

@Component({
  selector: 'app-ticket-success',
  standalone: true,
  imports: [CommonModule, RouterModule],
  templateUrl: './ticket-success.component.html',
})
export class TicketSuccessComponent implements OnInit {
  ticket = signal<TicketInfo | null>(null);
  recommendations = signal<RecommendedEvent[]>([]);
  loading = signal(true);
  error = signal<string | null>(null);

  constructor(private http: HttpClient) {}

  ngOnInit(): void {
    this.http.post<any>(`${environment.apiUrl}/public/tickets/details`, {}, { withCredentials: true })
      .subscribe({
        next: (res) => {
          this.ticket.set(res.ticket || res);
          this.loading.set(false);
          const eventId = res.ticket?.event?.id || res.event?.id;
          if (eventId) {
            this.loadRecommendations(eventId);
          }
        },
        error: () => {
          this.error.set('Could not load your ticket. Please check your email for confirmation.');
          this.loading.set(false);
        }
      });
  }

  private loadRecommendations(eventId: number): void {
    this.http.get<{ recommendations: RecommendedEvent[] }>(
      `${environment.apiUrl}/public/events/${eventId}/recommendations`
    ).subscribe({
      next: (res) => this.recommendations.set(res.recommendations || []),
      error: () => {} // silent fail
    });
  }

  getEventUrl(event: RecommendedEvent): string {
    return `/events/${event.id}`;
  }

  formatDate(d: string): string {
    return new Date(d).toLocaleDateString('en-US', {
      weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: 'Asia/Manila'
    });
  }

  formatTime(d: string): string {
    return new Date(d).toLocaleTimeString('en-US', {
      hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Manila'
    });
  }

  formatRecDate(d: string): string {
    return new Date(d).toLocaleDateString('en-US', {
      weekday: 'short', month: 'short', day: 'numeric', timeZone: 'Asia/Manila'
    });
  }
}
