import { Component, Input, Output, EventEmitter, OnChanges, SimpleChanges } from '@angular/core';
import { CommonModule } from '@angular/common';
import { firstValueFrom } from 'rxjs';
import { AdminService } from '../../../services/admin.service';
import { NotificationService } from '../../../services/notification.service';
import { ConfirmationService } from '../../../services/confirmation.service';
import { PaginatedTableComponent, PaginationInfo, TableColumn, TableAction, HeaderAction, SearchFilters } from '../../../components/shared/paginated-table/paginated-table.component';
import { IconComponent } from '../../../components/shared/icon/icon.component';

export interface SublabelPayment {
  id: number;
  description?: string;
  amount: number;
  date_paid: string;
  payment_processing_fee?: number;
  reference_number?: string;
  status?: string;
  failure_reason?: string;

  // Legacy fields
  paid_thru_type?: string;
  paid_thru_account_name?: string;
  paid_thru_account_number?: string;

  // New fields
  payment_method_id?: number;
  paymentMethod?: {
    id: number;
    type: string;
    account_name: string;
    account_number_or_email: string;
  };
}

@Component({
    selector: 'app-sublabel-payments-modal',
    imports: [CommonModule, PaginatedTableComponent, IconComponent],
    templateUrl: './sublabel-payments-modal.component.html',
    styleUrls: ['./sublabel-payments-modal.component.scss']
})
export class SublabelPaymentsModalComponent implements OnChanges {
  @Input() show: boolean = false;
  @Input() brandId: number | null = null;
  @Input() brandName: string = '';
  @Output() close = new EventEmitter<void>();

  payments: SublabelPayment[] = [];
  pagination: PaginationInfo | null = null;
  loading: boolean = false;
  sortInfo: { column: string; direction: 'asc' | 'desc' } | null = null;
  totalAmount: number = 0;
  totalProcessingFees: number = 0;

  columns: TableColumn[] = [
    { key: 'date_paid', label: 'Date', type: 'date', sortable: true, searchable: false, mobileGroup: 'summary', maxWidth: '100px' },
    {
      key: 'description',
      label: 'Description / Account',
      type: 'text',
      sortable: true,
      searchable: false,
      mobileGroup: 'summary',
      mobileGroupMain: true,
      renderHtml: true,
      formatter: (payment: SublabelPayment) => {
        const desc = payment.description ? this.escapeHtml(payment.description) : '<span class="tw-text-gray-400 tw-italic">—</span>';
        const account = this.getPaymentMethodDisplay(payment);
        const accountHtml = account !== 'N/A'
          ? `<br><span class="tw-text-xs tw-text-gray-400">${this.escapeHtml(account)}</span>`
          : '';
        return `${desc}${accountHtml}`;
      }
    },
    { key: 'amount', label: 'Amount', type: 'number', sortable: true, searchable: false, align: 'right', maxWidth: '90px' },
    { key: 'payment_processing_fee', label: 'Fee', type: 'number', sortable: true, searchable: false, align: 'right', maxWidth: '70px' },
    {
      key: 'status',
      label: 'Status',
      type: 'select',
      options: [
        { value: 'succeeded', label: 'Succeeded' },
        { value: 'pending', label: 'Pending' },
        { value: 'failed', label: 'Failed' }
      ],
      sortable: true,
      searchable: false,
      renderHtml: true,
      maxWidth: '90px',
      mobileGroup: 'summary',
      formatter: (payment: SublabelPayment) => this.formatStatus(payment.status, payment.failure_reason)
    }
  ];

  get headerActions(): HeaderAction[] {
    return [{
      icon: () => this.loading ? 'spinner' : 'refresh',
      label: '',
      handler: () => this.loadPayments(this.pagination?.current_page ?? 1),
      type: 'secondary',
      title: 'Refresh payments',
      disabled: () => this.loading,
    }];
  }

  rowActions: TableAction[] = [
    {
      icon: 'check-circle',
      label: 'Mark as succeeded',
      type: 'secondary',
      hidden: (payment: SublabelPayment) => payment.status === 'succeeded',
      handler: (payment: SublabelPayment) => this.updateStatus(payment, 'succeeded')
    },
    {
      icon: 'ban',
      label: 'Void payment',
      type: 'danger',
      hidden: (payment: SublabelPayment) => payment.status === 'failed',
      handler: (payment: SublabelPayment) => this.updateStatus(payment, 'failed')
    }
  ];

  constructor(
    private adminService: AdminService,
    private notificationService: NotificationService,
    private confirmationService: ConfirmationService
  ) {}

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['show'] && this.show && this.brandId) {
      this.loadPayments(1);
    }
    if (changes['show'] && !this.show) {
      this.payments = [];
      this.pagination = null;
      this.sortInfo = null;
      this.totalAmount = 0;
      this.totalProcessingFees = 0;
    }
  }

  async loadPayments(page: number = 1): Promise<void> {
    if (!this.brandId) return;

    this.loading = true;
    try {
      const response = await firstValueFrom(
        this.adminService.getSublabelPayments(
          this.brandId, page, 10,
          this.sortInfo?.column,
          this.sortInfo?.direction
        )
      );
      this.payments = response.payments || [];
      this.pagination = response.pagination || null;
      this.totalAmount = response.totalAmount || 0;
      this.totalProcessingFees = response.totalProcessingFees || 0;
    } catch {
      this.notificationService.showError('Failed to load payments');
    } finally {
      this.loading = false;
    }
  }

  async onSortChange(sort: { column: string; direction: 'asc' | 'desc' } | null): Promise<void> {
    this.sortInfo = sort;
    await this.loadPayments(1);
  }

  async updateStatus(payment: SublabelPayment, status: 'succeeded' | 'failed'): Promise<void> {
    if (!this.brandId) return;

    let sendNotification = false;
    if (status === 'succeeded') {
      const confirmed = await this.confirmationService.confirm({
        title: 'Mark as succeeded',
        message: 'Are you sure you want to mark this payment as succeeded?',
        confirmText: 'Mark as succeeded',
        cancelText: 'Cancel',
        type: 'info'
      });
      if (!confirmed) return;

      sendNotification = await this.confirmationService.confirm({
        title: 'Send payment notification',
        message: `Send a payment notification email to ${this.brandName}?`,
        confirmText: 'Yes, send email',
        cancelText: 'No, skip',
        type: 'info'
      });
    }

    try {
      await firstValueFrom(this.adminService.updateSublabelPaymentStatus(this.brandId, payment.id, status, sendNotification));
      this.notificationService.showSuccess(status === 'succeeded' ? 'Payment marked as succeeded' : 'Payment voided');
      await this.loadPayments(this.pagination?.current_page ?? 1);
    } catch {
      this.notificationService.showError('Failed to update payment status');
    }
  }

  onClose(): void {
    this.close.emit();
  }

  onBackdropClick(event: Event): void {
    if (event.target === event.currentTarget) {
      this.onClose();
    }
  }

  getPaymentMethodDisplay(payment: SublabelPayment): string {
    if (payment.paymentMethod) {
      return `${payment.paymentMethod.type} - ${payment.paymentMethod.account_name}`;
    }
    if (payment.paid_thru_type) {
      const accountName = payment.paid_thru_account_name || '';
      return payment.paid_thru_type + (accountName ? ` - ${accountName}` : '');
    }
    return 'N/A';
  }

  formatStatus(status: string | undefined, failureReason?: string): string {
    switch (status) {
      case 'pending': return '<span class="status-badge status-warning">Pending</span>';
      case 'failed': {
        let html = '<span class="status-badge status-danger">Failed</span>';
        if (failureReason) {
          html += `<br><span class="payment-failure-reason">${this.escapeHtml(failureReason)}</span>`;
        }
        return html;
      }
      case 'succeeded':
      default:        return '<span class="status-badge status-success">Succeeded</span>';
    }
  }

  private escapeHtml(text: string): string {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }
}
