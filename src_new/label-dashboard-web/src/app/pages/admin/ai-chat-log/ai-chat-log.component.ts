import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { AiChatLogEntry, AiChatService } from '../../../services/ai-chat.service';
import { NotificationService } from '../../../services/notification.service';
import { BreadcrumbComponent } from '../../../shared/breadcrumb/breadcrumb.component';
import { IconComponent } from '../../../components/shared/icon/icon.component';
import { VinylSpinnerComponent } from '../../../components/shared/vinyl-spinner/vinyl-spinner.component';
import { renderChatMarkdown } from '../../../utils/chat-markdown';

interface LogRow extends AiChatLogEntry {
  answerHtml: string;
}

interface LogDay {
  date: string;
  entries: LogRow[];
}

@Component({
  selector: 'app-ai-chat-log',
  standalone: true,
  imports: [CommonModule, FormsModule, BreadcrumbComponent, IconComponent, VinylSpinnerComponent],
  templateUrl: './ai-chat-log.component.html',
  styleUrls: ['./ai-chat-log.component.scss']
})
export class AiChatLogComponent implements OnInit {
  loading = false;
  failed = false;
  limit = 0;
  searchTerm = '';
  days: LogDay[] = [];
  total = 0;
  shown = 0;
  expanded = new Set<string>();
  private entries: LogRow[] = [];

  constructor(private chatService: AiChatService, private notificationService: NotificationService) {}

  ngOnInit(): void {
    this.load();
  }

  load(): void {
    this.loading = true;
    this.failed = false;
    this.chatService.getLog().subscribe({
      next: ({ entries, limit }) => {
        this.entries = entries.map(entry => ({ ...entry, answerHtml: renderChatMarkdown(entry.answer) }));
        this.total = entries.length;
        this.limit = limit;
        this.applySearch();
        this.loading = false;
      },
      error: () => {
        this.failed = true;
        this.loading = false;
        this.notificationService.showError('Could not load the chat log');
      }
    });
  }

  applySearch(): void {
    const term = this.searchTerm.trim().toLowerCase();
    const found = this.entries.filter(entry => !term || `${entry.question}\n${entry.answer}`.toLowerCase().includes(term));
    this.shown = found.length;
    // The API returns the newest day first
    this.days = [];
    for (const entry of found) {
      const day = this.days[this.days.length - 1];
      if (day?.date === entry.logged_on) day.entries.push(entry);
      else this.days.push({ date: entry.logged_on, entries: [entry] });
    }
  }

  toggle(id: string): void {
    if (!this.expanded.delete(id)) this.expanded.add(id);
  }
}
