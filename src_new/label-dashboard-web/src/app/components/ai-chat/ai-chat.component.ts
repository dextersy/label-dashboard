import { Component, OnInit, OnDestroy, ViewChild, ElementRef, AfterViewChecked } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { Subscription } from 'rxjs';
import { Marked } from 'marked';
import { AiChatService, ChatMessage } from '../../services/ai-chat.service';
import { OnboardingService } from '../../services/onboarding.service';
import { AuthService } from '../../services/auth.service';
import { VinylSpinnerComponent } from '../shared/vinyl-spinner/vinyl-spinner.component';

const STORAGE_KEY_DISMISSED_UNTIL = 'ai_chat_dismissed_until';
const STORAGE_KEY_NEVER_AUTOSHOW = 'ai_chat_never_autoshow'; // + user ID. Kept after logout.

// No images or HTML: replies can quote user-entered data, and an image could send figures to another site
const markdown = new Marked({
  breaks: true,
  gfm: true,
  renderer: {
    html: ({ text }) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;'),
    image: ({ text }) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;')
  }
});

@Component({
  selector: 'app-ai-chat',
  standalone: true,
  imports: [CommonModule, FormsModule, VinylSpinnerComponent],
  templateUrl: './ai-chat.component.html',
  styleUrls: ['./ai-chat.component.scss']
})
export class AiChatComponent implements OnInit, OnDestroy, AfterViewChecked {
  /** Set again each time the chat is opened or changes size, so that it starts at the latest message */
  @ViewChild('messagesContainer') set messagesContainerRef(container: ElementRef | undefined) {
    this.messagesContainer = container;
    this.shouldScrollToBottom = true;
  }
  private messagesContainer?: ElementRef;
  @ViewChild('messageInput') messageInput!: ElementRef;

  /** 'closed' = FAB only, 'widget' = small panel, 'fullscreen' = overlay */
  private currentViewMode: 'closed' | 'widget' | 'fullscreen' = 'closed';
  get viewMode() { return this.currentViewMode; }
  set viewMode(mode: 'closed' | 'widget' | 'fullscreen') {
    this.currentViewMode = mode;
    this.chatService.isOpen = mode !== 'closed';
  }
  isLandingVisible = true;
  inputMessage = '';
  messages: ChatMessage[] = [];
  isStreaming = false;
  private subscriptions: Subscription[] = [];
  private shouldScrollToBottom = false;
  private hasAutoOpened = false;

  constructor(
    public chatService: AiChatService,
    private router: Router,
    private onboardingService: OnboardingService,
    private authService: AuthService
  ) {}

  get isOpen(): boolean {
    return this.viewMode !== 'closed';
  }

  private get neverAutoShowKey(): string {
    return `${STORAGE_KEY_NEVER_AUTOSHOW}_${this.authService.currentUserValue?.id}`;
  }

  get neverAutoShow(): boolean {
    return localStorage.getItem(this.neverAutoShowKey) === 'true';
  }

  get isFullscreen(): boolean {
    return this.viewMode === 'fullscreen';
  }

  /** Whether to show what the assistant is doing: before the reply starts, and when it looks something up halfway */
  isWorking(msg: ChatMessage): boolean {
    return this.isStreaming && msg === this.messages[this.messages.length - 1] && msg.role === 'assistant' && (!msg.content || !!msg.status);
  }

  /** Returns plain HTML so [innerHTML] sanitizes it: replies can quote user-entered data */
  renderMarkdown(content: string): string {
    return markdown.parse(content) as string;
  }

  ngOnInit(): void {
    this.subscriptions.push(
      this.chatService.messages$.subscribe(msgs => {
        this.messages = msgs;
        this.shouldScrollToBottom = true;
        if (msgs.length > 0) {
          this.isLandingVisible = false;
        }
      }),
      this.chatService.streaming$.subscribe(streaming => {
        this.isStreaming = streaming;
      })
    );

    // Listen for onboarding completion to auto-open chat
    this.subscriptions.push(
      this.onboardingService.showOnboarding$.subscribe(show => {
        if (!show && !this.hasAutoOpened) {
          // Onboarding just finished (or wasn't needed) — try auto-open
          this.tryAutoOpen();
        }
      })
    );

    // Also listen for login to handle cases where onboarding is already done
    this.subscriptions.push(
      this.authService.loginSuccess$.subscribe(() => {
        // Reset so we can auto-open after onboarding on this login
        this.hasAutoOpened = false;
      })
    );

    // Listen for navbar toggle
    this.subscriptions.push(
      this.chatService.toggle$.subscribe(() => {
        if (this.isOpen) {
          this.viewMode = 'closed';
        } else {
          this.openWidget();
        }
      })
    );

    // If onboarding is not currently showing, try auto-open immediately
    // (handles page refresh when already logged in and onboarding completed)
    this.tryAutoOpen();
  }

  ngAfterViewChecked(): void {
    if (this.shouldScrollToBottom) {
      this.scrollToBottom();
      this.shouldScrollToBottom = false;
    }
  }

  ngOnDestroy(): void {
    this.subscriptions.forEach(s => s.unsubscribe());
    this.chatService.isOpen = false;
  }

  private tryAutoOpen(): void {
    if (this.hasAutoOpened || this.isOpen) return;
    if (this.neverAutoShow) {
      this.hasAutoOpened = true;
      return;
    }

    // Check 24-hour cooldown
    const dismissedUntil = localStorage.getItem(STORAGE_KEY_DISMISSED_UNTIL);
    if (dismissedUntil && Date.now() < parseInt(dismissedUntil, 10)) {
      this.hasAutoOpened = true;
      return;
    }

    this.hasAutoOpened = true;

    // Brief delay so the user sees the dashboard before the overlay appears
    setTimeout(() => {
      if (this.viewMode === 'closed') {
        this.viewMode = 'fullscreen';
      }
    }, 2000);
  }

  /** FAB click — opens widget mode */
  openWidget(): void {
    this.viewMode = 'widget';
    if (!this.isLandingVisible) {
      setTimeout(() => this.focusInput(), 100);
    }
  }

  /** Minimize to FAB and set 24h cooldown */
  dismiss(): void {
    this.viewMode = 'closed';
    localStorage.setItem(STORAGE_KEY_DISMISSED_UNTIL, String(Date.now() + 24 * 60 * 60 * 1000));
  }

  /** Close fullscreen, go to widget */
  minimizeToWidget(): void {
    this.viewMode = 'widget';
    setTimeout(() => this.focusInput(), 100);
  }

  /** Expand widget to fullscreen */
  maximize(): void {
    this.viewMode = 'fullscreen';
    setTimeout(() => this.focusInput(), 100);
  }

  /** Close button on landing overlay */
  dismissLanding(): void {
    this.isLandingVisible = false;
    this.dismiss();
  }

  toggleNeverAutoShow(): void {
    if (this.neverAutoShow) {
      localStorage.removeItem(this.neverAutoShowKey);
    } else {
      localStorage.setItem(this.neverAutoShowKey, 'true');
    }
  }

  acceptNotice(): void {
    this.chatService.acceptNotice();
    this.shouldScrollToBottom = true;
    setTimeout(() => this.focusInput(), 100);
  }

  startChat(): void {
    this.isLandingVisible = false;
    setTimeout(() => this.focusInput(), 100);
  }

  async sendMessage(): Promise<void> {
    const msg = this.inputMessage.trim();
    if (!msg || this.isStreaming) return;

    this.inputMessage = '';
    await this.chatService.sendMessage(msg);
  }

  onKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      this.sendMessage();
    }
  }

  navigateTo(path: string): void {
    // Close the chat so the page is visible, and set the 24h cooldown. The conversation is kept.
    this.dismiss();
    this.router.navigateByUrl(path);
  }

  resetChat(): void {
    this.chatService.resetSession();
    this.isLandingVisible = true;
  }

  /** Minimize widget to FAB (no 24h cooldown — just hide) */
  minimizeWidget(): void {
    this.viewMode = 'closed';
  }

  private scrollToBottom(): void {
    try {
      if (this.messagesContainer) {
        this.messagesContainer.nativeElement.scrollTop = this.messagesContainer.nativeElement.scrollHeight;
      }
    } catch {}
  }

  private focusInput(): void {
    try {
      if (this.messageInput) {
        this.messageInput.nativeElement.focus();
      }
    } catch {}
  }
}
