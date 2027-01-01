import { CanActivateFn, Router } from '@angular/router';
import { inject } from '@angular/core';
import { map } from 'rxjs/operators';
import { Observable } from 'rxjs';
import { AuthService } from '../services/auth.service';
import { authGuard } from './auth.guard';

/**
 * Allows access to the merch workspace for admins and for users with at least one product they can view.
 * Includes authGuard, which refreshes the user first. Guards in the same canActivate list run at the same
 * time, so listing them separately would check outdated access.
 */
export const merchAccessGuard: CanActivateFn = (route, state) => {
  const router = inject(Router);
  const authService = inject(AuthService);

  const loggedIn = authGuard(route, state) as boolean | Observable<boolean>;
  if (typeof loggedIn === 'boolean') return loggedIn;

  return loggedIn.pipe(
    map(isLoggedIn => isLoggedIn && (authService.hasMerchAccess() || router.createUrlTree(['/dashboard'])))
  );
};
