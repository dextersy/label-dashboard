import { Injectable } from '@angular/core';
import { BehaviorSubject, Subject } from 'rxjs';
import { AuthService } from './auth.service';
import { environment } from '../../environments/environment';

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: Date;
  navigatePath?: string; // If the assistant suggests navigation
}

// Temporary toggle: AI chat is only for admins of this brand. The same check is in ai-chat-service.
const AI_CHAT_BRAND_ID = 1;

@Injectable({
  providedIn: 'root'
})
export class AiChatService {
  private chatUrl = environment.aiChatUrl || 'http://localhost:4000';
  private sessionId: string | null = null;

  /** Emits when the navbar button is clicked to toggle the chat */
  private toggleSubject = new Subject<void>();
  public toggle$ = this.toggleSubject.asObservable();

  get isEnabled(): boolean {
    const user = this.authService.currentUserValue;
    return !!user?.is_admin && user.brand_id === AI_CHAT_BRAND_ID;
  }

  toggleChat(): void {
    this.toggleSubject.next();
  }

  private messagesSubject = new BehaviorSubject<ChatMessage[]>([]);
  messages$ = this.messagesSubject.asObservable();

  private streamingSubject = new BehaviorSubject<boolean>(false);
  streaming$ = this.streamingSubject.asObservable();

  // Emits a path when the assistant suggests navigation
  navigate$ = new Subject<string>();

  constructor(private authService: AuthService) {
    // Clear chat session when user logs out or changes
    this.authService.currentUser.subscribe(user => {
      if (!user) {
        // User logged out — clear session to prevent token leaking across users
        this.clearOnLogout();
      }
    });

    // Restore session from sessionStorage (persists across page refresh, not across logins)
    this.sessionId = sessionStorage.getItem('ai_chat_session_id');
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

  async sendMessage(content: string): Promise<void> {
    if (this.streamingSubject.value) return; // Already processing

    const token = this.authService.getToken();
    if (!token) return;

    // Add user message
    const userMsg: ChatMessage = {
      id: this.generateId(),
      role: 'user',
      content,
      timestamp: new Date()
    };
    const messages = [...this.messagesSubject.value, userMsg];
    this.messagesSubject.next(messages);
    this.saveMessages();

    // Create placeholder assistant message for streaming
    const assistantMsg: ChatMessage = {
      id: this.generateId(),
      role: 'assistant',
      content: '',
      timestamp: new Date()
    };
    this.messagesSubject.next([...messages, assistantMsg]);
    this.streamingSubject.next(true);

    try {
      const response = await fetch(`${this.chatUrl}/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({
          message: content,
          sessionId: this.sessionId
        })
      });

      // Capture session ID from header
      const newSessionId = response.headers.get('X-Session-Id');
      if (newSessionId) {
        this.sessionId = newSessionId;
      }

      if (!response.ok) {
        const err = await response.json();
        assistantMsg.content = `Sorry, I encountered an error: ${err.error || 'Unknown error'}`;
        this.updateLastAssistantMessage(assistantMsg);
        return;
      }

      // Read SSE stream
      const reader = response.body?.getReader();
      const decoder = new TextDecoder();

      if (!reader) {
        assistantMsg.content = 'Sorry, streaming is not supported in this browser.';
        this.updateLastAssistantMessage(assistantMsg);
        return;
      }

      let resultContent = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        const chunk = decoder.decode(value, { stream: true });
        const lines = chunk.split('\n');

        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          const data = line.substring(6).trim();
          if (!data) continue;

          try {
            const event = JSON.parse(data);

            if (event.type === 'text') {
              resultContent += event.content;
              assistantMsg.content = resultContent;
              this.updateLastAssistantMessage(assistantMsg);
            } else if (event.type === 'result') {
              // Final result replaces accumulated text if present
              if (event.content && !resultContent) {
                resultContent = event.content;
                assistantMsg.content = resultContent;
                this.updateLastAssistantMessage(assistantMsg);
              }
            } else if (event.type === 'error') {
              assistantMsg.content = resultContent || `Sorry, an error occurred: ${event.content}`;
              this.updateLastAssistantMessage(assistantMsg);
            }
          } catch {}
        }
      }

      // Parse navigation suggestions from the response
      const navMatch = resultContent.match(/\[NAVIGATE:(\/[^\]]+)\]/g);
      if (navMatch) {
        const navPath = navMatch[0].replace('[NAVIGATE:', '').replace(']', '');
        assistantMsg.navigatePath = navPath;
        // Clean up the navigate tag from displayed text
        assistantMsg.content = resultContent.replace(/\[NAVIGATE:\/[^\]]+\]/g, '').trim();
        this.updateLastAssistantMessage(assistantMsg);
      }

    } catch (err: any) {
      assistantMsg.content = 'Sorry, I could not connect to the AI service. Please try again later.';
      this.updateLastAssistantMessage(assistantMsg);
    } finally {
      this.streamingSubject.next(false);
      this.saveMessages();
    }
  }

  private updateLastAssistantMessage(msg: ChatMessage): void {
    const messages = [...this.messagesSubject.value];
    messages[messages.length - 1] = { ...msg };
    this.messagesSubject.next(messages);
  }

  async resetSession(): Promise<void> {
    if (this.sessionId) {
      try {
        await fetch(`${this.chatUrl}/chat/reset`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId: this.sessionId })
        });
      } catch {}
    }
    this.sessionId = null;
    this.messagesSubject.next([]);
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
