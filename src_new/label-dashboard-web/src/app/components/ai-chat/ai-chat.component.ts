import { Component, OnInit, OnDestroy, ViewChild, ElementRef, AfterViewChecked } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { Subscription } from 'rxjs';
import { AiChatService, ChatMessage } from '../../services/ai-chat.service';
import { SupportChatService } from '../../services/support-chat.service';
import { OnboardingService } from '../../services/onboarding.service';
import { AuthService } from '../../services/auth.service';
import { BrandService } from '../../services/brand.service';
import { IconComponent } from '../shared/icon/icon.component';
import { VinylSpinnerComponent } from '../shared/vinyl-spinner/vinyl-spinner.component';
import { renderChatMarkdown } from '../../utils/chat-markdown';

const STORAGE_KEY_DISMISSED_UNTIL = 'ai_chat_dismissed_until';
const STORAGE_KEY_NEVER_AUTOSHOW = 'ai_chat_never_autoshow'; // + user ID. Kept after logout.

@Component({
  selector: 'app-ai-chat',
  standalone: true,
  imports: [CommonModule, FormsModule, IconComponent, VinylSpinnerComponent],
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
  private autoOpenTimer?: ReturnType<typeof setTimeout>;

  constructor(
    public chatService: AiChatService,
    private supportChatService: SupportChatService,
    public brandService: BrandService,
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

  renderMarkdown = renderChatMarkdown;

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

    // Auto-open only when no onboarding is showing or about to show. Emits the current state
    // right away, so this also covers a page refresh when onboarding is already done.
    this.subscriptions.push(
      this.onboardingService.onboardingActive$.subscribe(active => {
        if (active) {
          this.cancelAutoOpen();
        } else {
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
        this.supportChatService.close(); // it is in the same place
        if (this.isOpen) {
          this.viewMode = 'closed';
        } else {
          this.openWidget();
        }
      })
    );
  }

  ngAfterViewChecked(): void {
    if (this.shouldScrollToBottom) {
      this.scrollToBottom();
      this.shouldScrollToBottom = false;
    }
  }

  ngOnDestroy(): void {
    this.subscriptions.forEach(s => s.unsubscribe());
    this.cancelAutoOpen();
    this.chatService.isOpen = false;
  }

  private cancelAutoOpen(): void {
    clearTimeout(this.autoOpenTimer);
    this.autoOpenTimer = undefined;
  }

  private tryAutoOpen(): void {
    if (this.hasAutoOpened || this.autoOpenTimer || this.isOpen) return;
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

    // Brief delay so the user sees the dashboard before the overlay appears
    this.autoOpenTimer = setTimeout(() => {
      this.autoOpenTimer = undefined;
      this.hasAutoOpened = true;
      if (this.viewMode === 'closed' && !this.supportChatService.isOpen) {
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

  /** Switches to the support chat, which can pass on the latest question */
  openSupport(): void {
    this.viewMode = 'closed';
    const questions = this.messages.filter(m => m.role === 'user');
    this.supportChatService.open(questions[questions.length - 1]?.content);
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
