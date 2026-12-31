import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../environments/environment';
import { AuthService } from './auth.service';
import { ConfirmationService } from './confirmation.service';
import { NotificationService } from './notification.service';

export type CollaborationType = 'fundraiser' | 'press-campaign';

const LABELS: Record<CollaborationType, string> = {
  'fundraiser': 'fundraiser',
  'press-campaign': 'press campaign',
};

@Injectable({ providedIn: 'root' })
export class CollaborationService {
  constructor(
    private http: HttpClient,
    private authService: AuthService,
    private confirmationService: ConfirmationService,
    private notificationService: NotificationService,
  ) {}

  /**
   * Asks for confirmation, then gives up the user's access to an item shared with them.
   * Admins got their access through their brand, so they remove the whole brand.
   * Resolves to true once the access is gone.
   */
  async leave(type: CollaborationType, id: number, title: string): Promise<boolean> {
    const user = this.authService.currentUserValue;
    if (!user) return false;

    const label = LABELS[type];
    const confirmed = await this.confirmationService.confirm({
      title: `Leave ${label}`,
      message: user.is_admin
        ? `Remove your whole label's access to "${title}"? Everyone in your label will lose access, and you'll need a new invite to get back in.`
        : `Remove your access to "${title}"? You'll need a new invite to get back in.`,
      confirmText: 'Leave',
      type: 'danger',
    });
    if (!confirmed) return false;

    try {
      await firstValueFrom(user.is_admin
        ? this.http.delete(`${environment.apiUrl}/${type}-brand-collab/${id}/brand-collaborators`, { body: { brand_id: user.brand_id } })
        : this.http.delete(`${environment.apiUrl}/${type}-access/${id}/leave`));
    } catch (error: any) {
      this.notificationService.showError(error?.error?.error || `Failed to leave the ${label}.`);
      return false;
    }

    this.notificationService.showSuccess(`You have left the ${label}.`);
    // Updates the menus, which depend on what is shared with the user
    this.authService.refreshUserData().subscribe({ error: () => {} });
    return true;
  }
}
