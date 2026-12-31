import { Component, ElementRef, HostListener, OnDestroy, OnInit, ViewChild } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { firstValueFrom, Subscription } from 'rxjs';
import { AuthService } from '../../services/auth.service';
import { AiChatService } from '../../services/ai-chat.service';
import { SupportChatService, SupportLogin } from '../../services/support-chat.service';
import { IconComponent } from '../shared/icon/icon.component';
import { VinylSpinnerComponent } from '../shared/vinyl-spinner/vinyl-spinner.component';

const LOAD_TIMEOUT_MS = 20 * 1000;

/**
 * Chat with a person, through Tawk.to. It runs in a frame (assets/support-chat.html), because a page can only
 * have one Tawk widget and public pages have another. The frame reloads if it is moved or removed, so after it
 * is started it stays where it is and is only hidden.
 */
@Component({
  selector: 'app-support-chat',
  standalone: true,
  imports: [CommonModule, FormsModule, IconComponent, VinylSpinnerComponent],
  templateUrl: './support-chat.component.html',
  styleUrls: ['./support-chat.component.scss']
})
export class SupportChatComponent implements OnInit, OnDestroy {
  @ViewChild('frame') frame?: ElementRef<HTMLIFrameElement>;

  isOpen = false;
  /** Nothing is sent to Tawk before the user starts the chat */
  state: 'intro' | 'loading' | 'ready' | 'failed' = 'intro';
  includeQuestion = true;

  private login?: SupportLogin;
  private timer?: ReturnType<typeof setTimeout>;
  private subscription = new Subscription();
  private userKey = '';

  constructor(
    public supportChatService: SupportChatService,
    public aiChatService: AiChatService,
    private authService: AuthService,
    private router: Router
  ) {}

  ngOnInit(): void {
    this.subscription.add(this.supportChatService.open$.subscribe(open => { this.isOpen = open; }));
    // Also emits when the same user's data is refreshed, which must not end their chat
    this.subscription.add(this.authService.currentUser.subscribe(user => {
      const key = `${user?.id}-${user?.brand_id}`;
      if (key === this.userKey) return;
      this.userKey = key;
      clearTimeout(this.timer);
      this.login = undefined;
      this.state = 'intro';
    }));
  }

  ngOnDestroy(): void {
    this.subscription.unsubscribe();
    clearTimeout(this.timer);
    this.userKey = '';
  }

  async start(): Promise<void> {
    this.state = 'loading';
    this.login = undefined;
    const userKey = this.userKey;
    try {
      const login = await firstValueFrom(this.supportChatService.getLogin());
      if (userKey !== this.userKey) return; // logged out in the meantime
      if (!login.login) throw new Error('Support chat is not set up');
      this.supportChatService.markUsed();
      this.login = login; // adds the frame, which then asks for it
      this.timer = setTimeout(() => this.fail(), LOAD_TIMEOUT_MS);
    } catch {
      if (userKey === this.userKey) this.fail();
    }
  }

  /** Whether the frame is on the page */
  get hasFrame(): boolean {
    return !!this.login && this.state !== 'failed';
  }

  @HostListener('window:message', ['$event'])
  onMessage(event: MessageEvent): void {
    const frame = this.frame?.nativeElement.contentWindow;
    if (!frame || event.source !== frame || event.origin !== location.origin) return;

    if (event.data?.type === 'support-chat-loaded') {
      const details: Record<string, string> = {
        label: this.login?.label || '',
        page: this.router.url.split(/[?#]/)[0],
      };
      if (this.includeQuestion) details['question'] = this.supportChatService.question;
      frame.postMessage({ type: 'support-chat-start', login: this.login?.login, details }, location.origin);
    } else if (event.data?.type === 'support-chat-ready') {
      clearTimeout(this.timer);
      this.state = 'ready';
    } else if (event.data?.type === 'support-chat-reply') {
      this.supportChatService.onReply();
    } else if (event.data?.type === 'support-chat-failed') {
      this.fail();
    }
  }

  private fail(): void {
    clearTimeout(this.timer);
    this.state = 'failed';
  }

  close(): void {
    this.supportChatService.close();
  }

  /** Closes this and opens the AI chat in its place */
  backToAiChat(): void {
    this.aiChatService.toggleChat();
  }
}
