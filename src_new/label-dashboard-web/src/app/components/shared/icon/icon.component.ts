import { Component, Input, HostBinding, OnChanges, inject, booleanAttribute, isDevMode } from '@angular/core';
import { CommonModule } from '@angular/common';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { ICON_REGISTRY } from './icon.registry';

@Component({
  selector: 'app-icon',
  standalone: true,
  imports: [CommonModule],
  template: '',
  styles: [`
    :host {
      display: inline-flex;
      align-items: center;
      vertical-align: -0.125em;
      margin-right: 0.3em;
    }
    :host(.icon-only) {
      margin-right: 0;
    }
    /* Spin only the SVG, not the host, so adjacent text doesn't shift */
    :host(.tw-animate-spin) {
      animation: none !important;
    }
    :host(.tw-animate-spin) svg {
      animation: icon-spin 1s linear infinite;
    }
    @keyframes icon-spin {
      from { transform: rotate(0deg); }
      to   { transform: rotate(360deg); }
    }
  `]
})
export class IconComponent implements OnChanges {
  @Input() name: string = '';
  @Input() size: number | null = null;
  @Input({ transform: booleanAttribute }) @HostBinding('class.icon-only') iconOnly: boolean = false;

  @HostBinding('innerHTML') html: SafeHtml = '';

  private sanitizer = inject(DomSanitizer);

  ngOnChanges(): void {
    const inner = ICON_REGISTRY[this.name];
    if (!inner) {
      if (this.name && isDevMode()) console.warn(`<app-icon>: there is no icon named "${this.name}"`);
      this.html = '';
      return;
    }
    const dim = this.size != null ? `${this.size}` : '1em';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${dim}" height="${dim}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" shape-rendering="geometricPrecision">${inner}</svg>`;
    this.html = this.sanitizer.bypassSecurityTrustHtml(svg);
  }
}
