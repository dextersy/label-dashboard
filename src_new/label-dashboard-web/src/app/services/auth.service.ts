import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { BehaviorSubject, Observable, Subject, throwError } from 'rxjs';
import { map, tap } from 'rxjs/operators';
import { environment } from '../../environments/environment';
export interface User {
  id: number;
  username: string;
  email_address: string;
  first_name: string;
  last_name: string;
  is_admin: boolean;
  is_superadmin: boolean;
  brand_id: number;
  onboarding_completed: boolean;
  event_access?: Array<{ event_id: number; role: 'viewer' | 'manager' }>;
  press_campaign_access?: Array<{ campaign_id: number; role: 'viewer' | 'manager' }>;
  fundraiser_access?: Array<{ fundraiser_id: number; role: 'viewer' | 'manager' }>;
  has_product_access?: boolean;
}

export interface LoginResponse {
  message: string;
  token: string;
  user: User;
  status?: string; // 'profile_incomplete' when user needs to complete profile
}

export interface ProfileIncompleteUser {
  id: number;
  email_address: string;
  first_name?: string;
  last_name?: string;
  brand_id: number;
}

@Injectable({
  providedIn: 'root'
})
export class AuthService {
  private apiUrl = environment.apiUrl;
  private currentUserSubject: BehaviorSubject<User | null>;
  public currentUser: Observable<User | null>;

  /** Emits only on genuine new authentications (login, OAuth, invite acceptance).
   *  Unlike currentUser, this does NOT replay on subscription — so it won't fire
   *  on app startup from a stored localStorage value. */
  private loginSuccessSubject = new Subject<User>();
  public loginSuccess$ = this.loginSuccessSubject.asObservable();

  constructor(private http: HttpClient) {
    const storedUser = localStorage.getItem('currentUser') || localStorage.getItem('user_data') || 'null';
    const userData = JSON.parse(storedUser);
    
    this.currentUserSubject = new BehaviorSubject<User | null>(userData);
    this.currentUser = this.currentUserSubject.asObservable();
  }

  public get currentUserValue(): User | null {
    return this.currentUserSubject.value;
  }

  login(username: string, password: string, brandId: number = 1): Observable<LoginResponse> {
    return this.http.post<LoginResponse>(`${this.apiUrl}/auth/login`, {
      username,
      password,
      brand_id: brandId
    }).pipe(map(response => {
      // Check if profile is incomplete
      if (response.status === 'profile_incomplete') {
        // Store temporary token for profile completion
        localStorage.setItem('temp_auth_token', response.token);
        localStorage.setItem('temp_user_data', JSON.stringify(response.user));
        // Don't update current user or auth token
        return response;
      }

      // Normal login - profile is complete
      localStorage.setItem('auth_token', response.token);
      localStorage.setItem('currentUser', JSON.stringify(response.user));
      this.currentUserSubject.next(response.user);
      this.loginSuccessSubject.next(response.user);
      return response;
    }));
  }

  completeProfile(username: string, firstName?: string, lastName?: string): Observable<LoginResponse> {
    const tempToken = localStorage.getItem('temp_auth_token');
    if (!tempToken) {
      return throwError(() => new Error('No temporary token found. Please log in again.'));
    }

    return this.http.post<LoginResponse>(`${this.apiUrl}/auth/complete-profile`, {
      username,
      first_name: firstName,
      last_name: lastName
    }, {
      headers: { 'Authorization': `Bearer ${tempToken}` }
    }).pipe(map(response => {
      // Clear temporary storage
      localStorage.removeItem('temp_auth_token');
      localStorage.removeItem('temp_user_data');

      // Store full auth token and user data
      localStorage.setItem('auth_token', response.token);
      localStorage.setItem('currentUser', JSON.stringify(response.user));
      this.currentUserSubject.next(response.user);
      this.loginSuccessSubject.next(response.user);
      return response;
    }));
  }

  /**
   * Redeems the one-time exchange code issued by the Google OAuth callback.
   * The code is posted to the backend which returns a JWT in the response body,
   * keeping all tokens out of URLs, logs, and browser history.
   */
  exchangeGoogleCode(code: string): Observable<LoginResponse> {
    return this.http.post<LoginResponse>(`${this.apiUrl}/auth/dashboard/google/exchange`, { code }).pipe(
      tap((response: LoginResponse) => {
        if (response.status === 'profile_incomplete') {
          localStorage.setItem('temp_auth_token', response.token);
          localStorage.setItem('temp_user_data', JSON.stringify(response.user));
        } else if (response.token) {
          localStorage.setItem('auth_token', response.token);
          localStorage.setItem('currentUser', JSON.stringify(response.user));
          this.currentUserSubject.next(response.user);
          this.loginSuccessSubject.next(response.user);
        }
      })
    );
  }

  getTempUserData(): ProfileIncompleteUser | null {
    const tempData = localStorage.getItem('temp_user_data');
    return tempData ? JSON.parse(tempData) : null;
  }

  clearTempAuthData(): void {
    localStorage.removeItem('temp_auth_token');
    localStorage.removeItem('temp_user_data');
  }

  logout(): void {
    localStorage.removeItem('auth_token');
    localStorage.removeItem('currentUser');
    // Clear temp auth data to prevent stale data issues
    this.clearTempAuthData();
    // Clear AI chat session data for a fresh start on next login
    sessionStorage.removeItem('ai_chat_session_id');
    sessionStorage.removeItem('ai_chat_messages');
    sessionStorage.removeItem('ai_chat_dismissed');
    localStorage.removeItem('ai_chat_dismissed_until');
    this.currentUserSubject.next(null);
  }

  // Force logout due to session timeout or authorization error
  forceLogout(): void {
    this.logout();
  }

  // Update current user (for updating user state without re-login)
  updateCurrentUser(updates: Partial<User>): void {
    const currentUser = this.currentUserValue;
    if (currentUser) {
      const updatedUser = { ...currentUser, ...updates };
      localStorage.setItem('currentUser', JSON.stringify(updatedUser));
      this.currentUserSubject.next(updatedUser);
    }
  }

  getToken(): string | null {
    return localStorage.getItem('auth_token');
  }

  isLoggedIn(): boolean {
    return this.getToken() !== null;
  }

  isAdmin(): boolean {
    const user = this.currentUserValue;
    return user ? user.is_admin : false;
  }

  isSuperadmin(): boolean {
    const user = this.currentUserValue;
    return user ? user.is_superadmin : false;
  }

  hasEventAccess(): boolean {
    const user = this.currentUserValue;
    return !!(user?.event_access?.length);
  }

  hasPressCampaignAccess(): boolean {
    return !!(this.currentUserValue?.press_campaign_access?.length);
  }

  hasFundraiserAccess(): boolean {
    return !!(this.currentUserValue?.fundraiser_access?.length);
  }

  /** Non-admins who were invited to at least one item in the campaigns workspace */
  hasCampaignsAccess(): boolean {
    return this.hasEventAccess() || this.hasPressCampaignAccess() || this.hasFundraiserAccess();
  }

  /** Admins, and users with at least one product they can view */
  hasMerchAccess(): boolean {
    return this.isAdmin() || !!this.currentUserValue?.has_product_access;
  }

  getEventRole(eventId: number): 'viewer' | 'manager' | null {
    const user = this.currentUserValue;
    return user?.event_access?.find(a => a.event_id === eventId)?.role ?? null;
  }

  getAccessibleEventIds(): number[] {
    const user = this.currentUserValue;
    return user?.event_access?.map(a => a.event_id) ?? [];
  }

  exchangeAdminAccessCode(code: string): Observable<LoginResponse> {
    return this.http.post<LoginResponse>(`${this.apiUrl}/auth/exchange-admin-access-code`, { code }).pipe(
      tap((response: LoginResponse) => {
        if (response.token) {
          localStorage.setItem('auth_token', response.token);
          localStorage.setItem('currentUser', JSON.stringify(response.user));
          this.currentUserSubject.next(response.user);
          this.loginSuccessSubject.next(response.user);
        }
      })
    );
  }

  // Refresh user data from backend and update local state
  refreshUserData(): Observable<User> {
    const token = this.getToken();
    if (!token) {
      throw new Error('No token available');
    }

    return this.http.get<{user: User}>(`${this.apiUrl}/auth/me`, {
      headers: { 'Authorization': `Bearer ${token}` }
    }).pipe(map(response => {
      localStorage.setItem('currentUser', JSON.stringify(response.user));
      this.currentUserSubject.next(response.user);
      return response.user;
    }));
  }

  // Update user data without making HTTP request (used by guards)
  updateUserData(user: User): void {
    localStorage.setItem('currentUser', JSON.stringify(user));
    this.currentUserSubject.next(user);
  }
}