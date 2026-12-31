import { Component, OnInit, OnDestroy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { Subscription } from 'rxjs';
import { AuthService } from '../../services/auth.service';
import { NotificationService } from '../../services/notification.service';
import { CollaborationService } from '../../services/collaboration.service';
import { FundraiserService, Fundraiser } from '../../services/fundraiser.service';

import { FundraiserSelectionComponent } from './components/fundraiser-selection/fundraiser-selection.component';
import { FundraiserDonationsTabComponent } from './components/fundraiser-donations-tab/fundraiser-donations-tab.component';
import { BreadcrumbComponent } from '../../shared/breadcrumb/breadcrumb.component';
import { IconComponent } from '../../components/shared/icon/icon.component';

export type FundraisersTabType = 'donations';

@Component({
  selector: 'app-fundraisers',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    FundraiserSelectionComponent,
    FundraiserDonationsTabComponent,
    BreadcrumbComponent
, IconComponent],
  templateUrl: './fundraisers.component.html',
  styleUrl: './fundraisers.component.scss'
})
export class FundraisersComponent implements OnInit, OnDestroy {
  selectedFundraiser: Fundraiser | null = null;
  activeTab: FundraisersTabType = 'donations';
  isAdmin = false;
  loading = false;

  private subscriptions = new Subscription();

  availableFundraisers: Fundraiser[] = [];

  tabs = [
    { id: 'donations' as FundraisersTabType, label: 'Donations', icon: 'heart' }
  ];

  constructor(
    private authService: AuthService,
    private notificationService: NotificationService,
    private fundraiserService: FundraiserService,
    private collaborationService: CollaborationService,
    private route: ActivatedRoute,
    private router: Router
  ) {}

  ngOnInit(): void {
    this.subscriptions.add(
      this.authService.currentUser.subscribe(user => {
        this.isAdmin = user ? user.is_admin : false;
      })
    );

    this.subscriptions.add(
      this.fundraiserService.selectedFundraiser$.subscribe(fundraiser => {
        if (fundraiser && fundraiser !== this.selectedFundraiser) {
          this.selectedFundraiser = fundraiser;
        }
      })
    );

    this.subscriptions.add(
      this.route.data.subscribe(data => {
        if (data['tab']) {
          this.activeTab = data['tab'] as FundraisersTabType;
        }
      })
    );

    this.loadAvailableFundraisers();
  }

  ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
  }

  loadAvailableFundraisers(): void {
    this.loading = true;

    this.subscriptions.add(
      this.fundraiserService.getFundraisers().subscribe({
        next: (fundraisers) => {
          this.availableFundraisers = fundraisers;

          const currentSelected = this.fundraiserService.getSelectedFundraiser();
          let fundraiserToSelect: Fundraiser | null = null;

          if (currentSelected && fundraisers.find(f => f.id === currentSelected.id)) {
            fundraiserToSelect = fundraisers.find(f => f.id === currentSelected.id) || null;
          }

          if (fundraisers.length > 0 && !fundraiserToSelect) {
            fundraiserToSelect = fundraisers[0];
          }

          // Clears a remembered selection that is no longer accessible
          this.selectedFundraiser = fundraiserToSelect;
          this.fundraiserService.setSelectedFundraiser(fundraiserToSelect);

          this.loading = false;
        },
        error: (error) => {
          console.error('Failed to load fundraisers:', error);
          this.notificationService.showError(error.message || 'Failed to load fundraisers');
          this.loading = false;
        }
      })
    );
  }

  onFundraiserSelection(fundraiser: Fundraiser): void {
    this.selectedFundraiser = fundraiser;
    this.fundraiserService.setSelectedFundraiser(fundraiser);
    this.refreshCurrentTabData();
  }

  async leaveCollaboration(): Promise<void> {
    const left = this.selectedFundraiser;
    if (!left || !(await this.collaborationService.leave('fundraiser', left.id, left.title))) return;

    this.availableFundraisers = this.availableFundraisers.filter(f => f.id !== left.id);
    this.selectedFundraiser = this.availableFundraisers[0] ?? null;
    this.fundraiserService.setSelectedFundraiser(this.selectedFundraiser);
  }

  openCreateFundraiserModal(): void {
    this.router.navigate(['/campaigns/fundraisers/new']);
  }

  setActiveTab(tabId: FundraisersTabType): void {
    this.activeTab = tabId;
    this.router.navigate(['/campaigns/fundraisers', tabId]);
    this.refreshCurrentTabData();
  }

  getTabClass(tabId: FundraisersTabType): string {
    return this.activeTab === tabId ? 'active' : '';
  }

  shouldShowTab(tab: any): boolean {
    return !tab.adminOnly || this.isAdmin;
  }

  onAlertMessage(message: { type: string; text: string }): void {
    if (message.type === 'success') {
      this.notificationService.showSuccess(message.text);
    } else if (message.type === 'error') {
      this.notificationService.showError(message.text);
    } else if (message.type === 'info') {
      this.notificationService.showInfo(message.text);
    }
  }

  private refreshCurrentTabData(): void {
    setTimeout(() => {
      this.fundraiserService.triggerDataRefresh();
    }, 100);
  }
}
