import { Injectable } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../environments/environment';
import { PlanLimitService } from './plan-limit.service';
import { FinancialSummary, FinancialSummaryBreakdown, Earning, Royalty, Payment, PaymentMethod, PayoutSettings } from '../pages/financial/financial.component';
import { EarningTarget } from '../models/product.model';

export interface SongSplit {
  artist_id: number;
  artist_name: string;
  streaming_royalty_percentage: number;
  streaming_royalty_type: string;
  sync_royalty_percentage: number;
  sync_royalty_type: string;
  download_royalty_percentage: number;
  download_royalty_type: string;
  physical_royalty_percentage: number;
  physical_royalty_type: string;
}

export interface SongWithSplits {
  song_id: number;
  title: string;
  track_number: number;
  collaborators: SongSplit[];
}

export interface ReleaseSongSplits {
  release_id: number;
  release_title: string;
  can_edit: boolean;
  songs: SongWithSplits[];
}

export type SongSplitUpdate = Omit<SongSplit, 'artist_name'> & { song_id: number };

@Injectable({
  providedIn: 'root'
})
export class FinancialService {

  constructor(private http: HttpClient, private planLimitService: PlanLimitService) { }

  private getAuthHeaders(): HttpHeaders {
    const token = localStorage.getItem('auth_token');
    return new HttpHeaders({
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json'
    });
  }

  async getFinancialSummary(artistId: number): Promise<FinancialSummary> {
    const response = await firstValueFrom(this.http.get<any>(`${environment.apiUrl}/financial/summary?artist_id=${artistId}`, {
      headers: this.getAuthHeaders()
    }));

    const summary = response.summary;
    const result: FinancialSummary = {
      currentBalance: summary.current_balance,
      totalEarnings: summary.total_earnings,
      totalRoyalties: summary.total_royalties,
      totalPayments: summary.total_payments
    };
    if (summary.breakdown) {
      result.breakdown = summary.breakdown as FinancialSummaryBreakdown;
    }
    return result;
  }

  async getEarnings(artistId: number, page: number = 1, limit: number = 20, filters: any = {}, sortBy?: string, sortDirection?: string, startDate?: string, endDate?: string): Promise<{earnings: Earning[], pagination: any}> {
    let queryParams = `page=${page}&limit=${limit}`;
    
    // Add date range parameters
    if (startDate && endDate) {
      queryParams += `&start_date=${startDate}&end_date=${endDate}`;
    }
    
    // Add filter parameters
    Object.keys(filters).forEach(key => {
      if (filters[key] && filters[key].trim() !== '') {
        queryParams += `&${key}=${encodeURIComponent(filters[key])}`;
      }
    });
    
    // Add sort parameters
    if (sortBy && sortDirection) {
      queryParams += `&sortBy=${encodeURIComponent(sortBy)}&sortDirection=${encodeURIComponent(sortDirection)}`;
    }

    const response = await firstValueFrom(this.http.get<{earnings: any[], pagination: any}>(`${environment.apiUrl}/financial/artists/${artistId}/earnings?${queryParams}`, {
      headers: this.getAuthHeaders()
    }));

    const earnings = response?.earnings || [];
    return {
      earnings: earnings.map(earning => ({
        id: earning.id,
        date_recorded: earning.date_recorded,
        release_title: earning.release?.title || earning.release_title || null,
        catalog_no: earning.release?.catalog_no || earning.catalog_no || earning.product?.sku || '',
        cover_art: earning.release?.cover_art,
        song_title: earning.song?.title || null,
        description: earning.description || earning.type || 'Earning',
        amount: earning.amount,
        product_name: earning.product?.name || null,
        product_sku: earning.product?.sku || null,
      })),
      pagination: response?.pagination || {}
    };
  }

  async getRoyalties(artistId: number, page: number = 1, limit: number = 20, filters: any = {}, sortBy?: string, sortDirection?: string, startDate?: string, endDate?: string): Promise<{royalties: Royalty[], pagination: any}> {
    let queryParams = `artist_id=${artistId}&page=${page}&limit=${limit}`;
    
    // Add date range parameters
    if (startDate && endDate) {
      queryParams += `&start_date=${startDate}&end_date=${endDate}`;
    }
    
    // Add filter parameters
    Object.keys(filters).forEach(key => {
      if (filters[key] && filters[key].trim() !== '') {
        queryParams += `&${key}=${encodeURIComponent(filters[key])}`;
      }
    });
    
    // Add sort parameters
    if (sortBy && sortDirection) {
      queryParams += `&sortBy=${encodeURIComponent(sortBy)}&sortDirection=${encodeURIComponent(sortDirection)}`;
    }

    const response = await firstValueFrom(this.http.get<{royalties: any[], pagination: any}>(`${environment.apiUrl}/financial/royalties?${queryParams}`, {
      headers: this.getAuthHeaders()
    }));

    const royalties = response?.royalties || [];
    return {
      royalties: royalties.map(royalty => ({
        id: royalty.id,
        date_recorded: royalty.date_recorded,
        release_title: royalty.release?.title || royalty.release_title || null,
        catalog_no: royalty.release?.catalog_no || royalty.catalog_no || royalty.product?.sku || '',
        cover_art: royalty.release?.cover_art,
        description: royalty.description || 'Royalty',
        amount: royalty.amount,
        song_title: royalty.song?.title || null,
        product_name: royalty.product?.name || null,
        product_sku: royalty.product?.sku || null,
      })),
      pagination: response?.pagination || {}
    };
  }

  async getPayments(artistId: number, page: number = 1, limit: number = 10, filters: any = {}, sortBy?: string, sortDirection?: string): Promise<{payments: Payment[], pagination: any}> {
    let queryParams = `page=${page}&limit=${limit}`;
    
    // Add filter parameters
    Object.keys(filters).forEach(key => {
      if (filters[key] && filters[key].trim() !== '') {
        queryParams += `&${key}=${encodeURIComponent(filters[key])}`;
      }
    });
    
    // Add sort parameters
    if (sortBy && sortDirection) {
      queryParams += `&sortBy=${encodeURIComponent(sortBy)}&sortDirection=${encodeURIComponent(sortDirection)}`;
    }
    
    const response = await firstValueFrom(this.http.get<{payments: any[], pagination: any}>(`${environment.apiUrl}/financial/artists/${artistId}/payments?${queryParams}`, {
      headers: this.getAuthHeaders()
    }));

    const payments = response?.payments || [];
    return {
      payments: payments.map(payment => ({
        id: payment.id,
        date_paid: payment.date_paid,
        description: payment.description || 'Payment',
        paid_thru_type: payment.paid_thru_type || '',
        paid_thru_account_name: payment.paid_thru_account_name || '',
        paid_thru_account_number: payment.paid_thru_account_number || '',
        amount: payment.amount,
        payment_processing_fee: payment.payment_processing_fee || 0,
        payment_method_id: payment.payment_method_id,
        paymentMethod: payment.paymentMethod ? {
          id: payment.paymentMethod.id,
          type: payment.paymentMethod.type,
          account_name: payment.paymentMethod.account_name,
          account_number_or_email: payment.paymentMethod.account_number_or_email
        } : undefined,
        status: payment.status,
        reference_number: payment.reference_number,
        failure_reason: payment.failure_reason
      })),
      pagination: response?.pagination || {}
    };
  }

  async updatePaymentStatus(paymentId: number, status: 'succeeded' | 'failed', sendNotification?: boolean): Promise<void> {
    await firstValueFrom(this.http.patch(`${environment.apiUrl}/financial/payments/${paymentId}/status`, { status, sendNotification }, {
      headers: this.getAuthHeaders()
    }));
  }

  async getPaymentMethods(artistId: number): Promise<PaymentMethod[]> {
    const response = await firstValueFrom(this.http.get<{paymentMethods: any[]}>(`${environment.apiUrl}/artists/${artistId}/payment-methods`, {
      headers: this.getAuthHeaders()
    }));

    const paymentMethods = response?.paymentMethods || [];
    return paymentMethods.map(method => ({
      id: method.id,
      type: method.type,
      account_name: method.account_name,
      account_number_or_email: method.account_number_or_email,
      is_default_for_artist: method.is_default_for_artist
    }));
  }

  async getPayoutSettings(artistId: number): Promise<PayoutSettings> {
    const response = await firstValueFrom(this.http.get<any>(`${environment.apiUrl}/artists/${artistId}/payout-settings`, {
      headers: this.getAuthHeaders()
    }));

    return {
      payout_point: response.payout_point,
      hold_payouts: response.hold_payouts
    };
  }

  async createRoyalty(artistId: number, royaltyData: any): Promise<void> {
    await firstValueFrom(this.http.post(`${environment.apiUrl}/financial/royalties`, {
      artist_id: artistId,
      ...royaltyData
    }, {
      headers: this.getAuthHeaders()
    }));
  }

  async createPayment(artistId: number, paymentData: any): Promise<void> {
    await firstValueFrom(this.http.post(`${environment.apiUrl}/financial/payments`, {
      artist_id: artistId,
      ...paymentData
    }, {
      headers: this.getAuthHeaders()
    }));
  }

  async createEarning(artistId: number, earningData: any): Promise<void> {
    await firstValueFrom(this.http.post(`${environment.apiUrl}/financial/earnings`, {
      artist_id: artistId,
      ...earningData
    }, {
      headers: this.getAuthHeaders()
    }));
  }

  async addProductExpense(productId: number, expenseData: { expense_description: string; expense_amount: string; date_recorded: string }): Promise<void> {
    await firstValueFrom(this.http.post(`${environment.apiUrl}/products/${productId}/expenses`, expenseData, {
      headers: this.getAuthHeaders()
    }));
  }

  async createProductEarning(productId: number, earningData: { amount: number; description: string; date_recorded: string; calculate_royalties: boolean }): Promise<void> {
    await firstValueFrom(this.http.post(`${environment.apiUrl}/financial/earnings`, {
      product_id: productId,
      type: 'Merch',
      ...earningData
    }, {
      headers: this.getAuthHeaders()
    }));
  }

  async addPaymentMethod(artistId: number, paymentMethodData: any): Promise<void> {
    await firstValueFrom(this.http.post(`${environment.apiUrl}/artists/${artistId}/payment-methods`, {
      ...paymentMethodData
    }, {
      headers: this.getAuthHeaders()
    }));
  }

  async updatePayoutSettings(artistId: number, payoutSettings: PayoutSettings): Promise<void> {
    await firstValueFrom(this.http.put(`${environment.apiUrl}/artists/${artistId}/payout-settings`, payoutSettings, {
      headers: this.getAuthHeaders()
    }));
  }

  async deletePaymentMethod(artistId: number, paymentMethodId: number): Promise<void> {
    await firstValueFrom(this.http.delete(`${environment.apiUrl}/artists/${artistId}/payment-methods/${paymentMethodId}`, {
      headers: this.getAuthHeaders()
    }));
  }

  async setDefaultPaymentMethod(artistId: number, paymentMethodId: number): Promise<void> {
    await firstValueFrom(this.http.put(`${environment.apiUrl}/artists/${artistId}/payment-methods/${paymentMethodId}/set-default`, {}, {
      headers: this.getAuthHeaders()
    }));
  }

  async getDocuments(artistId: number): Promise<any[]> {
    const response = await firstValueFrom(this.http.get<{documents: any[]}>(`${environment.apiUrl}/artists/${artistId}/documents`, {
      headers: this.getAuthHeaders()
    }));

    return response?.documents || [];
  }

  async uploadDocument(artistId: number, file: File, title: string): Promise<any> {
    const formData = new FormData();
    formData.append('document', file);
    formData.append('title', title);

    const headers = new HttpHeaders({
      'Authorization': `Bearer ${localStorage.getItem('auth_token')}`
    });

    const url = `${environment.apiUrl}/artists/${artistId}/documents`;
    const response = await firstValueFrom(this.planLimitService.uploadIfSpace('POST', url, formData,
      this.http.post<any>(url, formData, { headers })
    ));

    return response;
  }

  async deleteDocument(artistId: number, documentId: number): Promise<void> {
    await firstValueFrom(this.http.delete(`${environment.apiUrl}/artists/${artistId}/documents/${documentId}`, {
      headers: this.getAuthHeaders()
    }));
  }

  async getReleaseInformation(artistId: number): Promise<any> {
    const response = await firstValueFrom(this.http.get<any>(`${environment.apiUrl}/artists/${artistId}/releases`, {
      headers: this.getAuthHeaders()
    }));

    return response;
  }

  async updateRoyalties(artistId: number, releases: any[]): Promise<any> {
    const response = await firstValueFrom(this.http.put<any>(`${environment.apiUrl}/artists/${artistId}/royalties`, {
      releases
    }, {
      headers: this.getAuthHeaders()
    }));

    return response;
  }

  async addRecuperableExpense(releaseId: number, expenseData: any): Promise<any> {
    const response = await firstValueFrom(this.http.post<any>(`${environment.apiUrl}/releases/${releaseId}/expenses`, expenseData, {
      headers: this.getAuthHeaders()
    }));

    return response;
  }

  async getWalletBalance(): Promise<number> {
    const response = await firstValueFrom(this.http.get<{balance: number}>(`${environment.apiUrl}/financial/wallet/balance`, {
      headers: this.getAuthHeaders()
    }));

    return response?.balance || 0;
  }

  async getSongSplits(releaseId: number): Promise<ReleaseSongSplits> {
    return firstValueFrom(this.http.get<ReleaseSongSplits>(`${environment.apiUrl}/financial/releases/${releaseId}/song-collaborator-royalties`, {
      headers: this.getAuthHeaders()
    }));
  }

  /** Percentages are decimals from 0 to 1. */
  async updateSongSplits(releaseId: number, updates: SongSplitUpdate[]): Promise<ReleaseSongSplits> {
    return firstValueFrom(this.http.put<ReleaseSongSplits>(`${environment.apiUrl}/financial/releases/${releaseId}/song-collaborator-royalties`, { updates }, {
      headers: this.getAuthHeaders()
    }));
  }

  /** Reset a song's splits to the release's splits. */
  async inheritSongSplits(releaseId: number, songId: number): Promise<ReleaseSongSplits> {
    return firstValueFrom(this.http.post<ReleaseSongSplits>(`${environment.apiUrl}/financial/releases/${releaseId}/song-collaborator-royalties/inherit`, { song_id: songId }, {
      headers: this.getAuthHeaders()
    }));
  }

  async getReleaseExpenses(releaseId: number, page: number = 1, limit: number = 10): Promise<{expenses: any[], pagination: any}> {
    const response = await firstValueFrom(this.http.get<{expenses: any[], pagination: any}>(`${environment.apiUrl}/releases/${releaseId}/expenses?page=${page}&limit=${limit}`, {
      headers: this.getAuthHeaders()
    }));

    return {
      expenses: response?.expenses || [],
      pagination: response?.pagination || {}
    };
  }

  // CSV Download Methods
  async downloadEarningsCSV(artistId: number, filters: any = {}, sortBy?: string, sortDirection?: string, startDate?: string, endDate?: string): Promise<void> {
    let queryParams = `artist_id=${artistId}`;
    
    // Add date range parameters
    if (startDate && endDate) {
      queryParams += `&start_date=${startDate}&end_date=${endDate}`;
    }
    
    // Add filter parameters
    Object.keys(filters).forEach(key => {
      if (filters[key] && filters[key].trim() !== '') {
        queryParams += `&${key}=${encodeURIComponent(filters[key])}`;
      }
    });
    
    // Add sort parameters
    if (sortBy && sortDirection) {
      queryParams += `&sortBy=${encodeURIComponent(sortBy)}&sortDirection=${encodeURIComponent(sortDirection)}`;
    }

    const response = await firstValueFrom(this.http.get(`${environment.apiUrl}/financial/earnings/csv?${queryParams}`, {
      headers: this.getAuthHeaders(),
      responseType: 'blob'
    }));

    // Create download link
    const blob = new Blob([response as any], { type: 'text/csv' });
    const url = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `earnings-${new Date().toISOString().split('T')[0]}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.URL.revokeObjectURL(url);
  }

  async downloadRoyaltiesCSV(artistId: number, filters: any = {}, sortBy?: string, sortDirection?: string, startDate?: string, endDate?: string): Promise<void> {
    let queryParams = `artist_id=${artistId}`;
    
    // Add date range parameters
    if (startDate && endDate) {
      queryParams += `&start_date=${startDate}&end_date=${endDate}`;
    }
    
    // Add filter parameters
    Object.keys(filters).forEach(key => {
      if (filters[key] && filters[key].trim() !== '') {
        queryParams += `&${key}=${encodeURIComponent(filters[key])}`;
      }
    });
    
    // Add sort parameters
    if (sortBy && sortDirection) {
      queryParams += `&sortBy=${encodeURIComponent(sortBy)}&sortDirection=${encodeURIComponent(sortDirection)}`;
    }

    const response = await firstValueFrom(this.http.get(`${environment.apiUrl}/financial/royalties/csv?${queryParams}`, {
      headers: this.getAuthHeaders(),
      responseType: 'blob'
    }));

    // Create download link
    const blob = new Blob([response as any], { type: 'text/csv' });
    const url = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `royalties-${new Date().toISOString().split('T')[0]}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.URL.revokeObjectURL(url);
  }

  async searchEarningTargets(query: string, artistId?: number, includeChildBrands?: boolean): Promise<EarningTarget> {
    let url = `${environment.apiUrl}/financial/earning-targets?search=${encodeURIComponent(query)}`;
    if (artistId) url += `&artist_id=${artistId}`;
    if (includeChildBrands) url += `&include_child_brands=true`;
    return firstValueFrom(this.http.get<EarningTarget>(url, { headers: this.getAuthHeaders() }));
  }
}
