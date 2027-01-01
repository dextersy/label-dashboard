import { CanActivateFn, Router } from '@angular/router';
import { inject } from '@angular/core';
import { HttpClient, HttpHeaders, HttpErrorResponse } from '@angular/common/http';
import { environment } from '../../environments/environment';
import { map, catchError } from 'rxjs/operators';
import { of } from 'rxjs';
import { AuthService } from '../services/auth.service';

export const authGuard: CanActivateFn = (route, state) => {
  const router = inject(Router);
  const http = inject(HttpClient);
  const authService = inject(AuthService);
  const token = localStorage.getItem('auth_token');
  
  if (!token) {
    // Another tab may have logged out. Nothing of that user should stay on the login page.
    if (authService.currentUserValue) authService.logout();
    router.navigate(['/login'], { queryParams: { url: state.url } });
    return false;
  }

  // Verify token with backend
  const headers = new HttpHeaders({
    'Authorization': `Bearer ${token}`
  });

  return http.get(`${environment.apiUrl}/auth/me`, { headers }).pipe(
    map((response: any) => {
      if (response.user) {
        // Update localStorage with current user data
        localStorage.setItem('currentUser', JSON.stringify(response.user));
        // Show or hide the Merch workspace as soon as the user's product access changes
        if (authService.currentUserValue?.has_product_access !== response.user.has_product_access) {
          authService.updateUserData(response.user);
        }
        return true;
      } else {
        // Token is invalid, redirect to login
        router.navigate(['/login'], { queryParams: { url: state.url } });
        return false;
      }
    }),
    catchError((error: HttpErrorResponse) => {
      // Only logout on actual authentication/authorization errors
      if (error.status === 401 || error.status === 403) {
        // Token is invalid or expired - clear storage and redirect to login
        authService.logout();
        router.navigate(['/login'], { queryParams: { url: state.url } });
        return of(false);
      }
      
      // For all other errors (network, server, etc.), allow access and let other systems handle it
      return of(true);
    })
  );
};
