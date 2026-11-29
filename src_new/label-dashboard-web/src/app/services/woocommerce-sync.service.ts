import { Injectable } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Observable } from 'rxjs';
import { environment } from '../../environments/environment';

export interface WcProduct {
  id: number;
  name: string;
  sku: string;
  status: string;
  price: string;
  type: string;
}

export interface SyncMatchedPair {
  dashboard_product: any;
  wc_product: WcProduct;
  match_type: 'woocommerce_id' | 'sku' | 'name';
}

export interface SyncPreview {
  matched: SyncMatchedPair[];
  only_on_dashboard: any[];
  only_on_woocommerce: WcProduct[];
  wc_total: number;
  dashboard_total: number;
}

export interface SyncOptions {
  pull: boolean;
  push: boolean;
  wc_products_to_import: number[];
  wc_to_dashboard_matches: { dashboard_product_id: number; wc_product_id: number }[];
  dashboard_products_to_push: number[];
  dashboard_to_wc_matches: { dashboard_product_id: number; wc_product_id: number }[];
}

export interface SyncResults {
  pulled_created: number;
  pulled_updated: number;
  pushed_created: number;
  pushed_updated: number;
  errors: string[];
}

@Injectable({ providedIn: 'root' })
export class WoocommerceSyncService {
  private baseUrl = environment.apiUrl;

  constructor(private http: HttpClient) {}

  private getAuthHeaders(): HttpHeaders {
    const token = localStorage.getItem('auth_token');
    return new HttpHeaders({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' });
  }

  getSyncPreview(): Observable<SyncPreview> {
    return this.http.get<SyncPreview>(`${this.baseUrl}/woocommerce-sync/preview`, {
      headers: this.getAuthHeaders(),
    });
  }

  executeSync(options: SyncOptions): Observable<{ success: boolean; results: SyncResults }> {
    return this.http.post<{ success: boolean; results: SyncResults }>(
      `${this.baseUrl}/woocommerce-sync/sync`,
      options,
      { headers: this.getAuthHeaders() },
    );
  }

  updateProductSyncSettings(productId: number, settings: { sync_to_woocommerce: boolean }): Observable<any> {
    return this.http.put(
      `${this.baseUrl}/woocommerce-sync/products/${productId}/settings`,
      settings,
      { headers: this.getAuthHeaders() },
    );
  }
}
