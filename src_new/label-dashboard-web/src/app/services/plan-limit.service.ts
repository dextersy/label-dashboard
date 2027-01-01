import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { BehaviorSubject, Observable, firstValueFrom, Subject, switchMap, startWith, shareReplay } from 'rxjs';
import { map } from 'rxjs/operators';
import { SubscriptionService } from './subscription.service';
import { AuthService } from './auth.service';
import { NotificationService } from './notification.service';

export interface UpgradeModalContext {
  limit_type: string;
}

export interface StorageInfo {
  usedBytes: number;
  limitBytes: number | null;
}

@Injectable({ providedIn: 'root' })
export class PlanLimitService {
  private _modal$ = new BehaviorSubject<UpgradeModalContext | null>(null);
  readonly upgradeModal$ = this._modal$.asObservable();

  private _refresh$ = new Subject<void>();

  /** Live storage info stream — re-emits whenever refreshStorageInfo() is called. */
  readonly storageInfo$: Observable<StorageInfo> = this._refresh$.pipe(
    startWith(undefined),
    switchMap(() => this.subscriptionService.getUsage()),
    map(data => {
      const limitGb = data.limits?.limit_storage_gb ?? null;
      return {
        usedBytes: data.usage.storage_used_bytes ?? 0,
        limitBytes: limitGb !== null ? Math.round(limitGb * 1024 * 1024 * 1024) : null,
      };
    }),
    shareReplay(1),
  );

  constructor(
    private subscriptionService: SubscriptionService,
    private authService: AuthService,
    private http: HttpClient,
    private notificationService: NotificationService,
  ) {}

  /** Triggers a fresh fetch of storage usage, updating all subscribers of storageInfo$. */
  refreshStorageInfo(): void {
    this._refresh$.next();
  }

  /** Returns current storage usage info as an Observable. */
  getStorageInfo(): Observable<StorageInfo> {
    return this.storageInfo$;
  }

  /**
   * Checks if adding fileSizeBytes would exceed the storage quota, when an admin picks a file.
   * Only admins can load usage, so for others this is always 'ok' and uploadIfSpace() checks instead.
   */
  async checkStorageLimit(fileSizeBytes: number): Promise<'ok' | 'blocked_admin'> {
    if (!this.authService.isAdmin()) return 'ok';
    try {
      const data = await firstValueFrom(this.subscriptionService.getUsage());
      const limitGb = data.limits?.limit_storage_gb ?? null;
      if (limitGb === null) return 'ok';
      const limitBytes = Math.round(limitGb * 1024 * 1024 * 1024);
      const usedBytes = data.usage.storage_used_bytes ?? 0;
      if (usedBytes + fileSizeBytes <= limitBytes) return 'ok';
      return 'blocked_admin';
    } catch {
      return 'ok'; // Fail open to avoid blocking uploads on errors
    }
  }

  /**
   * Asks the upload endpoint whether the files in formData fit, and only subscribes to `upload` if so.
   * Otherwise it fails with the endpoint's error (402 when storage is full) and sends no file.
   * The endpoint needs `answerUploadSpaceCheck` in the API, or it would treat the check as a real request.
   * `alwaysAsk` also asks for admins, for endpoints whose check can answer that the server is busy.
   */
  uploadIfSpace<T>(method: 'POST' | 'PUT', url: string, formData: FormData, upload: Observable<T>, alwaysAsk = false): Observable<T> {
    let bytes = 0;
    formData.forEach(value => { if (value instanceof File) bytes += value.size; });
    if (bytes === 0 || (this.authService.isAdmin() && !alwaysAsk)) return upload; // admins are checked when picking a file

    // The API rejects POST and PUT requests without a content type, so send an empty JSON body
    return this.http.request(method, url, { body: {}, params: { check_size: bytes } }).pipe(switchMap(() => upload));
  }

  /**
   * Checks a specific limit before the user enters a creation flow.
   * Fetches current usage from the API, shows the upgrade modal if the limit is reached,
   * and returns true if the action is blocked.
   *
   * @param limitType  The quota to check.
   * @param artistId   Required when limitType is 'releases_per_artist'.
   */
  async checkLimit(limitType: 'artists' | 'releases_per_artist' | 'admin_users' | 'press_campaigns' | 'sync_pitches' | 'merch_products', artistId?: number): Promise<boolean> {
    if (!this.authService.isAdmin()) return false;
    try {
      const data = await firstValueFrom(this.subscriptionService.getUsage());

      if (!data.limits) return false; // No plan configured — no restrictions

      if (limitType === 'artists') {
        const limit = data.limits.limit_artists;
        if (limit !== null && data.usage.artists >= limit) {
          this.showUpgradeModal({ limit_type: 'artists' });
          return true;
        }
      }

      if (limitType === 'releases_per_artist' && artistId != null) {
        const limit = data.limits.limit_releases_per_artist;
        const count = data.usage.releases_per_artist[artistId] ?? 0;
        if (limit !== null && count >= limit) {
          this.showUpgradeModal({ limit_type: 'releases_per_artist' });
          return true;
        }
      }

      if (limitType === 'admin_users') {
        const limit = data.limits.limit_admin_users;
        if (limit !== null && data.usage.admin_users >= limit) {
          this.showUpgradeModal({ limit_type: 'admin_users' });
          return true;
        }
      }

      if (limitType === 'press_campaigns') {
        const limit = data.limits.limit_press_campaigns_per_month;
        if (limit !== null && data.usage.press_campaigns_this_month >= limit) {
          this.showUpgradeModal({ limit_type: 'press_campaigns' });
          return true;
        }
      }

      if (limitType === 'sync_pitches') {
        const limit = data.limits.limit_sync_pitches_per_month;
        if (limit !== null && data.usage.sync_pitches_this_month >= limit) {
          this.showUpgradeModal({ limit_type: 'sync_pitches' });
          return true;
        }
      }

      if (limitType === 'merch_products') {
        const limit = data.limits.limit_merch_products;
        if (limit !== null && (data.usage.merch_products ?? 0) >= limit) {
          this.showUpgradeModal({ limit_type: 'merch_products' });
          return true;
        }
      }

      return false;
    } catch (err) {
      console.error('PlanLimitService.checkLimit failed:', err);
      return false;
    }
  }

  showUpgradeModal(context: UpgradeModalContext): void {
    this._modal$.next(context);
  }

  /**
   * Handles a plan limit error: opens the upgrade modal for admins, and tells others to contact their label.
   * Returns true if the error was a limit error (so callers can skip generic error handling).
   */
  handleLimitError(error: any): boolean {
    if (error?.status !== 402 || error?.error?.error !== 'LIMIT_REACHED') return false;

    if (this.authService.isAdmin()) {
      this.showUpgradeModal({ limit_type: error.error.limit_type });
    } else {
      this.notificationService.showError(error.error.limit_type === 'storage'
        ? 'Not enough storage. Contact your label representative for support.'
        : 'Your label has reached its plan limit. Contact your label representative for support.');
    }
    return true;
  }

  closeModal(): void {
    this._modal$.next(null);
  }
}
