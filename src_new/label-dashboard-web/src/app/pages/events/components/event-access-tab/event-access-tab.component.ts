import { Component, Input, OnChanges, SimpleChanges } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { debounceTime, distinctUntilChanged, Subject, switchMap, of } from 'rxjs';
import { IconComponent } from '../../../../components/shared/icon/icon.component';
import { PaginatedTableComponent, TableAction, TableColumn } from '../../../../components/shared/paginated-table/paginated-table.component';
import { ConfirmationService } from '../../../../services/confirmation.service';
import { NotificationService } from '../../../../services/notification.service';
import { EventService, Event } from '../../../../services/event.service';
import { environment } from '../../../../../environments/environment';

interface Collaborator {
  event_id: number;
  user_id: number | null;
  invite_email: string;
  role: 'viewer' | 'manager';
  status: 'Pending' | 'Invited' | 'Accepted';
  createdAt: string;
  user?: { id: number; first_name: string; last_name: string; email_address: string } | null;
  // flattened for table display
  name: string;
  email: string;
}

interface BrandCollab {
  event_id: number;
  brand_id: number;
  role: 'viewer' | 'manager';
  status: 'Pending' | 'Accepted';
  createdAt: string;
  brand?: { id: number; brand_name: string; logo_url?: string; brand_color?: string } | null;
  // flattened for table display
  name: string;
}

interface BrandSearchResult {
  id: number;
  brand_name: string;
  logo_url?: string;
}

@Component({
  selector: 'app-event-access-tab',
  standalone: true,
  imports: [CommonModule, FormsModule, PaginatedTableComponent, IconComponent],
  templateUrl: './event-access-tab.component.html',
  styleUrl: './event-access-tab.component.scss',
})
export class EventAccessTabComponent implements OnChanges {
  @Input() selectedEvent!: Event;
  @Input() isAdmin: boolean = false;

  activeSubTab = 'collaborators';

  get isOwner(): boolean {
    return !this.selectedEvent?.user_role || this.selectedEvent.user_role === 'owner';
  }

  onSubTabChange(id: string): void {
    this.activeSubTab = id;
  }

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
    private eventService: EventService,
  ) {
    this.brandSearch$.pipe(
      debounceTime(300),
      distinctUntilChanged(),
      switchMap(q => {
        if (!q || q.length < 2 || !this.selectedEvent) {
          this.brandSearchResults = [];
          this.showBrandDropdown = false;
          return of({ brands: [] });
        }
        this.brandSearchLoading = true;
        return this.http.get<{ brands: BrandSearchResult[] }>(
          `${this.apiUrl}/event-brand-collab/${this.selectedEvent.id}/search-brands?q=${encodeURIComponent(q)}`,
          { headers: this.getHeaders() }
        );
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

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['selectedEvent'] && this.selectedEvent) {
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
      `${this.apiUrl}/event-access/${this.selectedEvent.id}/collaborators`,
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
      `${this.apiUrl}/event-access/${this.selectedEvent.id}/collaborators`,
      { email: this.inviteEmail.trim(), role: this.inviteRole },
      { headers: this.getHeaders() }
    ).subscribe({
      next: () => {
        this.inviteEmail = '';
        this.inviteRole = 'viewer';
        this.sendingInvite = false;
        this.loadCollaborators();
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
      `${this.apiUrl}/event-access/${this.selectedEvent.id}/collaborators/resend`,
      { user_id: c.user_id },
      { headers: this.getHeaders() }
    ).subscribe({
      next: () => {
        this.resendingInviteUserId = null;
        this.notificationService.showSuccess('Invite resent successfully.');
      },
      error: (err) => {
        this.resendingInviteUserId = null;
        this.notificationService.showError(err.error?.error || 'Failed to resend invite.');
      },
    });
  }

  updateCollaboratorRole(c: Collaborator, role: 'viewer' | 'manager'): void {
    this.http.patch<any>(
      `${this.apiUrl}/event-access/${this.selectedEvent.id}/collaborators`,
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
        `${this.apiUrl}/event-access/${this.selectedEvent.id}/collaborators`,
        { headers: this.getHeaders(), body: { user_id: c.user_id } }
      ).subscribe({ next: () => this.loadCollaborators() });
    });
  }

  // ── Brand collaborators ─────────────────────────────────────────────────────

  loadBrandCollaborators(): void {
    this.brandCollabLoading = true;
    this.http.get<{ brandCollaborators: BrandCollab[] }>(
      `${this.apiUrl}/event-brand-collab/${this.selectedEvent.id}/brand-collaborators`,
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
      `${this.apiUrl}/event-brand-collab/${this.selectedEvent.id}/brand-collaborators`,
      { brand_id: this.selectedBrand.id, role: this.brandInviteRole },
      { headers: this.getHeaders() }
    ).subscribe({
      next: () => {
        this.selectedBrand = null;
        this.brandSearchQuery = '';
        this.brandInviteRole = 'viewer';
        this.sendingBrandInvite = false;
        this.loadBrandCollaborators();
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
      `${this.apiUrl}/event-brand-collab/${this.selectedEvent.id}/brand-collaborators/resend`,
      { brand_id: c.brand_id },
      { headers: this.getHeaders() }
    ).subscribe({
      next: () => {
        this.resendingBrandInviteId = null;
        this.notificationService.showSuccess('Invite resent successfully.');
      },
      error: (err) => {
        this.resendingBrandInviteId = null;
        this.notificationService.showError(err.error?.error || 'Failed to resend invite.');
      },
    });
  }

  updateBrandCollabRole(c: BrandCollab, role: 'viewer' | 'manager'): void {
    this.http.patch<any>(
      `${this.apiUrl}/event-brand-collab/${this.selectedEvent.id}/brand-collaborators`,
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

  leaveCollaboration(): void {
    const currentUser = JSON.parse(localStorage.getItem('currentUser') || '{}');
    const brandId = currentUser.brand_id;
    if (!brandId) return;

    this.confirmationService.confirm({
      title: 'Leave event',
      message: `Remove your access to "${this.selectedEvent.title}"? This cannot be undone.`,
      confirmText: 'Leave Event',
      type: 'danger',
    }).then(confirmed => {
      if (!confirmed) return;
      const eventId = this.selectedEvent.id;
      const request$ = currentUser.is_admin
        ? this.http.delete<any>(`${this.apiUrl}/event-brand-collab/${eventId}/brand-collaborators`, { headers: this.getHeaders(), body: { brand_id: brandId } })
        : this.http.delete<any>(`${this.apiUrl}/event-access/${eventId}/leave`, { headers: this.getHeaders() });
      request$.subscribe({
        next: () => {
          this.notificationService.showSuccess('You have left the event.');
          this.eventService.getEvents().subscribe({
            next: (events) => {
              this.eventService.setAvailableEvents(events);
              const first = events[0] ?? null;
              this.eventService.setSelectedEvent(first);
            },
            error: () => {},
          });
        },
        error: () => this.notificationService.showError('Failed to leave event.'),
      });
    });
  }

  removeBrandCollaborator(c: BrandCollab): void {
    this.confirmationService.confirm({
      title: 'Remove brand collaborator',
      message: `Remove ${c.name} from this event?`,
      confirmText: 'Remove',
      type: 'danger',
    }).then(confirmed => {
      if (!confirmed) return;
      this.http.delete<any>(
        `${this.apiUrl}/event-brand-collab/${this.selectedEvent.id}/brand-collaborators`,
        { headers: this.getHeaders(), body: { brand_id: c.brand_id } }
      ).subscribe({ next: () => this.loadBrandCollaborators() });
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
