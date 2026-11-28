import { Injectable } from '@angular/core';
import { HttpClient, HttpHeaders, HttpParams } from '@angular/common/http';
import { Observable } from 'rxjs';
import { Location } from '../models/location.model';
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

  getInventoryHistory(productId: number, locationId?: number, limit = 50, offset = 0): Observable<any> {
    let params = new HttpParams().set('limit', limit).set('offset', offset);
    if (locationId) params = params.set('location_id', locationId);
    return this.http.get<any>(`${this.baseUrl}/products/${productId}/inventory/history`, { headers: this.getAuthHeaders(), params });
  }
}
