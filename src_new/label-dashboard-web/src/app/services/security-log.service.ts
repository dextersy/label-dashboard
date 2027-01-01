import { Injectable } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable } from 'rxjs';
import { environment } from '../../environments/environment';
import { PaginationInfo, SearchFilters } from '../components/shared/paginated-table/paginated-table.component';

export interface SecurityLogEntry {
  id: string;
  logged_at: string;
  user_id: number | null;
  user: string | null; // null if the user was deleted
  brand: string | null;
  category: 'view' | 'export' | 'change' | 'denied' | 'login';
  action: string;
  path: string | null;
  details: string | null;
  ip: string | null;
  user_agent: string | null;
}

@Injectable({ providedIn: 'root' })
export class SecurityLogService {
  constructor(private http: HttpClient) {}

  /** Superadmins only. All brands. */
  getLog(page: number, filters: SearchFilters): Observable<{ data: SecurityLogEntry[]; pagination: PaginationInfo }> {
    let params = new HttpParams().set('page', page).set('limit', 50);
    for (const [key, value] of Object.entries(filters)) {
      if (value?.trim()) params = params.set(key, value.trim());
    }
    return this.http.get<{ data: SecurityLogEntry[]; pagination: PaginationInfo }>(`${environment.apiUrl}/security-log`, { params });
  }
}
