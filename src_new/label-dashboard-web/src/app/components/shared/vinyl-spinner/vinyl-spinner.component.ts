import { Component } from '@angular/core';

/**
 * Spinning vinyl record loader.
 * Uses an inline SVG so it inherits --brand-color from the page's CSS variables.
 * Size is controlled by the host element — apply .vinyl-spinner--xs/sm/md/lg on the host.
 */
@Component({
  selector: 'app-vinyl-spinner',
  standalone: true,
  template: `
    <svg viewBox="0 0 100 100" fill="none" xmlns="http://www.w3.org/2000/svg"
         [attr.width]="null" [attr.height]="null"
         style="width:100%;height:100%;display:block;">
      <defs>
        <!--
          feTurbulence + feDisplacementMap nudges every point by a small
          random offset, turning the perfect circles into wobbly sketchy rings.
          scale="3" keeps it subtle; raise to taste.
        -->
        <filter id="vinyl-rough" x="-15%" y="-15%" width="130%" height="130%">
          <feTurbulence type="turbulence" baseFrequency="0.055" numOctaves="3"
                        seed="7" result="noise"/>
          <feDisplacementMap in="SourceGraphic" in2="noise"
                             scale="3" xChannelSelector="R" yChannelSelector="G"/>
        </filter>
      </defs>

      <g filter="url(#vinyl-rough)"
         stroke="var(--brand-color, #3b82f6)"
         stroke-linecap="round" stroke-linejoin="round">

        <!-- Outer record edge — thicker to anchor the shape -->
        <circle cx="50" cy="50" r="47" stroke-width="2.8"/>

        <!-- Groove rings — progressively thinner inward -->
        <circle cx="50" cy="50" r="40" stroke-width="1.6"/>
        <circle cx="50" cy="50" r="33" stroke-width="1.2"/>
        <circle cx="50" cy="50" r="26" stroke-width="1.0"/>

        <!-- Centre label: filled at low opacity so brand colour shows as a wash -->
        <circle cx="50" cy="50" r="19"
                fill="var(--brand-color, #3b82f6)" fill-opacity="0.18"
                stroke-width="2.0"/>

        <!-- Spindle hole: solid fill -->
        <circle cx="50" cy="50" r="3.8"
                fill="var(--brand-color, #3b82f6)" stroke="none"/>
      </g>
    </svg>
  `,
  styles: [`
    :host {
      display: block;
      /* Default size — override with .vinyl-spinner--xs/sm/md/lg on the host */
      width: 48px;
      height: 48px;
      animation: vinyl-spin 1.8s linear infinite;
    }
    @keyframes vinyl-spin {
      from { transform: rotate(0deg); }
      to   { transform: rotate(360deg); }
    }
  `],
})
export class VinylSpinnerComponent {}
