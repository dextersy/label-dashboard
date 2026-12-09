import { Injectable } from '@angular/core';
import { HttpClient, HttpHeaders, HttpParams } from '@angular/common/http';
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

export interface WcCategory {
  id: number;
  name: string;
  slug: string;
  description: string;
  count: number;
}

export interface FieldSummary {
  conflicts: string[];
  fills_to_dashboard: string[];
  fills_to_wc: string[];
}

export interface SyncMatchedProductPair {
  dashboard_product: any;
  wc_product: WcProduct;
  match_type: 'woocommerce_id' | 'sku' | 'name';
  field_summary: FieldSummary;
}

export interface SyncMatchedCategoryPair {
  dashboard_category: any;
  wc_category: WcCategory;
  match_type: 'woocommerce_id' | 'name';
  field_summary: FieldSummary;
}

export interface SyncProductGroup {
  matched: SyncMatchedProductPair[];
  only_on_dashboard: any[];
  only_on_woocommerce: WcProduct[];
}

export interface SyncCategoryGroup {
  matched: SyncMatchedCategoryPair[];
  only_on_dashboard: any[];
  only_on_woocommerce: WcCategory[];
}

export interface SyncPreview {
  warnings: string[];
  products: SyncProductGroup;
  categories: SyncCategoryGroup;
}

export interface SyncOptions {
  matched_products: { dashboard_product_id: number; wc_product_id: number }[];
  wc_products_to_import: number[];
  dashboard_products_to_push: number[];
  matched_categories: { dashboard_category_id: number; wc_category_id: number }[];
  wc_categories_to_import: number[];
  dashboard_categories_to_push: number[];
}

export interface SyncResults {
  products_synced: number;
  products_imported: number;
  products_pushed: number;
  categories_synced: number;
  categories_imported: number;
  categories_pushed: number;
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

  getSyncPreview(showIgnored = false): Observable<SyncPreview> {
    const params = showIgnored ? new HttpParams().set('showIgnored', 'true') : undefined;
    return this.http.get<SyncPreview>(`${this.baseUrl}/woocommerce-sync/preview`, {
      headers: this.getAuthHeaders(),
      params,
    });
  }

  ignoreItem(itemType: 'product' | 'category', source: 'dashboard' | 'external', itemId: string | number): Observable<{ success: boolean }> {
    return this.http.post<{ success: boolean }>(
      `${this.baseUrl}/woocommerce-sync/ignore`,
      { item_type: itemType, source, item_id: itemId },
      { headers: this.getAuthHeaders() },
    );
  }

  unignoreItem(itemType: 'product' | 'category', source: 'dashboard' | 'external', itemId: string | number): Observable<{ success: boolean }> {
    return this.http.delete<{ success: boolean }>(
      `${this.baseUrl}/woocommerce-sync/ignore`,
      { headers: this.getAuthHeaders(), body: { item_type: itemType, source, item_id: itemId } },
    );
  }

  executeSync(options: SyncOptions): Observable<{ success: boolean; results: SyncResults }> {
    return this.http.post<{ success: boolean; results: SyncResults }>(
      `${this.baseUrl}/woocommerce-sync/sync`,
      options,
      { headers: this.getAuthHeaders() },
    );
  }

  updateProductSyncSettings(productId: number, settings: Record<string, any>): Observable<any> {
    return this.http.put(
      `${this.baseUrl}/woocommerce-sync/products/${productId}/settings`,
      settings,
      { headers: this.getAuthHeaders() },
    );
  }

  disableSync(productId: number, deleteFromChannel: boolean): Observable<any> {
    return this.updateProductSyncSettings(productId, { sync_to_woocommerce: false, delete_from_channel: deleteFromChannel });
  }

  getWebhookStatus(): Observable<{ registered: boolean; webhook_id: number | null }> {
    return this.http.get<{ registered: boolean; webhook_id: number | null }>(
      `${this.baseUrl}/woocommerce-sync/webhooks/status`,
      { headers: this.getAuthHeaders() },
    );
  }

  registerWebhook(): Observable<{ message: string; webhook_id: number; delivery_url: string }> {
    return this.http.post<{ message: string; webhook_id: number; delivery_url: string }>(
      `${this.baseUrl}/woocommerce-sync/webhooks/register`,
      {},
      { headers: this.getAuthHeaders() },
    );
  }

  unregisterWebhook(): Observable<{ message: string }> {
    return this.http.delete<{ message: string }>(
      `${this.baseUrl}/woocommerce-sync/webhooks`,
      { headers: this.getAuthHeaders() },
    );
  }

  matchProduct(productId: number): Observable<{ match: { wc_id: number; wc_name: string; wc_sku: string; match_type: string } | null }> {
    return this.http.get<{ match: { wc_id: number; wc_name: string; wc_sku: string; match_type: string } | null }>(
      `${this.baseUrl}/woocommerce-sync/products/${productId}/match`,
      { headers: this.getAuthHeaders() },
    );
  }

  pushProduct(productId: number, wcProductId?: number): Observable<{ woocommerce_id: number; sync_to_woocommerce: boolean }> {
    return this.http.post<{ woocommerce_id: number; sync_to_woocommerce: boolean }>(
      `${this.baseUrl}/woocommerce-sync/products/${productId}/push`,
      wcProductId != null ? { wc_product_id: wcProductId } : {},
      { headers: this.getAuthHeaders() },
    );
  }
}
