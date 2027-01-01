import { Component } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterOutlet } from '@angular/router';
import { NavbarComponent } from '../navbar/navbar.component';
import { SidebarComponent } from '../sidebar/sidebar.component';
import { AppNotificationBannerComponent } from '../../components/shared/app-notification-banner/app-notification-banner.component';
import { AiChatComponent } from '../../components/ai-chat/ai-chat.component';
import { SupportChatComponent } from '../../components/support-chat/support-chat.component';
import { SidebarService } from '../../services/sidebar.service';
import { AiChatService } from '../../services/ai-chat.service';
import { SupportChatService } from '../../services/support-chat.service';

/** Everything around the logged-in dashboard pages. app.routes.ts decides which pages are inside it. */
@Component({
  selector: 'app-dashboard-layout',
  imports: [CommonModule, RouterOutlet, NavbarComponent, SidebarComponent, AppNotificationBannerComponent, AiChatComponent, SupportChatComponent],
  templateUrl: './dashboard-layout.component.html',
  styles: ':host { display: block; }'
})
export class DashboardLayoutComponent {
  constructor(
    public sidebarService: SidebarService,
    public aiChatService: AiChatService,
    public supportChatService: SupportChatService
  ) {}
}
