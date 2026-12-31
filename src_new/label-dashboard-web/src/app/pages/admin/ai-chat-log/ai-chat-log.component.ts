import { Component } from '@angular/core';
import { AiChatService } from '../../../services/ai-chat.service';
import { CsvService } from '../../../services/csv.service';
import { NotificationService } from '../../../services/notification.service';
import { BreadcrumbComponent } from '../../../shared/breadcrumb/breadcrumb.component';
import { IconComponent } from '../../../components/shared/icon/icon.component';
import { VinylSpinnerComponent } from '../../../components/shared/vinyl-spinner/vinyl-spinner.component';

/** Spreadsheets run text that starts like this as a formula. An apostrophe in front keeps it as text. */
function asText(value: string): string {
  return /^\s*[=+\-@]/.test(value) ? `'${value}` : value;
}

@Component({
  selector: 'app-ai-chat-log',
  standalone: true,
  imports: [BreadcrumbComponent, IconComponent, VinylSpinnerComponent],
  templateUrl: './ai-chat-log.component.html'
})
export class AiChatLogComponent {
  downloading = false;

  constructor(
    private chatService: AiChatService,
    private csvService: CsvService,
    private notificationService: NotificationService
  ) {}

  download(): void {
    this.downloading = true;
    this.chatService.getLog().subscribe({
      next: ({ entries }) => {
        this.downloading = false;
        if (!entries.length) {
          this.notificationService.showInfo('Nothing has been logged yet');
          return;
        }
        this.csvService.downloadCsv({
          filename: `ask-spindly-log-${new Date().toLocaleDateString('en-CA')}.csv`,
          headers: ['Date', 'Question', 'Answer'],
          data: entries.map(entry => [entry.logged_on, asText(entry.question), asText(entry.answer)])
        });
      },
      error: () => {
        this.downloading = false;
        this.notificationService.showError('Could not download the chat log');
      }
    });
  }
}
