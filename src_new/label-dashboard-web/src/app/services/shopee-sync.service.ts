import { Injectable } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Observable } from 'rxjs';
import { environment } from '../../environments/environment';

export interface ShopeeItem {
  item_id: number;
  item_name: string;
  item_sku: string | null;
  original_price: number | null;
}

export interface ShopeeSyncMatchedProductPair {
  dashboard_product: any;
  shopee_item: ShopeeItem;
  match_type: 'shopee_id' | 'sku' | 'name';
  field_summary?: {
    conflicts: string[];
    fills_to_dashboard: string[];
    fills_to_shopee: string[];
  };
}

export interface ShopeeSyncPreview {
  warnings: string[];
  products: {
    matched: ShopeeSyncMatchedProductPair[];
    only_on_dashboard: any[];
    only_on_shopee: ShopeeItem[];
  };
}

export interface ShopeeSyncOptions {
  matched_products: Array<{ dashboard_product_id: number; shopee_item_id: number }>;
  dashboard_products_to_push: number[];
}

export interface ShopeeSyncResults {
  products_synced: number;
  products_pushed: number;
  errors: string[];
}

@Injectable({ providedIn: 'root' })
export class ShopeeSyncService {
  private baseUrl = environment.apiUrl;

  constructor(private http: HttpClient) {}

  private getAuthHeaders(): HttpHeaders {
    const token = localStorage.getItem('auth_token');
    return new HttpHeaders({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' });
  }

  getSyncPreview(): Observable<ShopeeSyncPreview> {
    return this.http.get<ShopeeSyncPreview>(`${this.baseUrl}/shopee-sync/preview`, {
      headers: this.getAuthHeaders(),
    });
  }

  executeSync(options: ShopeeSyncOptions): Observable<{ success: boolean; results: ShopeeSyncResults }> {
    return this.http.post<{ success: boolean; results: ShopeeSyncResults }>(
      `${this.baseUrl}/shopee-sync/sync`,
      options,
      { headers: this.getAuthHeaders() },
    );
  }

  updateProductSyncSettings(productId: number, settings: Record<string, any>): Observable<any> {
    return this.http.put(
      `${this.baseUrl}/shopee-sync/products/${productId}/settings`,
      settings,
      { headers: this.getAuthHeaders() },
    );
  }

  disableSync(productId: number, deleteFromChannel: boolean): Observable<any> {
    return this.updateProductSyncSettings(productId, { sync_to_shopee: false, delete_from_channel: deleteFromChannel });
  }

  matchProduct(productId: number): Observable<{ match: { shopee_id: number; shopee_name: string; shopee_sku: string | null; match_type: string } | null }> {
    return this.http.get<{ match: { shopee_id: number; shopee_name: string; shopee_sku: string | null; match_type: string } | null }>(
      `${this.baseUrl}/shopee-sync/products/${productId}/match`,
      { headers: this.getAuthHeaders() },
    );
  }

  pushProduct(productId: number, shopeeItemId?: number): Observable<{ shopee_id: number; sync_to_shopee: boolean }> {
    return this.http.post<{ shopee_id: number; sync_to_shopee: boolean }>(
      `${this.baseUrl}/shopee-sync/products/${productId}/push`,
      shopeeItemId != null ? { shopee_item_id: shopeeItemId } : {},
      { headers: this.getAuthHeaders() },
    );
  }

  getWebhookStatus(): Observable<{ registered: boolean }> {
    return this.http.get<{ registered: boolean }>(`${this.baseUrl}/shopee-sync/webhooks/status`, {
      headers: this.getAuthHeaders(),
    });
  }

  registerWebhook(): Observable<any> {
    return this.http.post(`${this.baseUrl}/shopee-sync/webhooks/register`, {}, {
      headers: this.getAuthHeaders(),
    });
  }

  unregisterWebhook(): Observable<any> {
    return this.http.delete(`${this.baseUrl}/shopee-sync/webhooks`, {
      headers: this.getAuthHeaders(),
    });
  }

  initiateAuth(): Observable<{ auth_url: string }> {
    return this.http.get<{ auth_url: string }>(
      `${this.baseUrl}/shopee-auth/initiate`,
      { headers: this.getAuthHeaders() },
    );
  }

  disconnect(): Observable<{ message: string }> {
    return this.http.post<{ message: string }>(
      `${this.baseUrl}/shopee-auth/disconnect`,
      {},
      { headers: this.getAuthHeaders() },
    );
  }
}
