import { Component, OnInit, signal, computed } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { Title, Meta } from '@angular/platform-browser';
import { EventsService } from '../../services/events.service';
import { AudienceHeaderComponent } from '../../components/audience-header/audience-header.component';
import { ShareModalComponent } from '../../components/share-modal/share-modal.component';

interface TagEvent {
  id: number;
  title: string;
  date_and_time: string;
  venue?: string;
  poster_url?: string;
  ticket_price: number;
  ticket_price_display: string;
  ticket_naming?: string;
  buy_shortlink?: string;
  is_closed: boolean;
  tickets_sold?: number;
  brand_name?: string;
  brand_id?: number;
  event_type?: string | null;
  tags?: { id: number; name: string }[];
  ticketing_enabled?: boolean;
  external_ticket_link?: string | null;
  like_count?: number;
  days?: { id: number; date_and_time: string; label?: string | null }[];
}

const PAST_PER_PAGE = 12;

@Component({
  selector: 'app-tag-events',
  standalone: true,
  imports: [CommonModule, RouterLink, AudienceHeaderComponent, ShareModalComponent],
  template: `
    <app-audience-header></app-audience-header>

    <section class="bg-black min-h-screen">
      <!-- Tag header -->
      <div class="border-b-2 border-white/15 py-12 px-4 sm:px-6">
        <div class="max-w-5xl mx-auto">
          <a routerLink="/" class="text-xs font-mono text-white/30 hover:text-white/60 uppercase tracking-widest transition-colors mb-6 inline-block">← back to all shows</a>
          @if (loading() && !tag()) {
            <div class="animate-pulse">
              <div class="h-6 w-32 bg-white/10 rounded mb-3"></div>
              <div class="h-10 w-64 bg-white/10 rounded"></div>
            </div>
          } @else if (tag()) {
            <p class="text-xs font-mono text-yellow-400 uppercase tracking-[0.25em] mb-2">— tag —</p>
            <h1 class="text-4xl sm:text-5xl font-black text-white uppercase tracking-tight"><span class="text-white/30">#</span>{{ tag()!.name }}</h1>
            <p class="text-sm font-mono text-white/30 mt-3">
              {{ upcoming().length }} upcoming · {{ pastTotal() }} past
            </p>
          } @else if (notFound()) {
            <p class="text-white/40 font-mono">Tag not found.</p>
          }
        </div>
      </div>

      <div class="py-14 px-4 sm:px-6">
        <div class="max-w-5xl mx-auto">

          @if (loading() && !tag()) {
            <div class="flex items-center justify-center py-24">
              <p class="text-sm font-mono text-white/30 uppercase tracking-widest animate-pulse">loading...</p>
            </div>
          } @else if (notFound()) {
            <div class="py-24 border-2 border-dashed border-white/10 text-center">
              <p class="text-white/30 text-sm font-mono">this tag doesn't exist.</p>
            </div>
          } @else {

            <!-- Upcoming -->
            <div class="mb-14">
              <div class="mb-8 flex items-baseline gap-4">
                <h2 class="text-xl font-black text-white uppercase tracking-widest">Upcoming</h2>
              </div>
              @if (upcoming().length > 0) {
                <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
                  @for (event of upcoming(); track event.id) {
                    <ng-container *ngTemplateOutlet="eventCard; context: { $implicit: event }"></ng-container>
                  }
                </div>
              } @else {
                <div class="py-16 border-2 border-dashed border-white/10 text-center">
                  <p class="text-white/30 text-sm font-mono">no upcoming shows with this tag.</p>
                </div>
              }
            </div>

            <!-- Past -->
            <div id="past-section">
              <div class="mb-8 flex items-baseline gap-4">
                <h2 class="text-xl font-black text-white uppercase tracking-widest">Past</h2>
                <span class="text-xs font-mono text-white/30 uppercase tracking-widest">/ already happened</span>
              </div>

              @if (pastLoading()) {
                <div class="flex items-center justify-center py-16">
                  <p class="text-sm font-mono text-white/30 uppercase tracking-widest animate-pulse">loading...</p>
                </div>
              } @else if (past().length === 0) {
                <div class="py-16 border-2 border-dashed border-white/10 text-center">
                  <p class="text-white/30 text-sm font-mono">no past shows with this tag.</p>
                </div>
              } @else {
                <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5 opacity-70">
                  @for (event of past(); track event.id) {
                    <ng-container *ngTemplateOutlet="eventCard; context: { $implicit: event }"></ng-container>
                  }
                </div>

                <!-- Pagination -->
                @if (totalPastPages() > 1) {
                  <div class="mt-10 flex items-center justify-center gap-2">
                    <button
                      (click)="goToPastPage(pastPage() - 1)"
                      [disabled]="pastPage() === 1"
                      class="px-3 py-1.5 text-xs font-mono uppercase tracking-wider border transition-colors disabled:opacity-20 disabled:cursor-not-allowed border-white/20 text-white/50 hover:border-white/50 hover:text-white">
                      ← prev
                    </button>

                    @for (page of pageNumbers(); track page) {
                      @if (page === -1) {
                        <span class="px-1 text-white/20 font-mono text-xs">…</span>
                      } @else {
                        <button
                          (click)="goToPastPage(page)"
                          class="w-9 h-9 text-xs font-mono border transition-colors"
                          [class]="page === pastPage() ? 'bg-yellow-400 text-black border-yellow-400 font-bold' : 'border-white/20 text-white/50 hover:border-white/50 hover:text-white'">
                          {{ page }}
                        </button>
                      }
                    }

                    <button
                      (click)="goToPastPage(pastPage() + 1)"
                      [disabled]="pastPage() === totalPastPages()"
                      class="px-3 py-1.5 text-xs font-mono uppercase tracking-wider border transition-colors disabled:opacity-20 disabled:cursor-not-allowed border-white/20 text-white/50 hover:border-white/50 hover:text-white">
                      next →
                    </button>
                  </div>
                  <p class="text-center text-xs font-mono text-white/20 mt-3">
                    page {{ pastPage() }} of {{ totalPastPages() }} · {{ pastTotal() }} total
                  </p>
                }
              }
            </div>

          }

        </div>
      </div>
    </section>

    <!-- Footer -->
    <footer class="bg-black border-t-2 border-white/15 py-6 px-4 sm:px-6">
      <div class="max-w-5xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-4">
        <img src="/assets/logo-dark-bg.png" alt="Your Scene" class="h-4 opacity-30">
        <div class="flex items-center gap-6 text-xs font-mono text-white/25">
          <a routerLink="/app/login" class="hover:text-white/60 uppercase tracking-wider transition-colors">organizer login</a>
          <a routerLink="/app/login" [queryParams]="{ mode: 'organizer' }" class="hover:text-white/60 uppercase tracking-wider transition-colors">list a show</a>
        </div>
      </div>
    </footer>

    <!-- Event card template -->
    <ng-template #eventCard let-event>
      <div class="group bg-black hover:bg-zinc-950 transition-colors border border-white/10 flex flex-col">
        <!-- Poster -->
        @if (event.poster_url) {
          <a [routerLink]="['/events', event.id]" class="block aspect-[4/3] overflow-hidden bg-zinc-900">
            <img [src]="event.poster_url" [alt]="event.title"
              class="w-full h-full object-cover group-hover:opacity-90 transition-opacity duration-300">
          </a>
        } @else {
          <a [routerLink]="['/events', event.id]" class="block aspect-[4/3] bg-zinc-950 flex items-center justify-center border-b border-white/5"
            style="background-image: repeating-linear-gradient(45deg, rgba(255,255,255,0.02) 0, rgba(255,255,255,0.02) 1px, transparent 0, transparent 50%); background-size: 8px 8px;">
            <span class="text-white/10 font-black text-4xl uppercase tracking-widest">GIG</span>
          </a>
        }

        <!-- Info -->
        <div class="p-4 flex flex-col flex-1">
          @if (event.brand_name) {
            <p class="font-mono text-white/35 text-xs mb-1.5 uppercase tracking-wider truncate">
              @if (event.brand_id) {
                <a [routerLink]="['/organizers', event.brand_id]" class="hover:text-yellow-400/70 transition-colors">{{ event.brand_name }}</a>
              } @else {
                {{ event.brand_name }}
              }
            </p>
          }
          <a [routerLink]="['/events', event.id]">
            <h3 class="font-black text-white text-base leading-snug line-clamp-2 mb-3 uppercase hover:text-yellow-400 transition-colors">{{ event.title }}</h3>
          </a>

          <!-- Date -->
          <p class="font-mono text-yellow-400/80 text-xs mb-1 uppercase tracking-wide">
            {{ event.date_and_time | date:'EEE MMM d · h:mm a' }}
          </p>

          <!-- Venue -->
          @if (event.venue) {
            <p class="font-mono text-white/35 text-xs mb-2 truncate">{{ event.venue }}</p>
          } @else {
            <div class="mb-2"></div>
          }

          <!-- Event type + tags -->
          @if (event.event_type || (event.tags && event.tags.length > 0)) {
            <div class="flex flex-wrap gap-1.5 mb-3">
              @if (event.event_type) {
                <span class="px-2 py-0.5 text-xs font-mono text-yellow-400/80 border border-yellow-400/30 uppercase tracking-wide">{{ event.event_type.replace('_', ' ') }}</span>
              }
              @for (t of (event.tags || []); track t.id) {
                <a [routerLink]="['/tag', toSlug(t.name)]"
                  class="px-2 py-0.5 text-xs font-mono border transition-colors"
                  [class]="tag() && t.id === tag()!.id ? 'text-yellow-400/80 border-yellow-400/40' : 'text-white/40 border-white/15 hover:text-white/70 hover:border-white/30'">
                  {{ t.name }}
                </a>
              }
            </div>
          }

          <!-- Ticket CTA -->
          <div class="flex items-center justify-between mb-3">
            @if (event.external_ticket_link && !event.is_closed) {
              <a [href]="event.external_ticket_link" target="_blank" rel="noopener"
                class="inline-flex flex-col px-3 py-1.5 bg-yellow-400 hover:bg-yellow-300 text-black transition-colors">
                <span class="text-xs font-bold uppercase tracking-wider leading-tight">Get Tickets →</span>
              </a>
            } @else if (event.buy_shortlink && !event.is_closed && event.ticketing_enabled !== false) {
              <a [href]="event.buy_shortlink" target="_blank" rel="noopener"
                class="inline-flex flex-col px-3 py-1.5 bg-yellow-400 hover:bg-yellow-300 text-black transition-colors">
                <span class="text-xs font-bold uppercase tracking-wider leading-tight">Get Tickets →</span>
                <span class="text-[10px] font-mono leading-tight opacity-70">{{ event.ticket_price === 0 ? 'FREE' : event.ticket_price_display }}</span>
              </a>
            } @else if (event.is_closed) {
              <span class="text-xs text-white/20 font-mono uppercase">closed</span>
            } @else {
              <a [routerLink]="['/events', event.id]"
                class="inline-flex flex-col px-3 py-1.5 border border-white/20 hover:border-white/50 text-white/50 hover:text-white transition-colors">
                <span class="text-xs font-bold uppercase tracking-wider leading-tight">View →</span>
                <span class="text-[10px] font-mono leading-tight opacity-70">{{ event.ticket_price_display }}</span>
              </a>
            }
            @if (event.tickets_sold && event.tickets_sold > 0) {
              <div class="inline-flex items-center gap-1.5 px-2 py-1 bg-white/5 border border-white/10">
                <svg class="w-3.5 h-3.5 text-yellow-400/80 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z"/>
                </svg>
                <span class="font-mono text-xs text-white/70"><span class="text-white font-bold">{{ event.tickets_sold }}</span> attending</span>
              </div>
            }
          </div>

          <!-- Share action -->
          <div class="flex items-center gap-3 pt-3 mt-auto border-t border-white/10">
            <button (click)="openShare($event, event)" title="Share"
              class="inline-flex items-center gap-1.5 text-white/30 hover:text-white/70 text-xs font-mono uppercase tracking-wider transition-colors">
              <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8.684 13.342C8.886 12.938 9 12.482 9 12c0-.482-.114-.938-.316-1.342m0 2.684a3 3 0 110-2.684m0 2.684l6.632 3.316m-6.632-6l6.632-3.316m0 0a3 3 0 105.367-2.684 3 3 0 00-5.367 2.684zm0 9.316a3 3 0 105.368 2.684 3 3 0 00-5.368-2.684z"/>
              </svg>
              Share
            </button>
          </div>
        </div>
      </div>
    </ng-template>

    <!-- Share modal -->
    @if (shareModal()) {
      <app-share-modal
        [url]="shareModal()!.url"
        [title]="shareModal()!.title"
        (close)="shareModal.set(null)">
      </app-share-modal>
    }
  `
})
export class TagEventsComponent implements OnInit {
  loading = signal(true);
  pastLoading = signal(false);
  notFound = signal(false);
  tag = signal<{ id: number; name: string; slug: string } | null>(null);
  upcoming = signal<TagEvent[]>([]);
  past = signal<TagEvent[]>([]);
  pastTotal = signal(0);
  pastPage = signal(1);
  shareModal = signal<{ url: string; title: string } | null>(null);

  private tagSlug = '';

  totalPastPages = computed(() => Math.ceil(this.pastTotal() / PAST_PER_PAGE));

  pageNumbers = computed(() => {
    const total = this.totalPastPages();
    const current = this.pastPage();
    if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
    const pages: number[] = [];
    const addPage = (p: number) => { if (!pages.includes(p)) pages.push(p); };
    addPage(1);
    if (current > 3) pages.push(-1);
    for (let p = Math.max(2, current - 1); p <= Math.min(total - 1, current + 1); p++) addPage(p);
    if (current < total - 2) pages.push(-1);
    addPage(total);
    return pages;
  });

  constructor(
    private route: ActivatedRoute,
    private eventsService: EventsService,
    private titleService: Title,
    private metaService: Meta
  ) {}

  ngOnInit(): void {
    this.tagSlug = this.route.snapshot.paramMap.get('slug') || '';
    this.loadPage(1, true);
  }

  private loadPage(page: number, initial: boolean): void {
    if (initial) {
      this.loading.set(true);
    } else {
      this.pastLoading.set(true);
    }

    this.eventsService.getEventsByTag(this.tagSlug, page, PAST_PER_PAGE).subscribe({
      next: (res) => {
        this.tag.set(res.tag);
        if (initial) this.upcoming.set(res.upcoming);
        this.past.set(res.past);
        this.pastTotal.set(res.past_total);
        this.pastPage.set(res.past_page);
        this.loading.set(false);
        this.pastLoading.set(false);
        const pageTitle = `${res.tag.name} Shows – Your Scene`;
        this.titleService.setTitle(pageTitle);
        this.metaService.updateTag({ name: 'description', content: `Browse ${res.tag.name} shows and events on Your Scene.` });
        this.metaService.updateTag({ property: 'og:title', content: pageTitle });
      },
      error: (err) => {
        this.loading.set(false);
        this.pastLoading.set(false);
        if (err.status === 404) this.notFound.set(true);
      }
    });
  }

  goToPastPage(page: number): void {
    if (page < 1 || page > this.totalPastPages() || page === this.pastPage()) return;
    this.loadPage(page, false);
    // Scroll to past section
    setTimeout(() => {
      document.getElementById('past-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 50);
  }

  toSlug(name: string): string {
    return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  }

  openShare(event: MouseEvent, ev: TagEvent): void {
    event.preventDefault();
    event.stopPropagation();
    this.shareModal.set({ url: `${window.location.origin}/events/${ev.id}`, title: ev.title });
  }
}
