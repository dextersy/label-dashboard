import { Component, OnInit, OnDestroy, ViewChild, ElementRef, AfterViewChecked } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { Subscription } from 'rxjs';
import { marked } from 'marked';
import { AiChatService, ChatMessage } from '../../services/ai-chat.service';
import { VinylSpinnerComponent } from '../shared/vinyl-spinner/vinyl-spinner.component';

@Component({
  selector: 'app-ai-chat',
  standalone: true,
  imports: [CommonModule, FormsModule, VinylSpinnerComponent],
  templateUrl: './ai-chat.component.html',
  styleUrls: ['./ai-chat.component.scss']
})
export class AiChatComponent implements OnInit, OnDestroy, AfterViewChecked {
  @ViewChild('messagesContainer') messagesContainer!: ElementRef;
  @ViewChild('messageInput') messageInput!: ElementRef;

  isOpen = false;
  isLandingVisible = true; // Show the landing prompt on first load
  inputMessage = '';
  messages: ChatMessage[] = [];
  isStreaming = false;
  private subscriptions: Subscription[] = [];
  private shouldScrollToBottom = false;

  constructor(
    public chatService: AiChatService,
    private router: Router,
    private sanitizer: DomSanitizer
  ) {
    // Configure marked for inline-friendly output
    marked.setOptions({
      breaks: true,
      gfm: true
    });
  }

  renderMarkdown(content: string): SafeHtml {
    const html = marked.parse(content) as string;
    return this.sanitizer.bypassSecurityTrustHtml(html);
  }

  ngOnInit(): void {
    this.subscriptions.push(
      this.chatService.messages$.subscribe(msgs => {
        this.messages = msgs;
        this.shouldScrollToBottom = true;
        // If there are existing messages, we're resuming — skip the landing
        if (msgs.length > 0) {
          this.isLandingVisible = false;
        }
      }),
      this.chatService.streaming$.subscribe(streaming => {
        this.isStreaming = streaming;
      })
    );

    // Check if chat was previously dismissed this session
    const dismissed = sessionStorage.getItem('ai_chat_dismissed');
    if (dismissed) {
      this.isLandingVisible = false;
    }

    // Auto-open landing on first visit after login if no messages
    if (this.messages.length === 0 && !dismissed) {
      this.isOpen = true;
      this.isLandingVisible = true;
    }
  }

  ngAfterViewChecked(): void {
    if (this.shouldScrollToBottom) {
      this.scrollToBottom();
      this.shouldScrollToBottom = false;
    }
  }

  ngOnDestroy(): void {
    this.subscriptions.forEach(s => s.unsubscribe());
  }

  toggleChat(): void {
    this.isOpen = !this.isOpen;
    if (this.isOpen && !this.isLandingVisible) {
      setTimeout(() => this.focusInput(), 100);
    }
  }

  dismissLanding(): void {
    this.isLandingVisible = false;
    this.isOpen = false;
    sessionStorage.setItem('ai_chat_dismissed', 'true');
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
    this.router.navigateByUrl(path);
    this.isOpen = false;
  }

  async resetChat(): Promise<void> {
    await this.chatService.resetSession();
    this.isLandingVisible = true;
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
