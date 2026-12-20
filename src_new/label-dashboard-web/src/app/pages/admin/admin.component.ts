import { Component, OnInit, OnDestroy } from '@angular/core';
import { Subscription } from 'rxjs';
import { CommonModule } from '@angular/common';
import { ActivatedRoute } from '@angular/router';
import { BreadcrumbComponent } from '../../shared/breadcrumb/breadcrumb.component';
import { SummaryViewTabComponent } from './components/summary-view-tab.component';
import { BalanceSummaryTabComponent } from './components/balance-summary-tab.component';
import { BulkAddEarningsTabComponent } from './components/bulk-add-earnings-tab.component';
import { UsersTabComponent } from './components/users-tab.component';
import { ToolsTabComponent } from './components/tools-tab.component';
import { PaymentsRoyaltiesTabComponent } from './components/payments-royalties-tab.component';
import { RecuperableExpenseTabComponent } from './components/recuperable-expense-tab.component';

@Component({
    selector: 'app-admin',
    imports: [
        CommonModule,
        BreadcrumbComponent,
        SummaryViewTabComponent,
        BalanceSummaryTabComponent,
        BulkAddEarningsTabComponent,
        UsersTabComponent,
        ToolsTabComponent,
        PaymentsRoyaltiesTabComponent,
        RecuperableExpenseTabComponent
    ],
    templateUrl: './admin.component.html',
    styleUrl: './admin.component.scss'
})
export class AdminComponent implements OnInit, OnDestroy {
  activeTab: string = 'reports-music-earnings';
  private routeSubscription = new Subscription();

  constructor(private route: ActivatedRoute) {}

  ngOnInit(): void {
    // Subscribe to route data changes to get the active tab
    this.routeSubscription.add(
      this.route.data.subscribe(data => {
        if (data['tab']) {
          this.activeTab = data['tab'];
        }
      })
    );
  }

  ngOnDestroy(): void {
    this.routeSubscription.unsubscribe();
  }
}