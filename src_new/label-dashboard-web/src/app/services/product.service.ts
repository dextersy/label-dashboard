import { Injectable } from '@angular/core';
import { HttpClient, HttpHeaders, HttpParams } from '@angular/common/http';
import { Observable, of } from 'rxjs';
import { tap } from 'rxjs/operators';
import { Product, ProductArtistSplit, ProductCategory, ProductImage } from '../models/product.model';
import { ProductInventorySummary } from '../models/location.model';
import { environment } from '../../environments/environment';

@Injectable({
  providedIn: 'root'
})
export class ProductService {
  private baseUrl = environment.apiUrl;
  private readonly CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
  private productCache = new Map<number, { product: Product; cachedAt: number }>();

  constructor(private http: HttpClient) {}

  private getAuthHeaders(): HttpHeaders {
    const token = localStorage.getItem('auth_token');
    return new HttpHeaders({
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json'
    });
  }

  getProducts(params: any = {}): Observable<{ products: Product[]; total: number }> {
    let httpParams = new HttpParams();
    Object.keys(params).forEach(key => {
      if (params[key] !== undefined && params[key] !== null && params[key] !== '') {
        httpParams = httpParams.set(key, params[key]);
      }
    });
    return this.http.get<{ products: Product[]; total: number }>(
      `${this.baseUrl}/products`,
      { headers: this.getAuthHeaders(), params: httpParams }
    );
  }

  getProduct(id: number): Observable<Product> {
    const entry = this.productCache.get(id);
    if (entry && (Date.now() - entry.cachedAt) < this.CACHE_TTL_MS) {
      return of(entry.product);
    }
    return this.http.get<Product>(`${this.baseUrl}/products/${id}`, { headers: this.getAuthHeaders() }).pipe(
      tap(p => this.productCache.set(id, { product: p, cachedAt: Date.now() }))
    );
  }

  invalidateProduct(id: number): void {
    this.productCache.delete(id);
  }

  createProduct(data: Partial<Product>): Observable<Product> {
    return this.http.post<Product>(`${this.baseUrl}/products`, data, { headers: this.getAuthHeaders() });
  }

  updateProduct(id: number, data: Partial<Product>): Observable<Product> {
    return this.http.put<Product>(`${this.baseUrl}/products/${id}`, data, { headers: this.getAuthHeaders() }).pipe(
      tap(p => this.productCache.set(id, { product: p, cachedAt: Date.now() }))
    );
  }

  deleteProduct(id: number): Observable<any> {
    return this.http.delete(`${this.baseUrl}/products/${id}`, { headers: this.getAuthHeaders() }).pipe(
      tap(() => this.productCache.delete(id))
    );
  }

  archiveProduct(id: number): Observable<{ success: boolean }> {
    return this.http.patch<{ success: boolean }>(`${this.baseUrl}/products/${id}/archive`, {}, { headers: this.getAuthHeaders() }).pipe(
      tap(() => this.productCache.delete(id))
    );
  }

  getProductArtists(productId: number): Observable<ProductArtistSplit[]> {
    return this.http.get<ProductArtistSplit[]>(`${this.baseUrl}/products/${productId}/artists`, { headers: this.getAuthHeaders() });
  }

  setProductArtists(productId: number, artists: Array<{ artist_id: number; merch_royalty_percentage: number; merch_royalty_type: string }>): Observable<ProductArtistSplit[]> {
    return this.http.put<ProductArtistSplit[]>(`${this.baseUrl}/products/${productId}/artists`, { artists }, { headers: this.getAuthHeaders() });
  }

  inheritSplitsFromRelease(productId: number): Observable<ProductArtistSplit[]> {
    return this.http.post<ProductArtistSplit[]>(`${this.baseUrl}/products/${productId}/artists/inherit`, {}, { headers: this.getAuthHeaders() });
  }

  uploadImage(productId: number, file: File): Observable<ProductImage> {
    const formData = new FormData();
    formData.append('image', file);
    const token = localStorage.getItem('auth_token');
    const headers = new HttpHeaders({ 'Authorization': `Bearer ${token}` });
    return this.http.post<ProductImage>(`${this.baseUrl}/products/${productId}/images`, formData, { headers }).pipe(
      tap(() => this.productCache.delete(productId))
    );
  }

  deleteImage(productId: number, imageId: number): Observable<any> {
    return this.http.delete(`${this.baseUrl}/products/${productId}/images/${imageId}`, { headers: this.getAuthHeaders() }).pipe(
      tap(() => this.productCache.delete(productId))
    );
  }

  reorderImages(productId: number, imageIds: number[]): Observable<ProductImage[]> {
    return this.http.put<ProductImage[]>(`${this.baseUrl}/products/${productId}/images/reorder`, { image_ids: imageIds }, { headers: this.getAuthHeaders() }).pipe(
      tap(() => this.productCache.delete(productId))
    );
  }

  setPrimaryImage(productId: number, imageId: number): Observable<ProductImage[]> {
    return this.http.put<ProductImage[]>(`${this.baseUrl}/products/${productId}/images/${imageId}/set-primary`, {}, { headers: this.getAuthHeaders() }).pipe(
      tap(() => this.productCache.delete(productId))
    );
  }

  getProductExpenses(productId: number): Observable<{ product_id: number; total_expenses: number; expenses: any[] }> {
    return this.http.get<any>(`${this.baseUrl}/products/${productId}/expenses`, { headers: this.getAuthHeaders() });
  }

  getProductEarnings(productId: number): Observable<{ product_id: number; total_earnings: number; earnings: any[] }> {
    return this.http.get<any>(`${this.baseUrl}/products/${productId}/earnings`, { headers: this.getAuthHeaders() });
  }

  getMerchEarnings(): Observable<{ total_earnings: number; earnings: any[] }> {
    return this.http.get<any>(`${this.baseUrl}/products/sales/earnings`, { headers: this.getAuthHeaders() });
  }

  getMerchExpenses(): Observable<{ total_expenses: number; expenses: any[] }> {
    return this.http.get<any>(`${this.baseUrl}/products/sales/expenses`, { headers: this.getAuthHeaders() });
  }

  getProductInventory(productId: number): Observable<ProductInventorySummary> {
    return this.http.get<ProductInventorySummary>(`${this.baseUrl}/products/${productId}/inventory`, { headers: this.getAuthHeaders() });
  }

  // Category management
  getCategories(): Observable<ProductCategory[]> {
    return this.http.get<ProductCategory[]>(`${this.baseUrl}/product-categories`, { headers: this.getAuthHeaders() });
  }

  createCategory(data: Partial<ProductCategory>): Observable<ProductCategory> {
    return this.http.post<ProductCategory>(`${this.baseUrl}/product-categories`, data, { headers: this.getAuthHeaders() });
  }

  updateCategory(id: number, data: Partial<ProductCategory>): Observable<ProductCategory> {
    return this.http.put<ProductCategory>(`${this.baseUrl}/product-categories/${id}`, data, { headers: this.getAuthHeaders() });
  }

  deleteCategory(id: number): Observable<any> {
    return this.http.delete(`${this.baseUrl}/product-categories/${id}`, { headers: this.getAuthHeaders() });
  }

  getProductCategories(productId: number): Observable<ProductCategory[]> {
    return this.http.get<ProductCategory[]>(`${this.baseUrl}/products/${productId}/categories`, { headers: this.getAuthHeaders() });
  }

  setProductCategories(productId: number, categoryIds: number[]): Observable<ProductCategory[]> {
    return this.http.put<ProductCategory[]>(`${this.baseUrl}/products/${productId}/categories`, { category_ids: categoryIds }, { headers: this.getAuthHeaders() });
  }

  getMerchDashboard(): Observable<any> {
    return this.http.get<any>(`${this.baseUrl}/products/dashboard`, { headers: this.getAuthHeaders() });
  }
}
