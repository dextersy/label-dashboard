import { Component, OnInit } from '@angular/core';
import { Subscription } from 'rxjs';
import { PaginatedTableComponent, PaginationInfo, SearchFilters, TableColumn } from '../../../components/shared/paginated-table/paginated-table.component';
import { NotificationService } from '../../../services/notification.service';
import { SecurityLogEntry, SecurityLogService } from '../../../services/security-log.service';
import { BreadcrumbComponent } from '../../../shared/breadcrumb/breadcrumb.component';

const CATEGORIES: Record<SecurityLogEntry['category'], string> = {
  view: 'Viewed',
  export: 'Exported',
  change: 'Changed',
  denied: 'Denied',
  login: 'Sign-in'
};

@Component({
  selector: 'app-security-log',
  standalone: true,
  imports: [BreadcrumbComponent, PaginatedTableComponent],
  templateUrl: './security-log.component.html'
})
export class SecurityLogComponent implements OnInit {
  entries: SecurityLogEntry[] = [];
  pagination: PaginationInfo | null = null;
  loading = false;
  private filters: SearchFilters = {};
  private request?: Subscription;

  columns: TableColumn[] = [
    {
      key: 'logged_at', label: 'Time', type: 'date', searchable: true, cardHeader: true,
      formatter: item => new Date(item.logged_at).toLocaleString('en-US', { timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'medium' })
    },
    { key: 'user', label: 'User', searchable: true, formatter: item => item.user || (item.user_id ? `Deleted user ${item.user_id}` : '-') },
    { key: 'brand', label: 'Label', searchable: true, formatter: item => item.brand || '-' },
    {
      key: 'category', label: 'Type', type: 'select', searchable: true,
      options: Object.entries(CATEGORIES).map(([value, label]) => ({ value, label })),
      formatter: item => CATEGORIES[item.category as SecurityLogEntry['category']] || item.category
    },
    { key: 'action', label: 'What', searchable: true, formatter: item => item.action.replace(/_/g, ' ') },
    {
      key: 'path', label: 'Record', searchable: true, maxWidth: '260px',
      formatter: item => [item.path, item.details].filter(Boolean).join(' · ') || '-'
    },
    { key: 'ip', label: 'IP address', searchable: true, formatter: item => item.ip || '-' },
    { key: 'user_agent', label: 'Browser', maxWidth: '260px', formatter: item => item.user_agent || '-' }
  ];

  constructor(
    private securityLogService: SecurityLogService,
    private notificationService: NotificationService
  ) {}

  ngOnInit(): void {
    this.load(1);
  }

  onFiltersChange(filters: SearchFilters): void {
    // The table shows names without the underscores they are saved with
    this.filters = { ...filters, action: (filters['action'] || '').trim().replace(/\s+/g, '_') };
    this.load(1);
  }

  load(page: number): void {
    this.request?.unsubscribe(); // an older, slower reply must not replace this one
    this.loading = true;
    this.request = this.securityLogService.getLog(page, this.filters).subscribe({
      next: ({ data, pagination }) => {
        this.entries = data;
        this.pagination = pagination;
        this.loading = false;
      },
      error: () => {
        this.loading = false;
        this.notificationService.showError('Could not load the security log');
      }
    });
  }
}
