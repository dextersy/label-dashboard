import { Injectable } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Observable } from 'rxjs';
import { environment } from '../../environments/environment';

@Injectable({
  providedIn: 'root'
})
export class ApiService {
  private baseUrl = environment.apiUrl;

  constructor(private http: HttpClient) { }

  private getAuthHeaders(): HttpHeaders {
    const token = localStorage.getItem('auth_token');
    return new HttpHeaders({
      'Content-Type': 'application/json',
      'Authorization': token ? `Bearer ${token}` : ''
    });
  }

  // Artists
  getArtists(): Observable<any> {
    return this.http.get(`${this.baseUrl}/artists`, { headers: this.getAuthHeaders() });
  }

  updateArtistEPKSettings(artistId: number, settings: any): Observable<any> {
    return this.http.put(`${this.baseUrl}/artists/${artistId}/epk-settings`, settings, { headers: this.getAuthHeaders() });
  }

  // Brand Settings
  getBrandByDomain(domain: string): Observable<any> {
    return this.http.get(`${this.baseUrl}/public/brand/domain/${domain}`);
  }

  // Password Reset
  forgotPassword(email: string, brandId: number): Observable<any> {
    return this.http.post(`${this.baseUrl}/auth/forgot-password`, { email, brand_id: brandId });
  }

  resetPassword(token: string, password: string): Observable<any> {
    return this.http.post(`${this.baseUrl}/auth/reset-password`, { token, password });
  }

  validateResetHash(hash: string, brandId?: number): Observable<any> {
    const params: Record<string, string> = brandId ? { brand_id: brandId.toString() } : {};
    return this.http.get(`${this.baseUrl}/auth/validate-reset-hash/${hash}`, { params });
  }

  // Profile Management
  checkUsernameExists(username: string, brandId?: number): Observable<any> {
    const payload: any = { username };
    if (brandId) {
      payload.brand_id = brandId;
    }
    return this.http.post(`${this.baseUrl}/users/check-username`, payload, { headers: this.getAuthHeaders() });
  }

  // Invite handling
  processInvite(inviteHash: string): Observable<any> {
    return this.http.post(`${this.baseUrl}/invite/process`, { invite_hash: inviteHash });
  }

  getInviteData(inviteHash: string): Observable<any> {
    return this.http.get(`${this.baseUrl}/invite/data/${inviteHash}`);
  }

  setupUserProfile(setupData: any): Observable<any> {
    return this.http.post(`${this.baseUrl}/invite/setup-profile`, setupData);
  }

  setupEventInviteProfile(data: { event_invite_hash: string; first_name: string; last_name: string; username?: string; password: string }): Observable<any> {
    return this.http.post(`${this.baseUrl}/event-access/setup-profile`, data);
  }

  setupPressCampaignInviteProfile(data: { invite_hash: string; first_name: string; last_name: string; username?: string; password: string }): Observable<any> {
    return this.http.post(`${this.baseUrl}/press-campaign-access/setup-profile`, data);
  }

  setupFundraiserInviteProfile(data: { invite_hash: string; first_name: string; last_name: string; username?: string; password: string }): Observable<any> {
    return this.http.post(`${this.baseUrl}/fundraiser-access/setup-profile`, data);
  }

  // Admin invite handling
  processAdminInvite(inviteToken: string): Observable<any> {
    return this.http.post(`${this.baseUrl}/invite/admin/process`, { invite_hash: inviteToken });
  }

  getAdminInviteData(inviteToken: string): Observable<any> {
    return this.http.get(`${this.baseUrl}/invite/admin/${inviteToken}`);
  }

  setupAdminProfile(setupData: any): Observable<any> {
    return this.http.post(`${this.baseUrl}/invite/admin/setup`, setupData);
  }

  // Get pending invites for current user
  getPendingInvites(): Observable<any> {
    return this.http.get(`${this.baseUrl}/invite/pending`, { headers: this.getAuthHeaders() });
  }

  // Notifications
  getNotifications(): Observable<any> {
    return this.http.get(`${this.baseUrl}/notifications`, { headers: this.getAuthHeaders() });
  }

  markNotificationRead(id: number): Observable<any> {
    return this.http.patch(`${this.baseUrl}/notifications/${id}/read`, {}, { headers: this.getAuthHeaders() });
  }

  markAllNotificationsRead(): Observable<any> {
    return this.http.patch(`${this.baseUrl}/notifications/read-all`, {}, { headers: this.getAuthHeaders() });
  }

  markNotificationsReadByType(type: string): Observable<any> {
    return this.http.patch(`${this.baseUrl}/notifications/read-by-type/${encodeURIComponent(type)}`, {}, { headers: this.getAuthHeaders() });
  }

  getUnreadNotificationCount(): Observable<any> {
    return this.http.get(`${this.baseUrl}/notifications/unread-count`, { headers: this.getAuthHeaders() });
  }

  markNotificationsSeen(): Observable<any> {
    return this.http.post(`${this.baseUrl}/notifications/seen`, {}, { headers: this.getAuthHeaders() });
  }
}
