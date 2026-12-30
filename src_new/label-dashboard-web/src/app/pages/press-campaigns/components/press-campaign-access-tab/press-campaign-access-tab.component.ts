import { Component, Input, OnChanges, OnDestroy, SimpleChanges } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { catchError, debounceTime, distinctUntilChanged, Subject, switchMap, of } from 'rxjs';
import { IconComponent } from '../../../../components/shared/icon/icon.component';
import { PaginatedTableComponent, TableAction, TableColumn } from '../../../../components/shared/paginated-table/paginated-table.component';
import { ConfirmationService } from '../../../../services/confirmation.service';
import { NotificationService } from '../../../../services/notification.service';
import { environment } from '../../../../../environments/environment';
import { PressCampaign } from '../../../../models/press-campaign.model';

interface Collaborator {
  campaign_id: number;
  user_id: number | null;
  invite_email: string;
  role: 'viewer' | 'manager';
  status: 'Pending' | 'Invited' | 'Accepted';
  createdAt: string;
  user?: { id: number; first_name: string; last_name: string; email_address: string } | null;
  name: string;
  email: string;
}

interface BrandCollab {
  campaign_id: number;
  brand_id: number;
  role: 'viewer' | 'manager';
  status: 'Pending' | 'Accepted';
  createdAt: string;
  brand?: { id: number; brand_name: string; logo_url?: string; brand_color?: string } | null;
  name: string;
}

interface BrandSearchResult {
  id: number;
  brand_name: string;
  logo_url?: string;
}

@Component({
  selector: 'app-press-campaign-access-tab',
  standalone: true,
  imports: [CommonModule, FormsModule, PaginatedTableComponent, IconComponent],
  templateUrl: './press-campaign-access-tab.component.html',
  // Same cards as the event access tab
  styleUrl: '../../../events/components/event-access-tab/event-access-tab.component.scss',
})
export class PressCampaignAccessTabComponent implements OnChanges, OnDestroy {
  @Input() selectedCampaign!: PressCampaign;
  @Input() isAdmin: boolean = false;

  activeSubTab = 'collaborators';

  // ── User collaborators ──────────────────────────────────────────────────────
  collaborators: Collaborator[] = [];
  loading = false;
  sendingInvite = false;
  inviteEmail = '';
  inviteRole: 'viewer' | 'manager' = 'viewer';
  resendingInviteUserId: number | null = null;

  // ── Brand collaborators ─────────────────────────────────────────────────────
  brandCollaborators: BrandCollab[] = [];
  brandCollabLoading = false;
  brandSearchQuery = '';
  brandSearchResults: BrandSearchResult[] = [];
  brandSearchLoading = false;
  selectedBrand: BrandSearchResult | null = null;
  brandInviteRole: 'viewer' | 'manager' = 'viewer';
  sendingBrandInvite = false;
  showBrandDropdown = false;
  resendingBrandInviteId: number | null = null;
  editingBrandRoleId: number | null = null;
  private brandSearch$ = new Subject<string>();

  private apiUrl = environment.apiUrl;

  constructor(
    private http: HttpClient,
    private confirmationService: ConfirmationService,
    private notificationService: NotificationService,
  ) {
    this.brandSearch$.pipe(
      debounceTime(300),
      distinctUntilChanged(),
      switchMap(q => {
        if (!q || q.length < 2 || !this.selectedCampaign) {
          this.brandSearchResults = [];
          this.showBrandDropdown = false;
          return of({ brands: [] });
        }
        this.brandSearchLoading = true;
        return this.http.get<{ brands: BrandSearchResult[] }>(
          `${this.apiUrl}/press-campaign-brand-collab/${this.selectedCampaign.id}/search-brands?q=${encodeURIComponent(q)}`,
          { headers: this.getHeaders() }
        ).pipe(catchError(() => of({ brands: [] as BrandSearchResult[] }))); // keep the stream alive after a failed request
      })
    ).subscribe({
      next: (res) => {
        this.brandSearchResults = res.brands;
        this.showBrandDropdown = res.brands.length > 0;
        this.brandSearchLoading = false;
      },
      error: () => { this.brandSearchLoading = false; },
    });
  }

  /** The invite is saved even when its email fails, so tell the admin to follow up */
  private notifyInviteResult(res: any, successMessage: string): void {
    if (res?.email_sent === false) {
      this.notificationService.showWarning(res.message);
    } else {
      this.notificationService.showSuccess(successMessage);
    }
  }

  ngOnDestroy(): void {
    this.brandSearch$.complete();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['selectedCampaign'] && this.selectedCampaign) {
      this.loadCollaborators();
      this.loadBrandCollaborators();
    }
  }

  private getHeaders(): HttpHeaders {
    const token = localStorage.getItem('auth_token') || '';
    return new HttpHeaders({ Authorization: `Bearer ${token}` });
  }

  // ── User collaborators ──────────────────────────────────────────────────────

  loadCollaborators(): void {
    this.loading = true;
    this.http.get<{ collaborators: Collaborator[] }>(
      `${this.apiUrl}/press-campaign-access/${this.selectedCampaign.id}/collaborators`,
      { headers: this.getHeaders() }
    ).subscribe({
      next: (res) => {
        this.collaborators = res.collaborators.map(c => ({
          ...c,
          name: c.user
            ? [c.user.first_name, c.user.last_name].filter(Boolean).join(' ') || c.user.email_address
            : c.invite_email,
          email: c.invite_email,
        }));
        this.loading = false;
      },
      error: () => { this.loading = false; },
    });
  }

  sendInvite(): void {
    if (!this.inviteEmail.trim()) return;
    this.sendingInvite = true;
    this.http.post<any>(
      `${this.apiUrl}/press-campaign-access/${this.selectedCampaign.id}/collaborators`,
      { email: this.inviteEmail.trim(), role: this.inviteRole },
      { headers: this.getHeaders() }
    ).subscribe({
      next: (res) => {
        this.inviteEmail = '';
        this.inviteRole = 'viewer';
        this.sendingInvite = false;
        this.loadCollaborators();
        this.notifyInviteResult(res, 'Invitation sent successfully.');
      },
      error: (err) => {
        this.sendingInvite = false;
        this.notificationService.showError(err.error?.error || 'Failed to send invitation.');
      },
    });
  }

  resendCollaboratorInvite(c: Collaborator): void {
    this.resendingInviteUserId = c.user_id;
    this.http.post<any>(
      `${this.apiUrl}/press-campaign-access/${this.selectedCampaign.id}/collaborators/resend`,
      { user_id: c.user_id },
      { headers: this.getHeaders() }
    ).subscribe({
      next: (res) => {
        this.resendingInviteUserId = null;
        this.notifyInviteResult(res, 'Invite resent successfully.');
      },
      error: () => { this.resendingInviteUserId = null; },
    });
  }

  updateCollaboratorRole(c: Collaborator, role: 'viewer' | 'manager'): void {
    this.http.patch<any>(
      `${this.apiUrl}/press-campaign-access/${this.selectedCampaign.id}/collaborators`,
      { user_id: c.user_id, role },
      { headers: this.getHeaders() }
    ).subscribe({
      next: () => {
        this.notificationService.showSuccess('Role updated.');
        this.loadCollaborators();
      },
      error: () => {},
    });
  }

  removeCollaborator(c: Collaborator): void {
    this.confirmationService.confirm({
      title: 'Remove team member',
      message: `Remove access for ${c.invite_email}?`,
      confirmText: 'Remove',
      type: 'danger',
    }).then(confirmed => {
      if (!confirmed) return;
      this.http.delete<any>(
        `${this.apiUrl}/press-campaign-access/${this.selectedCampaign.id}/collaborators`,
        { headers: this.getHeaders(), body: { user_id: c.user_id } }
      ).subscribe({
        next: () => this.loadCollaborators(),
        error: (err) => this.notificationService.showError(err.error?.error || 'Failed to remove collaborator.'),
      });
    });
  }

  // ── Brand collaborators ─────────────────────────────────────────────────────

  loadBrandCollaborators(): void {
    this.brandCollabLoading = true;
    this.http.get<{ brandCollaborators: BrandCollab[] }>(
      `${this.apiUrl}/press-campaign-brand-collab/${this.selectedCampaign.id}/brand-collaborators`,
      { headers: this.getHeaders() }
    ).subscribe({
      next: (res) => {
        this.brandCollaborators = res.brandCollaborators.map(c => ({
          ...c,
          name: c.brand?.brand_name || `Brand #${c.brand_id}`,
        }));
        this.brandCollabLoading = false;
      },
      error: () => { this.brandCollabLoading = false; },
    });
  }

  onBrandSearchInput(): void {
    this.selectedBrand = null;
    this.brandSearch$.next(this.brandSearchQuery);
  }

  selectBrand(brand: BrandSearchResult): void {
    this.selectedBrand = brand;
    this.brandSearchQuery = brand.brand_name;
    this.showBrandDropdown = false;
    this.brandSearchResults = [];
  }

  sendBrandInvite(): void {
    if (!this.selectedBrand) return;
    this.sendingBrandInvite = true;
    this.http.post<any>(
      `${this.apiUrl}/press-campaign-brand-collab/${this.selectedCampaign.id}/brand-collaborators`,
      { brand_id: this.selectedBrand.id, role: this.brandInviteRole },
      { headers: this.getHeaders() }
    ).subscribe({
      next: (res) => {
        this.selectedBrand = null;
        this.brandSearchQuery = '';
        this.brandInviteRole = 'viewer';
        this.sendingBrandInvite = false;
        this.loadBrandCollaborators();
        this.notifyInviteResult(res, 'Brand invite sent successfully.');
      },
      error: (err) => {
        this.sendingBrandInvite = false;
        this.notificationService.showError(err.error?.error || 'Failed to send invite.');
      },
    });
  }

  resendBrandInvite(c: BrandCollab): void {
    this.resendingBrandInviteId = c.brand_id;
    this.http.post<any>(
      `${this.apiUrl}/press-campaign-brand-collab/${this.selectedCampaign.id}/brand-collaborators/resend`,
      { brand_id: c.brand_id },
      { headers: this.getHeaders() }
    ).subscribe({
      next: (res) => {
        this.resendingBrandInviteId = null;
        this.notifyInviteResult(res, 'Invite resent successfully.');
      },
      error: () => { this.resendingBrandInviteId = null; },
    });
  }

  updateBrandCollabRole(c: BrandCollab, role: 'viewer' | 'manager'): void {
    this.http.patch<any>(
      `${this.apiUrl}/press-campaign-brand-collab/${this.selectedCampaign.id}/brand-collaborators`,
      { brand_id: c.brand_id, role },
      { headers: this.getHeaders() }
    ).subscribe({
      next: () => {
        this.editingBrandRoleId = null;
        this.notificationService.showSuccess('Role updated.');
        this.loadBrandCollaborators();
      },
      error: () => {},
    });
  }

  removeBrandCollaborator(c: BrandCollab): void {
    this.confirmationService.confirm({
      title: 'Remove brand collaborator',
      message: `Remove ${c.name} from this campaign?`,
      confirmText: 'Remove',
      type: 'danger',
    }).then(confirmed => {
      if (!confirmed) return;
      this.http.delete<any>(
        `${this.apiUrl}/press-campaign-brand-collab/${this.selectedCampaign.id}/brand-collaborators`,
        { headers: this.getHeaders(), body: { brand_id: c.brand_id } }
      ).subscribe({
        next: () => this.loadBrandCollaborators(),
        error: (err) => this.notificationService.showError(err.error?.error || 'Failed to remove brand collaborator.'),
      });
    });
  }

  // ── Shared helpers ──────────────────────────────────────────────────────────

  formatDate(date: string): string {
    if (!date) return '—';
    return new Date(date).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
  }

  getInitials(name: string): string {
    if (!name) return '?';
    const parts = name.trim().split(/\s+/);
    if (parts.length >= 2) return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
    return name.slice(0, 2).toUpperCase();
  }

  getAvatarColorIndex(name: string): number {
    if (!name) return 0;
    let hash = 0;
    for (let i = 0; i < name.length; i++) hash = name.charCodeAt(i) + ((hash << 5) - hash);
    return Math.abs(hash) % 8;
  }

  getAvatarColor(name: string): string {
    const colors = ['#6366f1','#8b5cf6','#ec4899','#f59e0b','#10b981','#3b82f6','#14b8a6','#f97316'];
    return colors[this.getAvatarColorIndex(name)];
  }

  getStatusClass(status: string): string {
    if (status === 'Accepted') return 'status-badge status-success';
    if (status === 'Invited' || status === 'Pending') return 'status-badge status-warning';
    return 'status-badge status-secondary';
  }

  // ── Table configs ───────────────────────────────────────────────────────────

  get tableColumns(): TableColumn[] {
    return [
      {
        key: 'name',
        label: 'Name',
        cardHeader: true,
        renderHtml: true,
        formatter: (c: Collaborator) => {
          const idx = this.getAvatarColorIndex(c.name);
          const initials = this.getInitials(c.name);
          return `<span class="avatar-chip"><span class="avatar-chip__circle ac-${idx}">${initials}</span>${c.name}</span>`;
        }
      },
      { key: 'email', label: 'Email' },
      {
        key: 'role',
        label: 'Role',
        searchable: false,
        renderHtml: true,
        formatter: (c: Collaborator) =>
          `<span class="badge ${c.role === 'manager' ? 'bg-primary' : 'bg-secondary'}">${c.role.charAt(0).toUpperCase() + c.role.slice(1)}</span>`
      },
      {
        key: 'status',
        label: 'Status',
        searchable: false,
        renderHtml: true,
        formatter: (c: Collaborator) =>
          `<span class="${this.getStatusClass(c.status)}">${c.status}</span>`
      },
      {
        key: 'createdAt',
        label: 'Invited',
        searchable: false,
        formatter: (c: Collaborator) => this.formatDate(c.createdAt)
      },
    ];
  }

  get tableActions(): TableAction[] {
    return [
      {
        icon: 'refresh',
        label: 'Resend Invite',
        handler: (c: Collaborator) => this.resendCollaboratorInvite(c),
        hidden: (c: Collaborator) => c.status === 'Accepted',
      },
      {
        icon: 'eye',
        label: 'Set as Viewer',
        handler: (c: Collaborator) => this.updateCollaboratorRole(c, 'viewer'),
        hidden: (c: Collaborator) => c.role === 'viewer',
      },
      {
        icon: 'edit',
        label: 'Set as Manager',
        handler: (c: Collaborator) => this.updateCollaboratorRole(c, 'manager'),
        hidden: (c: Collaborator) => c.role === 'manager',
      },
      {
        icon: 'trash',
        label: 'Remove',
        type: 'danger',
        handler: (c: Collaborator) => this.removeCollaborator(c),
      },
    ];
  }
}
