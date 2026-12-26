import { CanActivateFn, Router } from '@angular/router';
import { inject } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { environment } from '../../environments/environment';
import { map, catchError } from 'rxjs/operators';
import { of } from 'rxjs';
import { AuthService } from '../services/auth.service';

/**
 * Allows access to the campaigns workspace for:
 * - Admin users (full access)
 * - Non-admin users who have EventAccess records (limited to the events section)
 * - Non-admin users who have PressCampaignAccess records (limited to the press section)
 */
export const campaignsAccessGuard: CanActivateFn = (route, state) => {
  const router = inject(Router);
  const http = inject(HttpClient);
  const authService = inject(AuthService);
  const token = localStorage.getItem('auth_token');

  if (!token) {
    router.navigate(['/login']);
    return false;
  }

  const headers = new HttpHeaders({ 'Authorization': `Bearer ${token}` });

  return http.get(`${environment.apiUrl}/auth/me`, { headers }).pipe(
    map((response: any) => {
      const user = response.user;
      if (!user) {
        router.navigate(['/login']);
        return false;
      }

      localStorage.setItem('currentUser', JSON.stringify(user));
      authService.updateUserData(user);

      if (user.is_admin) return true;

      // Non-admin: allow only the sub-routes of sections that were shared with them
      const allowedRoutes: string[] = [];
      if (user.event_access?.length > 0) allowedRoutes.push('/campaigns/events', '/campaigns/dashboard');
      if (user.press_campaign_access?.length > 0) allowedRoutes.push('/campaigns/press');

      if (allowedRoutes.length === 0) {
        router.navigate(['/dashboard']);
        return false;
      }

      if (!allowedRoutes.some(r => state.url.startsWith(r))) {
        router.navigate([user.event_access?.length > 0 ? '/campaigns/events/tickets' : '/campaigns/press']);
        return false;
      }

      return true;
    }),
    catchError((err) => {
      if (err.status === 401 || err.status === 403) {
        localStorage.removeItem('auth_token');
        localStorage.removeItem('currentUser');
        router.navigate(['/login']);
      }
      return of(false);
    })
  );
};
