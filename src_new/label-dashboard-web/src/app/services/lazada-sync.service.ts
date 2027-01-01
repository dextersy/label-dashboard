import { Injectable } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Observable } from 'rxjs';
import { environment } from '../../environments/environment';

export interface LazadaListItem {
  item_id: string;
  name: string;
  seller_skus: string[];
}

export interface LazadaMatchedProductPair {
  dashboard_product: any;
  lazada_item: LazadaListItem;
  match_type: 'lazada_id' | 'sku' | 'name';
  is_linked: boolean;
  field_summary: {
    conflicts: string[];
    fills_to_dashboard: string[];
    fills_to_lazada: string[];
  };
}

export interface LazadaSyncPreview {
  warnings: string[];
  products: {
    matched: LazadaMatchedProductPair[];
    /** `blockers` lists what must be fixed before the product can be listed. */
    only_on_dashboard: Array<{ id: number; name: string; blockers: string[] }>;
    only_on_lazada: LazadaListItem[];
  };
}

export interface LazadaSyncOptions {
  matched_products: Array<{ dashboard_product_id: number; lazada_item_id: string }>;
  dashboard_products_to_push: number[];
}

export interface LazadaSyncResults {
  products_synced: number;
  products_pushed: number;
  errors: string[];
}

export interface LazadaMatch {
  lazada_id: string;
  lazada_name: string;
  lazada_sku: string | null;
  match_type: string;
}

export interface LazadaCategory {
  id: string;
  path: string;
}

export interface LazadaProductSettings {
  sync_to_lazada?: boolean;
  lazada_inventory_location_id?: number | null;
  lazada_category_id?: string | null;
  lazada_is_preorder?: boolean;
  lazada_days_to_ship?: number | null;
  delete_from_channel?: boolean;
}

export interface LazadaWebhookStatus {
  callback_url: string | null;
  last_received_at: string | null;
}

@Injectable({ providedIn: 'root' })
export class LazadaSyncService {
  private syncUrl = `${environment.apiUrl}/lazada-sync`;
  private authUrl = `${environment.apiUrl}/lazada-auth`;

  constructor(private http: HttpClient) {}

  private get options(): { headers: HttpHeaders } {
    const token = localStorage.getItem('auth_token');
    return { headers: new HttpHeaders({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }) };
  }

  getSyncPreview(): Observable<LazadaSyncPreview> {
    return this.http.get<LazadaSyncPreview>(`${this.syncUrl}/preview`, this.options);
  }

  executeSync(body: LazadaSyncOptions): Observable<{ success: boolean; results: LazadaSyncResults }> {
    return this.http.post<{ success: boolean; results: LazadaSyncResults }>(`${this.syncUrl}/sync`, body, this.options);
  }

  updateProductSyncSettings(productId: number, settings: LazadaProductSettings): Observable<any> {
    return this.http.put(`${this.syncUrl}/products/${productId}/settings`, settings, this.options);
  }

  disableSync(productId: number, deleteFromChannel: boolean): Observable<any> {
    return this.updateProductSyncSettings(productId, { sync_to_lazada: false, delete_from_channel: deleteFromChannel });
  }

  matchProduct(productId: number): Observable<{ match: LazadaMatch | null }> {
    return this.http.get<{ match: LazadaMatch | null }>(`${this.syncUrl}/products/${productId}/match`, this.options);
  }

  /** With no target, updates the linked listing, or creates one if the product isn't linked. */
  pushProduct(
    productId: number,
    target: { lazada_item_id?: string; create_new?: boolean } = {},
  ): Observable<{ lazada_id: string; sync_to_lazada: boolean }> {
    return this.http.post<{ lazada_id: string; sync_to_lazada: boolean }>(
      `${this.syncUrl}/products/${productId}/push`, target, this.options,
    );
  }

  getCategorySuggestions(productId: number): Observable<{ categories: LazadaCategory[] }> {
    return this.http.get<{ categories: LazadaCategory[] }>(`${this.syncUrl}/products/${productId}/categories`, this.options);
  }

  getWebhookStatus(): Observable<LazadaWebhookStatus> {
    return this.http.get<LazadaWebhookStatus>(`${this.syncUrl}/webhooks/status`, this.options);
  }

  initiateAuth(): Observable<{ auth_url: string }> {
    return this.http.get<{ auth_url: string }>(`${this.authUrl}/initiate`, this.options);
  }

  disconnect(): Observable<{ message: string }> {
    return this.http.post<{ message: string }>(`${this.authUrl}/disconnect`, {}, this.options);
  }
}
