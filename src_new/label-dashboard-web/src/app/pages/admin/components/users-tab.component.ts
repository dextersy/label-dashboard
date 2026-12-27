import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { AdminService, User, LoginAttempt, AudienceUserRecord } from '../../../services/admin.service';
import { NotificationService } from '../../../services/notification.service';
import { ConfirmationService } from '../../../services/confirmation.service';
import { PaginatedTableComponent, PaginationInfo, TableColumn, TableAction, HeaderAction, SearchFilters, SortInfo } from '../../../components/shared/paginated-table/paginated-table.component';
import { InPageNavComponent, InPageNavTab } from '../../../components/shared/in-page-nav/in-page-nav.component';
import { IconComponent } from '../../../components/shared/icon/icon.component';
import { BrandService } from '../../../services/brand.service';
import { PlanLimitService } from '../../../services/plan-limit.service';

@Component({
    selector: 'app-users-tab',
    imports: [CommonModule, FormsModule, PaginatedTableComponent, InPageNavComponent, IconComponent],
    templateUrl: './users-tab.component.html',
    styleUrl: './users-tab.component.scss'
})
export class UsersTabComponent implements OnInit {
  // Users
  displayUsers: any[] = []; // Transformed users for display
  usersPagination: PaginationInfo | null = null;
  usersLoading: boolean = false;
  usersFilters: any = {};
  usersSort: SortInfo | null = null;
  
  // Login attempts
  loginAttempts: LoginAttempt[] = [];
  displayLoginAttempts: any[] = [];
  loginAttemptsPagination: PaginationInfo | null = null;
  loginAttemptsLoading: boolean = false;
  loginAttemptsFilters: any = {};
  loginAttemptsSort: SortInfo | null = null;
  expandedGroups = new Set<string>();

  // Sidebar navigation
  activeSection: string = 'users';
  isTicketingParentBrand: boolean = false;

  navTabs: InPageNavTab[] = [
    { id: 'users', label: 'Users', icon: 'users' },
    { id: 'login-attempts', label: 'Login Attempts', icon: 'shield' },
  ];

  // Audience users
  audienceUsers: AudienceUserRecord[] = [];
  audiencePagination: PaginationInfo | null = null;
  audienceLoading: boolean = false;
  audienceFilters: any = {};
  audienceSort: SortInfo | null = null;

  audienceColumns: TableColumn[] = [
    { key: 'display_name', label: 'Name', type: 'text', searchable: false, sortable: false, cardHeader: true, renderHtml: true, formatter: (item) => {
      const name = this.getAudienceDisplayName(item);
      const idx = this.getAvatarColorIndex(name);
      const initials = this.getInitials(name);
      return `<span class="avatar-chip"><span class="avatar-chip__circle ac-${idx}">${this.escapeHtml(initials)}</span>${this.escapeHtml(name)}</span>`;
    }},
    { key: 'email_address', label: 'Email Address', type: 'text', searchable: true, sortable: true },
    { key: 'contact_number', label: 'Contact Number', type: 'text', searchable: false, sortable: false },
    { key: 'email_verified', label: 'Verified', type: 'text', searchable: false, sortable: true, renderHtml: true, formatter: (item) => {
      return item.email_verified
        ? `<span class="status-badge status-success">Verified</span>`
        : `<span class="status-badge status-warning">Unverified</span>`;
    }},
    { key: 'points_total', label: 'Points', type: 'text', searchable: false, sortable: true,
      formatter: (item: any) => String(item.points_total ?? 0) },
    { key: 'card_level', label: 'Level', type: 'text', searchable: false, sortable: false, renderHtml: true,
      formatter: (item: any) => {
        const level: string = item.card_level ?? 'Silver';
        const cls = level.toLowerCase();
        return `<span class="status-badge status-${this.escapeHtml(cls)}">${this.escapeHtml(level)}</span>`;
      }},
    { key: 'created_at', label: 'Registered', type: 'date', searchable: false, sortable: true }
  ];

  getAudienceDisplayName(user: AudienceUserRecord): string {
    const parts = [user.first_name, user.last_name].filter(p => !!p);
    return parts.length ? parts.join(' ') : user.email_address;
  }

  setActiveSection(section: string): void {
    this.activeSection = section;
    if (section === 'audiences' && this.audienceUsers.length === 0 && !this.audienceLoading) {
      this.loadAudienceUsers(1);
    }
  }

  // Admin invite modal
  showInviteModal: boolean = false;
  inviteForm = {
    email_address: '',
    first_name: '',
    last_name: ''
  };
  inviteLoading: boolean = false;

  headerActions: HeaderAction[] = [
    {
      icon: 'user-plus',
      label: 'Invite Admin',
      handler: () => this.openInviteModal(),
      type: 'primary',
    }
  ];

  // Table action definitions
  usersActions: TableAction[] = [
    {
      icon: 'shield',
      label: 'Make Admin',
      type: 'primary',
      hidden: (user) => user.is_admin || user.has_pending_invite,
      handler: (user) => this.toggleAdminStatus(user.id)
    },
    {
      icon: 'user',
      label: 'Remove Admin',
      type: 'danger',
      hidden: (user) => !user.is_admin || user.has_pending_invite,
      handler: (user) => this.toggleAdminStatus(user.id)
    },
    {
      icon: 'envelope',
      label: 'Resend Invitation',
      hidden: (user) => !user.has_pending_invite,
      handler: (user) => this.resendInvite(user.id)
    },
    {
      icon: 'ban',
      label: 'Cancel Invitation',
      type: 'danger',
      hidden: (user) => !user.has_pending_invite,
      handler: (user) => this.cancelInvite(user.id)
    }
  ];

  // Table column definitions
  usersColumns: TableColumn[] = [
    { key: 'username', label: 'Username', type: 'text', searchable: true, sortable: true, cardHeader: true, renderHtml: true, formatter: (item) => {
      const name = this.getUserDisplayName(item);
      const idx = this.getAvatarColorIndex(name);
      const initials = this.getInitials(name);
      return `<span class="avatar-chip"><span class="avatar-chip__circle ac-${idx}">${this.escapeHtml(initials)}</span>${this.escapeHtml(item.username)}</span>`;
    }},
    { key: 'first_name', label: 'First Name', type: 'text', searchable: true, sortable: true },
    { key: 'last_name', label: 'Last Name', type: 'text', searchable: true, sortable: true },
    { key: 'email_address', label: 'Email address', type: 'text', searchable: true, sortable: true },
    { key: 'last_logged_in', label: 'Last logged in', type: 'date', searchable: false, sortable: true },
    { key: 'is_admin', label: 'Is administrator', type: 'select', searchable: true, sortable: true, options: [{ value: 'true', label: 'Admin' }, { value: 'false', label: 'Non-admin' }] }
  ];

  loginAttemptsColumns: TableColumn[] = [
    { key: 'username', label: 'Username', type: 'text', searchable: true, sortable: true, renderHtml: true, formatter: (item) => {
      const name = item.name || item.username || '?';
      const idx = this.getAvatarColorIndex(name);
      const initials = this.getInitials(name);
      return `<span class="avatar-chip"><span class="avatar-chip__circle ac-${idx}">${this.escapeHtml(initials)}</span>${this.escapeHtml(item.username)}</span>`;
    }},
    { key: 'name', label: 'Name', type: 'text', searchable: true, sortable: true },
    { key: 'date_and_time', label: 'Time', type: 'date', searchable: true, sortable: true, renderHtml: true,
      formatter: (item: any) => {
        const timeStr = new Date(item.date_and_time).toLocaleString('en-US', {
          month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'
        });
        if (item._isSubRow) return `<span class="login-subrow-indent">↳</span> ${timeStr}`;
        if (item.attempt_count > 1) {
          const isExpanded = this.expandedGroups.has(item._groupKey);
          const badge = isExpanded
            ? `<span class="login-group-badge login-group-badge--expanded">▲ Collapse</span>`
            : `<span class="login-group-badge">(+${item.attempt_count - 1} more)</span>`;
          return `${timeStr} ${badge}`;
        }
        return timeStr;
      }
    },
    { key: 'result', label: 'Result', type: 'text', searchable: true, sortable: true, renderHtml: true, formatter: (item) => {
      const result = item.result;
      if (result === 'Success' || result === 'Successful') {
        return `<span class="status-badge status-success">${this.escapeHtml(result)}</span>`;
      } else if (result === 'Failed') {
        return `<span class="status-badge status-danger">${this.escapeHtml(result)}</span>`;
      }
      return this.escapeHtml(result);
    }},
    { key: 'auth_method', label: 'Method', type: 'text', searchable: false, sortable: true, renderHtml: true, formatter: (item) => {
      if (item.auth_method === 'google') return `<span class="status-badge status-info">Google</span>`;
      if (item.auth_method === 'admin_impersonation') return `<span class="status-badge status-warning">Admin Override</span>`;
      if (item.auth_method === 'email_link') return `<span class="status-badge status-info">Email Link</span>`;
      return `<span class="status-badge status-secondary">Password</span>`;
    }},
    { key: 'remote_ip', label: 'Remote IP', type: 'text', searchable: true, sortable: true }
  ];

  getUserDisplayName(user: any): string {
    const parts = [user.first_name, user.last_name].filter(p => !!p);
    return parts.length ? parts.join(' ') : (user.username || user.email_address || '?');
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

  private escapeHtml(text: string): string {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  constructor(
    private adminService: AdminService,
    private notificationService: NotificationService,
    private confirmationService: ConfirmationService,
    private brandService: BrandService,
    private planLimitService: PlanLimitService,
  ) {}

  ngOnInit(): void {
    this.loadUsers(1, this.usersFilters, this.usersSort);
    this.loadLoginAttempts(1, this.loginAttemptsFilters, this.loginAttemptsSort);

    const settings = this.brandService.getCurrentBrandSettings();
    this.isTicketingParentBrand = settings?.is_ticketing_parent === true;
    this.brandService.brandSettings$.subscribe(s => {
      this.isTicketingParentBrand = s?.is_ticketing_parent === true;
      this.updateNavTabs();
    });
    this.updateNavTabs();
  }

  private updateNavTabs(): void {
    const tabs: InPageNavTab[] = [
      { id: 'users', label: 'Users', icon: 'users' },
      { id: 'login-attempts', label: 'Login Attempts', icon: 'shield' },
    ];
    if (this.isTicketingParentBrand) {
      tabs.push({ id: 'audiences', label: 'Audiences', icon: 'ticket' });
    }
    this.navTabs = tabs;
  }

  // Transform users data for display (called once when data is loaded)
  private transformUsersForDisplay(users: User[]): any[] {
    return users.map(user => ({
      ...user,
      username: user.has_pending_invite ? '(Pending Invite)' : user.username,
      first_name: user.first_name || '-',
      last_name: user.last_name || '-'
    }));
  }

  loadUsers(page: number, filters: any = {}, sort: SortInfo | null = null): void {
    this.usersLoading = true;
    
    this.adminService.getUsers(page, 15, filters, sort?.column, sort?.direction).subscribe({
      next: (response) => {
        this.displayUsers = this.transformUsersForDisplay(response.data);
        this.usersPagination = response.pagination;
        this.usersLoading = false;
      },
      error: (error) => {
        this.notificationService.showError('Error loading users');
        this.usersLoading = false;
      }
    });
  }

  loadLoginAttempts(page: number, filters: any = {}, sort: SortInfo | null = null): void {
    this.loginAttemptsLoading = true;

    this.adminService.getLoginAttempts(page, 15, filters, sort?.column, sort?.direction).subscribe({
      next: (response) => {
        this.loginAttempts = response.data;
        this.expandedGroups.clear();
        this.rebuildDisplayAttempts();
        this.loginAttemptsPagination = response.pagination;
        this.loginAttemptsLoading = false;
      },
      error: () => {
        this.notificationService.showError('Error loading login attempts');
        this.loginAttemptsLoading = false;
      }
    });
  }

  private rebuildDisplayAttempts(): void {
    const result: any[] = [];
    this.loginAttempts.forEach((attempt, i) => {
      const groupKey = `${attempt.username}|${attempt.result}|${attempt.date_and_time}`;
      result.push({ ...attempt, _groupKey: groupKey, _isSubRow: false });
      if (attempt.attempt_count > 1 && this.expandedGroups.has(groupKey)) {
        // all_times[0] is already the latest (shown on the header row); add the rest as sub-rows
        for (let t = 1; t < attempt.all_times.length; t++) {
          result.push({ ...attempt, _groupKey: groupKey, _isSubRow: true, date_and_time: attempt.all_times[t] });
        }
      }
    });
    this.displayLoginAttempts = result;
  }

  onAttemptRowClick(item: any): void {
    if (item._isSubRow || item.attempt_count <= 1) return;
    if (this.expandedGroups.has(item._groupKey)) {
      this.expandedGroups.delete(item._groupKey);
    } else {
      this.expandedGroups.add(item._groupKey);
    }
    this.rebuildDisplayAttempts();
  }

  loginAttemptRowClass = (item: any): string => {
    if (item._isSubRow) return 'login-attempt-subrow';
    if (item.attempt_count > 1) return 'login-attempt-group-header';
    return '';
  };

  toggleAdminStatus(userId: number): void {
    this.adminService.toggleAdminStatus(userId).subscribe({
      next: () => {
        this.loadUsers(this.usersPagination?.current_page || 1);
        this.notificationService.showSuccess('Admin status updated successfully');
      },
      error: (error) => {
        this.notificationService.showError('Error updating admin status');
      }
    });
  }

  // Users table pagination handlers
  onUsersPageChange(page: number): void {
    this.loadUsers(page, this.usersFilters, this.usersSort);
  }

  onUsersFiltersChange(filters: SearchFilters): void {
    this.usersFilters = filters;
    this.loadUsers(1, this.usersFilters, this.usersSort);
  }

  onUsersSortChange(sort: SortInfo | null): void {
    this.usersSort = sort;
    this.loadUsers(this.usersPagination?.current_page || 1, this.usersFilters, this.usersSort);
  }

  // Login attempts table pagination handlers
  onLoginAttemptsPageChange(page: number): void {
    this.loadLoginAttempts(page, this.loginAttemptsFilters, this.loginAttemptsSort);
  }

  onLoginAttemptsFiltersChange(filters: SearchFilters): void {
    this.loginAttemptsFilters = filters;
    this.loadLoginAttempts(1, this.loginAttemptsFilters, this.loginAttemptsSort);
  }

  onLoginAttemptsSortChange(sort: SortInfo | null): void {
    this.loginAttemptsSort = sort;
    this.loadLoginAttempts(this.loginAttemptsPagination?.current_page || 1, this.loginAttemptsFilters, this.loginAttemptsSort);
  }

  // Audience users handlers
  loadAudienceUsers(page: number): void {
    this.audienceLoading = true;
    this.adminService.getAudienceUsers(page, 20, this.audienceFilters, this.audienceSort?.column, this.audienceSort?.direction).subscribe({
      next: (response) => {
        this.audienceUsers = response.data;
        this.audiencePagination = response.pagination;
        this.audienceLoading = false;
      },
      error: () => {
        this.notificationService.showError('Error loading audience users');
        this.audienceLoading = false;
      }
    });
  }

  onAudiencePageChange(page: number): void {
    this.loadAudienceUsers(page);
  }

  onAudienceFiltersChange(filters: SearchFilters): void {
    this.audienceFilters = filters;
    this.loadAudienceUsers(1);
  }

  onAudienceSortChange(sort: SortInfo | null): void {
    this.audienceSort = sort;
    this.loadAudienceUsers(this.audiencePagination?.current_page || 1);
  }

  // Admin invite functions
  async openInviteModal(): Promise<void> {
    const blocked = await this.planLimitService.checkLimit('admin_users');
    if (blocked) return;
    this.showInviteModal = true;
    this.inviteForm = {
      email_address: '',
      first_name: '',
      last_name: ''
    };
  }

  closeInviteModal(): void {
    this.showInviteModal = false;
    this.inviteForm = {
      email_address: '',
      first_name: '',
      last_name: ''
    };
  }

  sendInvite(): void {
    if (!this.inviteForm.email_address.trim()) {
      this.notificationService.showError('Email address is required');
      return;
    }

    this.inviteLoading = true;
    this.adminService.inviteAdmin(this.inviteForm).subscribe({
      next: () => {
        this.notificationService.showSuccess('Admin invitation sent successfully');
        this.closeInviteModal();
        this.loadUsers(this.usersPagination?.current_page || 1);
        this.inviteLoading = false;
      },
      error: (error) => {
        this.inviteLoading = false;
        if (this.planLimitService.handleLimitError(error)) return;
        this.notificationService.showError(error.error?.error || 'Failed to send invitation');
      }
    });
  }

  resendInvite(userId: number): void {
    this.adminService.resendAdminInvite(userId).subscribe({
      next: () => {
        this.notificationService.showSuccess('Admin invitation resent successfully');
      },
      error: (error) => {
        this.notificationService.showError(error.error?.error || 'Failed to resend invitation');
      }
    });
  }

  async cancelInvite(userId: number): Promise<void> {
    const confirmed = await this.confirmationService.confirm({
      title: 'Cancel Admin Invitation',
      message: 'Are you sure you want to cancel this admin invitation?',
      confirmText: 'Cancel Invitation',
      cancelText: 'Keep Invitation',
      type: 'warning'
    });

    if (!confirmed) return;

    this.adminService.cancelAdminInvite(userId).subscribe({
      next: () => {
        this.notificationService.showSuccess('Admin invitation cancelled successfully');
        this.loadUsers(this.usersPagination?.current_page || 1);
      },
      error: (error) => {
        this.notificationService.showError(error.error?.error || 'Failed to cancel invitation');
      }
    });
  }
}