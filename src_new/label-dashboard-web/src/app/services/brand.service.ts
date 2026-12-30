import { Injectable } from '@angular/core';
import { BehaviorSubject, Observable } from 'rxjs';
import { ApiService } from './api.service';

export interface ArtistCustomField {
  key: string;
  label: string;
  type: 'text' | 'textarea' | 'number' | 'select' | 'array';
  required?: boolean;
  options?: string[];
}

export interface BrandSettings {
  id: number | null;
  name: string;
  logo_url?: string;
  brand_color: string;
  brand_website?: string;
  favicon_url?: string;
  domain?: string;
  release_submission_url?: string;
  catalog_prefix?: string;
  feature_music_workspace?: boolean;
  feature_merch_workspace?: boolean;
  feature_campaigns_workspace?: boolean;
  feature_sublabels?: boolean;
  feature_artist_profiles?: boolean;
  feature_music_releases?: boolean;
  feature_events?: boolean;
  feature_fundraisers?: boolean;
  feature_press_campaigns?: boolean;
  feature_sync_licensing?: boolean;
  is_ticketing_parent?: boolean;
  artist_custom_fields?: ArtistCustomField[];
}

export type BrandFeature = Extract<keyof BrandSettings, `feature_${string}`>;

export interface BrandApiResponse {
  domain: string;
  brand: {
    id: number;
    name: string;
    logo_url?: string;
    brand_color: string;
    brand_website?: string;
    favicon_url?: string;
    release_submission_url?: string;
    catalog_prefix?: string;
    feature_music_workspace?: boolean;
    feature_merch_workspace?: boolean;
    feature_campaigns_workspace?: boolean;
    feature_sublabels?: boolean;
    feature_artist_profiles?: boolean;
    feature_music_releases?: boolean;
    feature_events?: boolean;
    feature_fundraisers?: boolean;
    feature_press_campaigns?: boolean;
    feature_sync_licensing?: boolean;
    is_ticketing_parent?: boolean;
    artist_custom_fields?: ArtistCustomField[];
  };
}

function contrastWithWhite(rgb: number[]): number {
  const [r, g, b] = rgb.map(value => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05);
}

@Injectable({
  providedIn: 'root'
})
export class BrandService {
  private brandSettingsSubject = new BehaviorSubject<BrandSettings | null>(null);
  public brandSettings$ = this.brandSettingsSubject.asObservable();

  constructor(private apiService: ApiService) {
    this.loadBrandSettingsFromStorage();
  }

  private loadBrandSettingsFromStorage(): void {
    const stored = localStorage.getItem('brand_settings');
    if (stored) {
      try {
        const brandSettings = JSON.parse(stored);
        this.brandSettingsSubject.next(brandSettings);
      } catch (error) {
        console.error('Error parsing stored brand settings:', error);
      }
    }
  }

  loadBrandByDomain(domain?: string): Observable<BrandSettings> {
    const currentDomain = domain || window.location.hostname;
    
    return new Observable(observer => {
      this.apiService.getBrandByDomain(currentDomain).subscribe({
        next: (response: BrandApiResponse) => {
          const brandSettings: BrandSettings = {
            id: response.brand.id,
            name: response.brand.name,
            logo_url: response.brand.logo_url,
            brand_color: response.brand.brand_color,
            brand_website: response.brand.brand_website,
            favicon_url: response.brand.favicon_url,
            domain: response.domain,
            release_submission_url: response.brand.release_submission_url,
            catalog_prefix: response.brand.catalog_prefix,
            feature_music_workspace: response.brand.feature_music_workspace,
            feature_merch_workspace: response.brand.feature_merch_workspace,
            feature_campaigns_workspace: response.brand.feature_campaigns_workspace,
            feature_sublabels: response.brand.feature_sublabels,
            feature_artist_profiles: response.brand.feature_artist_profiles,
            feature_music_releases: response.brand.feature_music_releases,
            feature_events: response.brand.feature_events,
            feature_fundraisers: response.brand.feature_fundraisers,
            feature_press_campaigns: response.brand.feature_press_campaigns,
            feature_sync_licensing: response.brand.feature_sync_licensing,
            is_ticketing_parent: response.brand.is_ticketing_parent,
            artist_custom_fields: response.brand.artist_custom_fields || []
          };
          localStorage.setItem('brand_settings', JSON.stringify(brandSettings));
          this.brandSettingsSubject.next(brandSettings);
          observer.next(brandSettings);
          observer.complete();
        },
        error: (error) => {
          console.error('Error loading brand settings:', error);
          observer.error(error);
        }
      });
    });
  }

  static setCssVars(brandColor: string): void {
    document.documentElement.style.setProperty('--brand-color', brandColor);
    const hex = brandColor.replace('#', '');
    const r = parseInt(hex.substring(0, 2), 16);
    const g = parseInt(hex.substring(2, 4), 16);
    const b = parseInt(hex.substring(4, 6), 16);
    const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    document.documentElement.style.setProperty('--brand-color-text', luminance > 0.5 ? '#1a1a1a' : '#ffffff');
    // Adjusted color for text/icons/buttons on light backgrounds: darken by 40% if too light,
    // preserving hue (e.g. light pink → deeper pink, white → #999). Keeps brand identity while
    // ensuring the color is distinguishable from the white background.
    const hex6 = (rv: number, gv: number, bv: number) =>
      `#${rv.toString(16).padStart(2, '0')}${gv.toString(16).padStart(2, '0')}${bv.toString(16).padStart(2, '0')}`;
    if (luminance > 0.85) {
      const scale = 0.7;
      document.documentElement.style.setProperty('--brand-color-adjusted',
        hex6(Math.round(r * scale), Math.round(g * scale), Math.round(b * scale)));
    } else {
      document.documentElement.style.setProperty('--brand-color-adjusted', brandColor);
    }

    // For fine lines and headline text on white. Same as the label color, unless that is too light to see:
    // then it is darkened until its contrast with white is at least 3:1.
    let strong = [r, g, b];
    while (contrastWithWhite(strong) < 3) {
      strong = strong.map(c => Math.floor(c * 0.96));
    }
    document.documentElement.style.setProperty('--brand-color-strong', hex6(strong[0], strong[1], strong[2]));

    // Precomputed tints (brand color blended with white) for gradient usage
    document.documentElement.style.setProperty('--brand-color-rgb', `${r}, ${g}, ${b}`);
    const tint = (c: number, a: number) => Math.round(c * a + 255 * (1 - a));
    document.documentElement.style.setProperty('--brand-color-tint-8',  hex6(tint(r, 0.08), tint(g, 0.08), tint(b, 0.08)));
    document.documentElement.style.setProperty('--brand-color-tint-14', hex6(tint(r, 0.14), tint(g, 0.14), tint(b, 0.14)));
    document.documentElement.style.setProperty('--brand-color-tint-20', hex6(tint(r, 0.20), tint(g, 0.20), tint(b, 0.20)));
    document.documentElement.style.setProperty('--brand-color-tint-22', hex6(tint(r, 0.22), tint(g, 0.22), tint(b, 0.22)));
    document.documentElement.style.setProperty('--brand-color-tint-30', hex6(tint(r, 0.30), tint(g, 0.30), tint(b, 0.30)));
    document.documentElement.style.setProperty('--brand-color-tint-38', hex6(tint(r, 0.38), tint(g, 0.38), tint(b, 0.38)));
  }

  getCurrentBrandSettings(): BrandSettings | null {
    return this.brandSettingsSubject.value;
  }

  /**
   * Whether the label can use a feature. The API works this out from the label's plan and its parent label's
   * overrides, so always use this instead of the plan. Off until the settings have loaded.
   */
  isFeatureOn(feature: BrandFeature): boolean {
    return this.getCurrentBrandSettings()?.[feature] === true;
  }

  clearBrandSettings(): void {
    localStorage.removeItem('brand_settings');
    this.brandSettingsSubject.next(null);
  }

  refreshBrandSettings(): Observable<BrandSettings> {
    // Refresh brand settings from the server and update all subscribers
    return this.loadBrandByDomain();
  }

  updateBrandSettings(updatedSettings: BrandSettings): void {
    // Callers don't pass every field (such as the features), so keep the others
    const settings = { ...this.getCurrentBrandSettings(), ...updatedSettings };
    localStorage.setItem('brand_settings', JSON.stringify(settings));
    this.brandSettingsSubject.next(settings);
  }
}
