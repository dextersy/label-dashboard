import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { BehaviorSubject, Observable, Subject } from 'rxjs';
import { Router } from '@angular/router';
import { ArtistStateService } from './artist-state.service';
import { AuthService } from './auth.service';
import { SupportChatService } from './support-chat.service';
import { EventService } from './event.service';
import { environment } from '../../environments/environment';

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: Date;
  navigatePath?: string; // If the assistant suggests navigation
  support?: boolean; // Offer the support chat: suggested by the assistant, or it couldn't answer
  status?: string; // What the assistant is doing at the moment, e.g. "Checking earnings"
}

export interface AiChatLogEntry {
  id: string;
  logged_on: string; // only the day
  question: string;
  answer: string;
}

// Temporary toggle: AI chat is only for admins of these brands. The API enforces the same check in aiChatController.ts.
const AI_CHAT_BRAND_IDS = [1, 25];

// Raise this when the notice about the log changes, so that users are asked again. Same as in the API's aiChatLog.ts.
const NOTICE_VERSION = 2;

@Injectable({
  providedIn: 'root'
})
export class AiChatService {
  private chatUrl = `${environment.apiUrl}/ai-chat`;
  private sessionId: string | null = null;

  /** Set by the chat, so the navbar button only twinkles while it is closed */
  isOpen = false;

  /** Emits when the navbar button is clicked to toggle the chat */
  private toggleSubject = new Subject<void>();
  public toggle$ = this.toggleSubject.asObservable();

  get isEnabled(): boolean {
    const user = this.authService.currentUserValue;
    return !!user?.is_admin && AI_CHAT_BRAND_IDS.includes(user.brand_id);
  }

  /** Superadmins only. The log of the brand they are logged in to. */
  getLog(): Observable<{ entries: AiChatLogEntry[]; limit: number }> {
    return this.http.get<{ entries: AiChatLogEntry[]; limit: number }>(`${this.chatUrl}/log`);
  }

  /** Whether this user accepted that questions and answers are logged. Kept after logout. */
  private get noticeKey(): string {
    return `ai_chat_notice_accepted_${this.authService.currentUserValue?.id}`;
  }

  get noticeAccepted(): boolean {
    return localStorage.getItem(this.noticeKey) === String(NOTICE_VERSION);
  }

  acceptNotice(): void {
    localStorage.setItem(this.noticeKey, String(NOTICE_VERSION));
  }

  /** For links to Ask Spindly on a page */
  openChat(): void {
    if (!this.isOpen && !this.supportChatService.isOpen) this.toggleChat();
  }

  /** Opens or closes Ask Spindly, or shows a new reply from support. Users without the AI chat go straight to a person. */
  toggleChat(): void {
    if (this.supportChatService.hasReply) {
      if (this.isOpen) this.toggleSubject.next(); // closes the AI chat, which is in the same place
      this.supportChatService.open();
    } else if (this.isEnabled) this.toggleSubject.next();
    else if (this.supportChatService.isOpen) this.supportChatService.close();
    else this.supportChatService.open();
  }

  private messagesSubject = new BehaviorSubject<ChatMessage[]>([]);
  messages$ = this.messagesSubject.asObservable();

  private streamingSubject = new BehaviorSubject<boolean>(false);
  streaming$ = this.streamingSubject.asObservable();

  private lastToken: string | null = null;
  private abort: AbortController | null = null;

  constructor(
    private http: HttpClient,
    private authService: AuthService,
    private router: Router,
    private artistStateService: ArtistStateService,
    private eventService: EventService,
    private supportChatService: SupportChatService
  ) {
    // Clear chat session when user logs out or changes
    this.authService.currentUser.subscribe(user => {
      if (!user) {
        // User logged out — clear session to prevent token leaking across users
        this.clearOnLogout();
      }
    });

    // Restore session from sessionStorage (persists across page refresh, not across logins)
    this.sessionId = sessionStorage.getItem('ai_chat_session_id');
    this.lastToken = this.authService.getToken();
    const savedMessages = sessionStorage.getItem('ai_chat_messages');
    if (savedMessages) {
      try {
        const parsed = JSON.parse(savedMessages);
        this.messagesSubject.next(parsed.map((m: any) => ({ ...m, timestamp: new Date(m.timestamp) })));
      } catch {}
    }
  }

  private saveMessages(): void {
    sessionStorage.setItem('ai_chat_messages', JSON.stringify(this.messagesSubject.value));
    if (this.sessionId) {
      sessionStorage.setItem('ai_chat_session_id', this.sessionId);
    }
  }

  /** What the user has open, so that "this artist" or "this event" works. Only what the page is about. */
  private getContext(): { page: string; artistId?: number; eventId?: number } {
    const page = this.router.url.split(/[?#]/)[0];
    const context: { page: string; artistId?: number; eventId?: number } = { page };
    if (page.startsWith('/campaigns/events')) {
      context.eventId = this.eventService.getSelectedEvent()?.id;
    } else if (/^\/(dashboard|artist|team|music|financial)/.test(page)) {
      context.artistId = this.artistStateService.getSelectedArtist()?.id;
    }
    return context;
  }

  async sendMessage(content: string): Promise<void> {
    if (this.streamingSubject.value) return; // Already processing
    if (!this.noticeAccepted) return;

    const token = this.authService.getToken();
    if (!token) return;
    this.lastToken = token;

    const userMsg: ChatMessage = { id: this.generateId(), role: 'user', content, timestamp: new Date() };
    // Filled in as the reply arrives
    const reply: ChatMessage = { id: this.generateId(), role: 'assistant', content: '', timestamp: new Date() };
    this.messagesSubject.next([...this.messagesSubject.value, userMsg]);
    this.saveMessages();
    this.messagesSubject.next([...this.messagesSubject.value, reply]);
    this.streamingSubject.next(true);

    const abort = new AbortController();
    this.abort = abort;
    try {
      const response = await fetch(this.chatUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ message: content, sessionId: this.sessionId, context: this.getContext(), noticeVersion: NOTICE_VERSION }),
        signal: abort.signal
      });

      if (!response.ok || !response.body) {
        const err = await response.json().catch(() => null);
        reply.content = err?.error || 'Sorry, something went wrong. Please try again.';
        reply.support = true;
        return;
      }
      this.sessionId = response.headers.get('X-Session-Id') || this.sessionId;

      let finished = false;
      await this.readEvents(response.body, event => {
        if (abort.signal.aborted) return;
        if (event.type === 'text') {
          reply.content += event.content;
          delete reply.status;
        } else if (event.type === 'status') reply.status = event.content;
        else if (event.type === 'navigate') reply.navigatePath = event.path;
        else if (event.type === 'support') reply.support = true;
        else if (event.type === 'error') {
          reply.content += (reply.content ? '\n\n' : '') + event.content;
          reply.support = true;
        }
        else if (event.type === 'done') finished = true;
        this.updateLastAssistantMessage(reply);
      });
      if (!finished) {
        reply.content += (reply.content ? '\n\n' : '') + 'Sorry, the connection was lost. Please try again.';
        reply.support = true;
      }
    } catch {
      if (abort.signal.aborted) return;
      reply.content += (reply.content ? '\n\n' : '') + 'Sorry, I could not connect to the assistant. Please try again later.';
      reply.support = true;
    } finally {
      // After a reset, the messages are gone and another reply may be on its way
      if (!abort.signal.aborted) {
        delete reply.status;
        this.updateLastAssistantMessage(reply);
        this.streamingSubject.next(false);
        this.saveMessages();
      }
    }
  }

  /** Reads server-sent events. Network chunks can end in the middle of one, so keep the rest for the next chunk. */
  private async readEvents(body: ReadableStream<Uint8Array>, onEvent: (event: any) => void): Promise<void> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      const events = buffer.split('\n\n');
      buffer = events.pop() || '';
      for (const event of events) {
        if (event.startsWith('data: ')) onEvent(JSON.parse(event.substring(6)));
      }
    }
  }

  private updateLastAssistantMessage(msg: ChatMessage): void {
    const messages = [...this.messagesSubject.value];
    messages[messages.length - 1] = { ...msg };
    this.messagesSubject.next(messages);
  }

  resetSession(): void {
    this.abort?.abort();
    if (this.sessionId && this.lastToken) {
      // On logout the token is already cleared, so use the one the chat was started with
      fetch(`${this.chatUrl}/reset`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${this.lastToken}` },
        body: JSON.stringify({ sessionId: this.sessionId })
      }).catch(() => {});
    }
    this.sessionId = null;
    this.lastToken = null;
    this.messagesSubject.next([]);
    this.streamingSubject.next(false);
    sessionStorage.removeItem('ai_chat_session_id');
    sessionStorage.removeItem('ai_chat_messages');
  }

  clearOnLogout(): void {
    this.resetSession();
  }

  private generateId(): string {
    return Math.random().toString(36).substring(2, 11);
  }
}
