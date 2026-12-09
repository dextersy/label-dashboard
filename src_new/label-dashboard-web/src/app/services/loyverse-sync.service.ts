import { Injectable } from '@angular/core';
import { HttpClient, HttpHeaders, HttpParams } from '@angular/common/http';
import { Observable } from 'rxjs';
import { environment } from '../../environments/environment';

export interface LoyverseItem {
  id: string;
  item_name: string;
  reference_id: string | null;
  description: string | null;
  image_url: string | null;
  category_id: string | null;
  variants: Array<{ variant_id: string; sku: string | null; price: number | null }>;
}

export interface LoyverseCategory {
  id: string;
  name: string;
  color: string | null;
}

export interface LoyverseFieldSummary {
  conflicts: string[];
  fills_to_dashboard: string[];
  fills_to_loyverse: string[];
}

export interface LoyverseSyncMatchedProductPair {
  dashboard_product: any;
  loyverse_item: LoyverseItem;
  match_type: 'loyverse_id' | 'sku' | 'name';
  field_summary: LoyverseFieldSummary;
}

export interface LoyverseSyncMatchedCategoryPair {
  dashboard_category: any;
  loyverse_category: LoyverseCategory;
  match_type: 'loyverse_id' | 'name';
  field_summary: LoyverseFieldSummary;
}

export interface LoyverseSyncProductGroup {
  matched: LoyverseSyncMatchedProductPair[];
  only_on_dashboard: any[];
  only_on_loyverse: LoyverseItem[];
}

export interface LoyverseSyncCategoryGroup {
  matched: LoyverseSyncMatchedCategoryPair[];
  only_on_dashboard: any[];
  only_on_loyverse: LoyverseCategory[];
}

export interface LoyverseSyncPreview {
  warnings: string[];
  products: LoyverseSyncProductGroup;
  categories: LoyverseSyncCategoryGroup;
}

export interface LoyverseSyncOptions {
  matched_products: { dashboard_product_id: number; loyverse_item_id: string }[];
  loyverse_products_to_import: string[];
  dashboard_products_to_push: number[];
  matched_categories: { dashboard_category_id: number; loyverse_category_id: string }[];
  loyverse_categories_to_import: string[];
  dashboard_categories_to_push: number[];
}

export interface LoyverseSyncResults {
  products_synced: number;
  products_imported: number;
  products_pushed: number;
  categories_synced: number;
  categories_imported: number;
  categories_pushed: number;
  errors: string[];
  rate_limited?: boolean;
  retry_after?: number;
}

@Injectable({ providedIn: 'root' })
export class LoyverseSyncService {
  private baseUrl = environment.apiUrl;

  constructor(private http: HttpClient) {}

  private getAuthHeaders(): HttpHeaders {
    const token = localStorage.getItem('auth_token');
    return new HttpHeaders({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' });
  }

  getSyncPreview(showIgnored = false): Observable<LoyverseSyncPreview> {
    const params = showIgnored ? new HttpParams().set('showIgnored', 'true') : undefined;
    return this.http.get<LoyverseSyncPreview>(`${this.baseUrl}/loyverse-sync/preview`, {
      headers: this.getAuthHeaders(),
      params,
    });
  }

  ignoreItem(itemType: 'product' | 'category', source: 'dashboard' | 'external', itemId: string | number): Observable<{ success: boolean }> {
    return this.http.post<{ success: boolean }>(
      `${this.baseUrl}/loyverse-sync/ignore`,
      { item_type: itemType, source, item_id: itemId },
      { headers: this.getAuthHeaders() },
    );
  }

  unignoreItem(itemType: 'product' | 'category', source: 'dashboard' | 'external', itemId: string | number): Observable<{ success: boolean }> {
    return this.http.delete<{ success: boolean }>(
      `${this.baseUrl}/loyverse-sync/ignore`,
      { headers: this.getAuthHeaders(), body: { item_type: itemType, source, item_id: itemId } },
    );
  }

  executeSync(options: LoyverseSyncOptions): Observable<{ success: boolean; results: LoyverseSyncResults }> {
    return this.http.post<{ success: boolean; results: LoyverseSyncResults }>(
      `${this.baseUrl}/loyverse-sync/sync`,
      options,
      { headers: this.getAuthHeaders() },
    );
  }

  updateProductSyncSettings(productId: number, settings: Record<string, any>): Observable<any> {
    return this.http.put(
      `${this.baseUrl}/loyverse-sync/products/${productId}/settings`,
      settings,
      { headers: this.getAuthHeaders() },
    );
  }

  disableSync(productId: number, deleteFromChannel: boolean): Observable<any> {
    return this.updateProductSyncSettings(productId, { sync_to_loyverse: false, delete_from_channel: deleteFromChannel });
  }

  getWebhookStatus(): Observable<{ registered: boolean; webhook_id: string | null }> {
    return this.http.get<{ registered: boolean; webhook_id: string | null }>(
      `${this.baseUrl}/loyverse-sync/webhooks/status`,
      { headers: this.getAuthHeaders() },
    );
  }

  registerWebhook(): Observable<{ message: string; webhook_id: string; delivery_url: string }> {
    return this.http.post<{ message: string; webhook_id: string; delivery_url: string }>(
      `${this.baseUrl}/loyverse-sync/webhooks/register`,
      {},
      { headers: this.getAuthHeaders() },
    );
  }

  unregisterWebhook(): Observable<{ message: string }> {
    return this.http.delete<{ message: string }>(
      `${this.baseUrl}/loyverse-sync/webhooks`,
      { headers: this.getAuthHeaders() },
    );
  }

  matchProduct(productId: number): Observable<{ match: { loyverse_id: string; loyverse_name: string; loyverse_sku: string | null; match_type: string } | null }> {
    return this.http.get<{ match: { loyverse_id: string; loyverse_name: string; loyverse_sku: string | null; match_type: string } | null }>(
      `${this.baseUrl}/loyverse-sync/products/${productId}/match`,
      { headers: this.getAuthHeaders() },
    );
  }

  pushProduct(productId: number, loyverseItemId?: string): Observable<{ loyverse_id: string; sync_to_loyverse: boolean }> {
    return this.http.post<{ loyverse_id: string; sync_to_loyverse: boolean }>(
      `${this.baseUrl}/loyverse-sync/products/${productId}/push`,
      loyverseItemId != null ? { loyverse_item_id: loyverseItemId } : {},
      { headers: this.getAuthHeaders() },
    );
  }
}
