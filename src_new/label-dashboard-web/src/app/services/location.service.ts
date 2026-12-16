import { Injectable } from '@angular/core';
import { HttpClient, HttpHeaders, HttpParams } from '@angular/common/http';
import { Observable } from 'rxjs';
import { Location, ProductAttribute, ProductVariant } from '../models/location.model';
import { environment } from '../../environments/environment';

@Injectable({
  providedIn: 'root'
})
export class LocationService {
  private baseUrl = environment.apiUrl;

  constructor(private http: HttpClient) {}

  private getAuthHeaders(): HttpHeaders {
    const token = localStorage.getItem('auth_token');
    return new HttpHeaders({
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json'
    });
  }

  getLocations(): Observable<Location[]> {
    return this.http.get<Location[]>(`${this.baseUrl}/locations`, { headers: this.getAuthHeaders() });
  }

  createLocation(data: Partial<Location>): Observable<Location> {
    return this.http.post<Location>(`${this.baseUrl}/locations`, data, { headers: this.getAuthHeaders() });
  }

  updateLocation(id: number, data: Partial<Location>): Observable<Location> {
    return this.http.put<Location>(`${this.baseUrl}/locations/${id}`, data, { headers: this.getAuthHeaders() });
  }

  deleteLocation(id: number): Observable<any> {
    return this.http.delete(`${this.baseUrl}/locations/${id}`, { headers: this.getAuthHeaders() });
  }

  getProductInventory(productId: number): Observable<any> {
    return this.http.get<any>(`${this.baseUrl}/products/${productId}/inventory`, { headers: this.getAuthHeaders() });
  }

  adjustInventory(productId: number, data: { location_id: number; quantity_change: number; notes?: string }): Observable<any> {
    return this.http.post<any>(`${this.baseUrl}/products/${productId}/inventory/adjust`, data, { headers: this.getAuthHeaders() });
  }

  transferInventory(productId: number, data: { from_location_id: number; to_location_id: number; quantity: number; notes?: string }): Observable<any> {
    return this.http.post<any>(`${this.baseUrl}/products/${productId}/inventory/transfer`, data, { headers: this.getAuthHeaders() });
  }

  getInventoryHistory(productId: number, locationId?: number, variantId?: number, limit = 50, offset = 0): Observable<any> {
    let params = new HttpParams().set('limit', limit).set('offset', offset);
    if (locationId) params = params.set('location_id', locationId);
    if (variantId !== undefined) params = params.set('variant_id', variantId);
    return this.http.get<any>(`${this.baseUrl}/products/${productId}/inventory/history`, { headers: this.getAuthHeaders(), params });
  }

  getLocationInventoryHistory(locationId: number, productId?: number, limit = 50, offset = 0): Observable<any> {
    let params = new HttpParams().set('limit', limit).set('offset', offset);
    if (productId !== undefined) params = params.set('product_id', productId);
    return this.http.get<any>(`${this.baseUrl}/locations/${locationId}/inventory/history`, { headers: this.getAuthHeaders(), params });
  }

  // Product Attributes
  getProductAttributes(productId: number): Observable<ProductAttribute[]> {
    const params = new HttpParams().set('product_id', productId);
    return this.http.get<ProductAttribute[]>(`${this.baseUrl}/product-attributes`, { headers: this.getAuthHeaders(), params });
  }

  createProductAttribute(productId: number, data: { name: string; sort_order?: number }): Observable<ProductAttribute> {
    return this.http.post<ProductAttribute>(`${this.baseUrl}/product-attributes`, { ...data, product_id: productId }, { headers: this.getAuthHeaders() });
  }

  updateProductAttribute(id: number, data: Partial<{ name: string; sort_order: number }>): Observable<ProductAttribute> {
    return this.http.put<ProductAttribute>(`${this.baseUrl}/product-attributes/${id}`, data, { headers: this.getAuthHeaders() });
  }

  deleteProductAttribute(id: number): Observable<any> {
    return this.http.delete(`${this.baseUrl}/product-attributes/${id}`, { headers: this.getAuthHeaders() });
  }

  createAttributeValue(attributeId: number, data: { value: string; sort_order?: number }): Observable<any> {
    return this.http.post<any>(`${this.baseUrl}/product-attributes/${attributeId}/values`, data, { headers: this.getAuthHeaders() });
  }

  updateAttributeValue(attributeId: number, valueId: number, data: Partial<{ value: string; sort_order: number }>): Observable<any> {
    return this.http.put<any>(`${this.baseUrl}/product-attributes/${attributeId}/values/${valueId}`, data, { headers: this.getAuthHeaders() });
  }

  deleteAttributeValue(attributeId: number, valueId: number): Observable<any> {
    return this.http.delete(`${this.baseUrl}/product-attributes/${attributeId}/values/${valueId}`, { headers: this.getAuthHeaders() });
  }

  // Product Variants
  getProductVariants(productId: number): Observable<ProductVariant[]> {
    return this.http.get<ProductVariant[]>(`${this.baseUrl}/products/${productId}/variants`, { headers: this.getAuthHeaders() });
  }

  createProductVariant(productId: number, data: { sku?: string; price_override?: number | null; status?: string; attribute_value_ids: number[]; image_id?: number | null }): Observable<ProductVariant> {
    return this.http.post<ProductVariant>(`${this.baseUrl}/products/${productId}/variants`, data, { headers: this.getAuthHeaders() });
  }

  updateProductVariant(productId: number, variantId: number, data: Partial<{ sku: string; price_override: number | null; status: string; attribute_value_ids: number[]; image_id: number | null }>): Observable<ProductVariant> {
    return this.http.put<ProductVariant>(`${this.baseUrl}/products/${productId}/variants/${variantId}`, data, { headers: this.getAuthHeaders() });
  }

  deleteProductVariant(productId: number, variantId: number): Observable<any> {
    return this.http.delete(`${this.baseUrl}/products/${productId}/variants/${variantId}`, { headers: this.getAuthHeaders() });
  }
}
