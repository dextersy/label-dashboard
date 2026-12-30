import { Component, Input } from '@angular/core';
import { CommonModule } from '@angular/common';

export type SketchName = 'lock' | 'globe' | 'envelope';

/**
 * Large scribbled drawing for a standalone page, in the style of Spindly's hand-drawn records and in the label
 * color. Set the width where it is used. Only decoration: the page's heading must say the same.
 * For anything smaller than about 100px, use <app-icon>.
 */
@Component({
  selector: 'app-sketch',
  standalone: true,
  imports: [CommonModule],
  template: `
    <svg [attr.viewBox]="name === 'envelope' ? '0 38 200 146' : '0 0 200 200'" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" [ngSwitch]="name">
      <defs>
        <filter id="sketchWobble" x="-10%" y="-10%" width="120%" height="120%">
          <feTurbulence type="fractalNoise" baseFrequency="0.022" numOctaves="2" seed="7" result="noise"/>
          <feDisplacementMap in="SourceGraphic" in2="noise" scale="7"/>
        </filter>
      </defs>
      <g filter="url(#sketchWobble)">
        <g *ngSwitchCase="'lock'">
          <path class="tint" d="M42 92 C80 86 124 88 160 91 C165 118 164 150 158 178 C120 185 78 184 44 179 C36 150 36 120 42 92Z"/>
          <path d="M60 100 C54 62 62 20 102 18 C142 17 148 58 142 97"/>
          <path d="M77 93 C73 66 78 37 102 36 C126 35 130 64 125 94"/>
          <path d="M36 95 C80 84 126 88 165 92 C169 120 166 152 159 180 C120 187 78 186 43 180 C35 150 35 116 44 88"/>
          <path class="solid" d="M101 122 C113 121 116 135 107 140 L111 160 L93 161 L96 140 C86 135 89 122 101 122Z"/>
          <path class="hatch" d="M128 174 L156 142 M139 175 L157 155 M121 170 L155 128 M124 154 L153 117 M131 133 L149 112"/>
          <path class="hatch" d="M50 105 L64 101 M49 116 L73 109 M50 127 L68 122"/>
          <path class="thin" d="M65 72 L72 66 M65 60 L74 52 M69 48 L79 40"/>
          <path d="M172 50 L184 42 M176 66 L191 66 M28 52 L17 44 M25 67 L10 69"/>
        </g>
        <g *ngSwitchCase="'globe'">
          <circle class="tint" cx="96" cy="108" r="68"/>
          <path d="M92 38 C48 38 24 74 27 112 C31 152 62 178 101 176 C142 174 167 143 164 104 C161 66 130 37 86 41"/>
          <path d="M98 38 C62 58 58 152 96 177 M92 39 C134 62 136 150 100 178"/>
          <path d="M27 106 C70 116 122 115 166 101 M37 71 C72 82 118 82 150 68 M36 146 C72 134 118 134 154 141"/>
          <path class="hatch" d="M108 166 L136 128 M121 166 L151 122 M135 159 L157 126 M105 152 L125 124"/>
          <path class="hatch" d="M45 85 L58 63 M53 90 L70 58 M65 90 L78 66"/>
          <circle class="paper" cx="156" cy="50" r="33"/>
          <path d="M158 17 C137 16 122 32 124 51 C126 72 142 84 160 82 C180 79 190 64 188 47 C185 28 172 16 152 18"/>
          <path d="M144 43 C143 27 169 27 168 43 C167 54 155 53 156 64"/>
          <circle class="solid" cx="156" cy="72" r="1.6"/>
        </g>
        <g *ngSwitchCase="'envelope'">
          <path class="tint" d="M20 58 C70 52 130 51 176 55 C180 88 179 122 174 154 C124 160 72 160 24 155 C18 122 17 90 20 58Z"/>
          <path d="M15 60 C70 50 130 50 181 56 C184 90 181 122 175 155 C124 162 72 162 23 156 C16 122 16 88 23 53"/>
          <path d="M20 60 C48 84 72 106 96 118 C104 121 110 114 118 107 L178 57"/>
          <path d="M25 154 L77 106 M172 152 L122 105"/>
          <path class="hatch" d="M44 150 L74 122 M58 152 L85 125 M74 152 L95 130 M89 153 L104 135"/>
          <path class="hatch" d="M78 62 L88 72 M91 61 L105 76 M105 61 L118 74 M119 60 L128 69"/>
          <circle class="paper" cx="162" cy="146" r="28"/>
          <path d="M164 117 C146 116 132 130 134 148 C136 165 150 175 166 173 C182 170 192 157 189 142 C187 127 175 117 158 119"/>
          <path d="M151 135 C158 143 166 150 174 158 M174 134 C166 142 158 150 150 158"/>
        </g>
      </g>
    </svg>
  `,
  styles: [`
    :host { display: block; }
    svg { display: block; width: 100%; height: auto; }
    path, circle {
      fill: none;
      stroke: var(--brand-color-adjusted, #475569);
      stroke-width: 4.5;
      stroke-linecap: round;
      stroke-linejoin: round;
    }
    .hatch { stroke-width: 3.4; }
    .thin { stroke-width: 2.6; }
    .tint { stroke: none; fill: color-mix(in srgb, var(--brand-color-adjusted, #475569) 12%, #ffffff); }
    .paper { stroke: none; fill: #ffffff; }
    .solid { fill: var(--brand-color-adjusted, #475569); }
  `]
})
export class SketchComponent {
  @Input({ required: true }) name!: SketchName;
}
