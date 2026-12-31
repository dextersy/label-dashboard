import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { BehaviorSubject, Observable } from 'rxjs';
import { AuthService } from './auth.service';
import { environment } from '../../environments/environment';

export interface SupportLogin {
  /** Null if the API has no Tawk.to key */
  login: { userId: string; hash: string; name: string; email: string } | null;
  /** The same person, for Tawk to know before the chat loads */
  visitor?: { name: string; email: string; hash: string };
  label?: string;
}

const BUBBLE_URL = 'https://embed.tawk.to/66e83bc3ea492f34bc148d81/1i9kpdajm';
const STORAGE_KEY_USED = 'support_chat_used';

/**
 * Tawk.to, in two forms: its own floating button ("bubble") on the login page and public pages, and the support
 * chat in the dashboard (SupportChatComponent). Both keep the visitor in the same browser storage.
 */
@Injectable({
  providedIn: 'root'
})
export class SupportChatService {
  private openSubject = new BehaviorSubject<boolean>(false);
  open$ = this.openSubject.asObservable();

  /** The user's latest question to the AI chat. Only sent if they agree. */
  question = '';

  private bubbleVisible = false;
  private bubbleLoaded = false;

  constructor(private http: HttpClient, private authService: AuthService) {
    this.authService.currentUser.subscribe(user => {
      if (!user) this.clearOnLogout();
    });
  }

  get isAvailable(): boolean {
    return !!this.authService.currentUserValue;
  }

  get isOpen(): boolean {
    return this.openSubject.value;
  }

  open(question = ''): void {
    this.question = question;
    this.openSubject.next(true);
  }

  close(): void {
    if (this.isOpen) this.openSubject.next(false);
  }

  getLogin(): Observable<SupportLogin> {
    return this.http.get<SupportLogin>(`${environment.apiUrl}/ai-chat/support-login`);
  }

  /** Remembers that Tawk knows this user, also after a page refresh */
  markUsed(): void {
    localStorage.setItem(STORAGE_KEY_USED, 'true');
  }

  /** Loads the bubble the first time it is needed */
  showBubble(visible: boolean): void {
    this.bubbleVisible = visible;
    const w = window as any;
    if (visible && !w.Tawk_API) {
      w.Tawk_LoadStart = new Date();
      // Commands only work once Tawk has loaded, and the user may be on another page by then
      w.Tawk_API = { onLoad: () => { this.bubbleLoaded = true; this.updateBubble(); } };
      const script = document.createElement('script');
      script.async = true;
      script.src = BUBBLE_URL;
      script.charset = 'UTF-8';
      script.setAttribute('crossorigin', '*');
      document.head.appendChild(script);
    } else if (this.bubbleLoaded) {
      this.updateBubble();
    }
  }

  private updateBubble(): void {
    const tawk = (window as any).Tawk_API;
    if (this.bubbleVisible) tawk.showWidget();
    else tawk.hideWidget();
  }

  /** So that the next person on this computer doesn't see the chat. Leaves other visitors' chats alone. */
  private clearOnLogout(): void {
    this.question = '';
    this.close();
    if (!localStorage.getItem(STORAGE_KEY_USED)) return;

    for (const storage of [localStorage, sessionStorage]) {
      Object.keys(storage).filter(key => /^(twk_|tawk)/i.test(key)).forEach(key => storage.removeItem(key));
    }
    // A cookie is only removed with the domain it was set for, which can't be read
    const parts = location.hostname.split('.');
    const domains = ['', ...parts.map((_, i) => `; domain=.${parts.slice(i).join('.')}`)];
    for (const name of document.cookie.split(';').map(cookie => cookie.split('=')[0].trim())) {
      if (!/^(twk_|tawk)/i.test(name)) continue;
      for (const domain of domains) document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/${domain}`;
    }
    localStorage.removeItem(STORAGE_KEY_USED);
  }
}
