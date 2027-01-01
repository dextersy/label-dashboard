import { CanActivateFn, Router } from '@angular/router';
import { inject } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { environment } from '../../environments/environment';
import { map, catchError } from 'rxjs/operators';
import { of } from 'rxjs';
import { AuthService } from '../services/auth.service';

export const superadminGuard: CanActivateFn = () => {
  const router = inject(Router);
  const http = inject(HttpClient);
  const authService = inject(AuthService);
  const token = localStorage.getItem('auth_token');

  if (!token) {
    // Another tab may have logged out. Nothing of that user should stay on the login page.
    if (authService.currentUserValue) authService.logout();
    router.navigate(['/login']);
    return false;
  }

  const headers = new HttpHeaders({ 'Authorization': `Bearer ${token}` });

  return http.get(`${environment.apiUrl}/auth/me`, { headers }).pipe(
    map((response: any) => {
      if (response.user?.is_superadmin) {
        localStorage.setItem('currentUser', JSON.stringify(response.user));
        return true;
      }
      router.navigate(['/dashboard']);
      return false;
    }),
    catchError(() => {
      authService.logout();
      router.navigate(['/login']);
      return of(false);
    })
  );
};
