import { Component, OnInit } from '@angular/core';
import { Subscription } from 'rxjs';
import { HeaderAction, PaginatedTableComponent, PaginationInfo, SearchFilters, TableColumn } from '../../../components/shared/paginated-table/paginated-table.component';
import { asText, CsvService } from '../../../services/csv.service';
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

/** For example "Chrome on Windows". The order matters: most browsers also name the ones they are based on. */
function shortBrowser(userAgent: string | null): string {
  if (!userAgent) return '-';
  const find = (names: [RegExp, string][]) => names.find(([pattern]) => pattern.test(userAgent))?.[1];
  const browser = find([[/Edg/, 'Edge'], [/OPR\//, 'Opera'], [/Firefox|FxiOS/, 'Firefox'], [/Chrome|CriOS/, 'Chrome'], [/Safari/, 'Safari']]);
  const system = find([[/iPhone|iPad/, 'iOS'], [/Android/, 'Android'], [/Windows/, 'Windows'], [/Mac OS X/, 'Mac'], [/Linux/, 'Linux']]);
  if (!browser) return userAgent.slice(0, 40); // scripts and tools, which are worth noticing
  return system ? `${browser} on ${system}` : browser;
}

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
      key: 'path', label: 'Record', searchable: true,
      formatter: item => [item.path, item.details].filter(Boolean).join(' · ') || '-'
    },
    { key: 'ip', label: 'IP address', searchable: true, formatter: item => item.ip || '-' },
    { key: 'user_agent', label: 'Browser', searchable: false, formatter: item => shortBrowser(item.user_agent) }
  ];

  downloading = false;
  headerActions: HeaderAction[] = [{
    icon: () => this.downloading ? 'spinner' : 'download',
    label: () => this.downloading ? 'Downloading...' : 'Download CSV',
    title: 'Download the latest 2,500 entries that match your search',
    type: 'secondary',
    disabled: () => this.downloading,
    handler: () => this.download()
  }];

  constructor(
    private securityLogService: SecurityLogService,
    private csvService: CsvService,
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

  download(): void {
    this.downloading = true;
    this.securityLogService.getForExport(this.filters).subscribe({
      next: ({ data }) => {
        this.downloading = false;
        if (!data.length) {
          this.notificationService.showInfo('No entries to download');
          return;
        }
        this.csvService.downloadCsv({
          filename: `security-log-${new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' })}.csv`,
          headers: ['Time (Manila)', 'User', 'User ID', 'Label', 'Type', 'What', 'Record', 'Details', 'IP address', 'Browser'],
          data: data.map(entry => [
            new Date(entry.logged_at).toLocaleString('sv-SE', { timeZone: 'Asia/Manila' }), // 2027-01-31 18:05:00, which sorts
            entry.user, entry.user_id, entry.brand, CATEGORIES[entry.category] || entry.category,
            entry.action.replace(/_/g, ' '), entry.path, entry.details, entry.ip, entry.user_agent
          ].map(value => typeof value === 'string' ? asText(value) : value))
        });
      },
      error: () => {
        this.downloading = false;
        this.notificationService.showError('Could not download the security log');
      }
    });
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
