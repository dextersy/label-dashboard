import { ViewportScroller } from '@angular/common';
import { Component, OnInit } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Meta, Title } from '@angular/platform-browser';

@Component({
  selector: 'app-privacy',
  imports: [RouterLink],
  templateUrl: './privacy.component.html',
})
export class PrivacyComponent implements OnInit {
  lastUpdated = 'December 2026';

  constructor(private titleService: Title, private meta: Meta, scroller: ViewportScroller) {
    scroller.setOffset([0, 80]); // so links to a section don't put its heading behind the menu bar
  }

  ngOnInit(): void {
    this.titleService.setTitle('Privacy Policy | Spindly');
    this.meta.updateTag({ name: 'description', content: 'Spindly Privacy Policy — how we collect, use, and protect your personal data.' });
    this.meta.updateTag({ name: 'robots', content: 'noindex' });
  }
}
