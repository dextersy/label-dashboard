import { Component, Input, Output, EventEmitter, OnInit, OnChanges, Inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Router } from '@angular/router';
import { Artist, ArtistCustomField } from '../../../../models/artist.model';
import { environment } from 'environments/environment';
import { QuillModule } from 'ngx-quill';
import { FloatingActionBarComponent } from '../../../../components/shared/floating-action-bar/floating-action-bar.component';
import { IconComponent } from '../../../../components/shared/icon/icon.component';
import { FileUploadComponent } from '../../../../components/shared/file-upload/file-upload.component';
import { PlanLimitService } from '../../../../services/plan-limit.service';

export interface ArtistProfile extends Artist {
  bio?: string;
  website_page_url?: string;
  facebook_handle?: string;
  instagram_handle?: string;
  twitter_handle?: string;
  tiktok_handle?: string;
  youtube_channel?: string;
  profile_photo_id?: number;
  profilePhotoImage?: {
    id: number;
    path: string;
    credits?: string;
    date_uploaded: Date;
  };
  status?: 'Active' | 'Inactive';
  custom_data?: Record<string, any>;
}

@Component({
    selector: 'app-artist-profile-tab',
    imports: [CommonModule, FormsModule, QuillModule, FloatingActionBarComponent, IconComponent, FileUploadComponent],
    templateUrl: './artist-profile-tab.component.html',
    styleUrl: './artist-profile-tab.component.scss'
})
export class ArtistProfileTabComponent implements OnInit, OnChanges {
  @Input() artist: ArtistProfile | null = null;
  @Input() isAdmin = false;
  @Input() isReadOnly = false;
  @Input() customFields: ArtistCustomField[] = [];
  @Output() alertMessage = new EventEmitter<{type: 'success' | 'error', message: string}>();
  @Output() artistUpdated = new EventEmitter<ArtistProfile>();

  editingCustomData: Record<string, any> = {};
  savingStatus = false;

  editingProfile: ArtistProfile = {
    id: 0,
    name: '',
    bio: '',
    website_page_url: '',
    facebook_handle: '',
    instagram_handle: '',
    twitter_handle: '',
    tiktok_handle: '',
    youtube_channel: '',
    band_members: ''
  } as ArtistProfile;
  saving = false;
  selectedFile: File | null = null;
  uploadProgress = 0;

  editingFields: Set<string> = new Set();
  dirtyFields: Set<string> = new Set();
  private fieldOriginals: Map<string, any> = new Map();
  private savedProfile: ArtistProfile | null = null;

  startEditing(field: string): void {
    if (field.startsWith('cf_')) {
      const key = field.slice(3);
      this.fieldOriginals.set(field, this.editingCustomData[key]);
    } else {
      this.fieldOriginals.set(field, (this.editingProfile as any)[field]);
    }
    this.editingFields.add(field);
  }

  cancelEditing(field: string): void {
    if (this.fieldOriginals.has(field)) {
      if (field.startsWith('cf_')) {
        const key = field.slice(3);
        this.editingCustomData[key] = this.fieldOriginals.get(field);
      } else {
        (this.editingProfile as any)[field] = this.fieldOriginals.get(field);
        if (field === 'bio') {
          this.bioCharCount = this.getPlainTextLength(this.editingProfile.bio || '');
        }
      }
      this.fieldOriginals.delete(field);
    }
    this.editingFields.delete(field);
    if (field.startsWith('cf_')) {
      // If no other custom fields are dirty, remove custom_data from dirty set
      // (simplified: leave dirty tracking to the onCustomDataChange method)
    } else {
      const savedValue = this.savedProfile ? (this.savedProfile as any)[field] : undefined;
      const currentValue = (this.editingProfile as any)[field];
      if (currentValue !== savedValue) {
        this.dirtyFields.add(field);
      } else {
        this.dirtyFields.delete(field);
      }
    }
  }

  stopEditing(field: string): void {
    this.fieldOriginals.delete(field);
    this.editingFields.delete(field);
    if (!field.startsWith('cf_')) {
      const savedValue = this.savedProfile ? (this.savedProfile as any)[field] : undefined;
      const currentValue = (this.editingProfile as any)[field];
      if (currentValue !== savedValue) {
        this.dirtyFields.add(field);
      } else {
        this.dirtyFields.delete(field);
      }
    }
  }

  isEditing(field: string): boolean {
    return this.editingFields.has(field);
  }

  hasActiveEdits(): boolean {
    return this.editingFields.size > 0;
  }

  hasDirtyFields(): boolean {
    return this.dirtyFields.size > 0;
  }

  isFormDirty(): boolean {
    return this.dirtyFields.size > 0;
  }

  inputWidth(value: string | undefined, placeholder: string = ''): string {
    const len = Math.max(value?.length || 0, placeholder.length, 10);
    return (len + 4) + 'ch';
  }

  quillConfig = {
    toolbar: [
      ['bold', 'italic'],
      [{ 'list': 'ordered'}, { 'list': 'bullet' }],
      ['clean']
    ]
  };

  // Character limits for rich text fields (visible characters, not HTML)
  bioCharLimit = 5000;
  bioCharCount = 0;

  constructor(private http: HttpClient, private router: Router, private planLimitService: PlanLimitService) {}

  onBioContentChanged(event: any): void {
    // event.text contains the plain text without HTML tags
    // Quill adds a trailing newline, so we trim it
    const text = event.text ? event.text.replace(/\n$/, '') : '';
    this.bioCharCount = text.length;
  }

  private getPlainTextLength(html: string): number {
    if (!html) return 0;
    // Create a temporary element to extract plain text from HTML
    const temp = document.createElement('div');
    temp.innerHTML = html;
    const text = temp.textContent || temp.innerText || '';
    return text.replace(/\n$/, '').length;
  }

  ngOnInit(): void {
    if (this.artist) {
      this.editingProfile = { ...this.artist };
      this.savedProfile = { ...this.artist };
      this.bioCharCount = this.getPlainTextLength(this.artist.bio || '');
      this.editingCustomData = this.normalizeCustomDataForEditing(this.artist.custom_data || {});
    }
  }

  ngOnChanges(): void {
    if (this.artist) {
      this.editingProfile = { ...this.artist };
      this.savedProfile = { ...this.artist };
      this.bioCharCount = this.getPlainTextLength(this.artist.bio || '');
      this.editingCustomData = this.normalizeCustomDataForEditing(this.artist.custom_data || {});
      this.dirtyFields.clear();
      this.editingFields.clear();
      this.fieldOriginals.clear();
    }
  }

  async setStatus(status: 'Active' | 'Inactive'): Promise<void> {
    if (!this.artist || !this.isAdmin || this.savingStatus) return;
    if (this.editingProfile.status === status) return;

    if (status === 'Active') {
      const blocked = await this.planLimitService.checkLimit('artists');
      if (blocked) return;
    }

    this.savingStatus = true;
    const headers = this.getAuthHeaders();
    const formData = new FormData();
    formData.append('status', status);

    this.http.put<{message: string, artist: ArtistProfile}>(
      `${environment.apiUrl}/artists/${this.artist.id}`,
      formData,
      { headers }
    ).subscribe({
      next: (response) => {
        if (response?.artist) {
          this.editingProfile.status = response.artist.status;
          this.artistUpdated.emit(response.artist);
          this.alertMessage.emit({ type: 'success', message: `Artist marked as ${status}.` });
        }
        this.savingStatus = false;
      },
      error: () => {
        this.alertMessage.emit({ type: 'error', message: 'Failed to update artist status.' });
        this.savingStatus = false;
      }
    });
  }

  onCustomDataChange(key: string, value: any): void {
    this.editingCustomData[key] = value;
    this.dirtyFields.add('custom_data');
  }

  // Array-type custom fields are stored in the DB as JS arrays but edited as comma-separated strings
  private normalizeCustomDataForEditing(data: Record<string, any>): Record<string, any> {
    const result: Record<string, any> = {};
    for (const key of Object.keys(data)) {
      result[key] = Array.isArray(data[key]) ? data[key].join(', ') : data[key];
    }
    return result;
  }

  private buildCustomDataForSave(): Record<string, any> {
    const result: Record<string, any> = { ...this.editingCustomData };
    for (const field of this.customFields) {
      if (field.type === 'array' && typeof result[field.key] === 'string') {
        result[field.key] = result[field.key].split(',').map((s: string) => s.trim()).filter((s: string) => s.length > 0);
      }
    }
    return result;
  }

  private getAuthHeaders(): HttpHeaders {
    const token = localStorage.getItem('auth_token');
    return new HttpHeaders({
      'Authorization': `Bearer ${token}`
    });
  }

  onFileSelected(file: File): void {
    // Validate file type
    const allowedTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/gif'];
    if (!allowedTypes.includes(file.type)) {
      this.alertMessage.emit({
        type: 'error',
        message: 'Please select a valid image file (JPEG, PNG, or GIF).'
      });
      return;
    }

    // Validate file size (max 5MB)
    if (file.size > 5 * 1024 * 1024) {
      this.alertMessage.emit({
        type: 'error',
        message: 'File size must be less than 5MB.'
      });
      return;
    }

    this.selectedFile = file;
    this.dirtyFields.add('profile_photo');

    // Preview the selected image
    const reader = new FileReader();
    reader.onload = (e) => {
      if (e.target?.result) {
        this.editingProfile.profile_photo = e.target.result as string;
      }
    };
    reader.readAsDataURL(file);
  }

  saveProfile(): void {
    if (!this.artist) return;

    if (this.bioCharCount > this.bioCharLimit) {
      this.alertMessage.emit({
        type: 'error',
        message: `Biography exceeds the ${this.bioCharLimit.toLocaleString()} character limit.`
      });
      return;
    }

    this.saving = true;
    this.uploadProgress = 0;

    const formData = new FormData();
    formData.append('artist_id', this.artist.id.toString());
    formData.append('name', this.editingProfile.name || '');
    formData.append('band_members', this.editingProfile.band_members || '');
    formData.append('bio', this.editingProfile.bio || '');
    formData.append('website_page_url', this.editingProfile.website_page_url || '');
    formData.append('facebook_handle', this.editingProfile.facebook_handle || '');
    formData.append('instagram_handle', this.editingProfile.instagram_handle || '');
    formData.append('twitter_handle', this.editingProfile.twitter_handle || '');
    formData.append('tiktok_handle', this.editingProfile.tiktok_handle || '');
    formData.append('youtube_channel', this.editingProfile.youtube_channel || '');
    formData.append('notify_changes', 'true');
    if (Object.keys(this.editingCustomData).length > 0) {
      formData.append('custom_data', JSON.stringify(this.buildCustomDataForSave()));
    }

    if (this.selectedFile) {
      formData.append('profile_photo', this.selectedFile);
    }

    const url = `${environment.apiUrl}/artists/${this.artist.id}`;
    this.planLimitService.uploadIfSpace('PUT', url, formData,
      this.http.put<{message: string, artist: ArtistProfile}>(url, formData, {
        headers: this.getAuthHeaders(),
        reportProgress: true,
        observe: 'events'
      })
    ).subscribe({
      next: (event: any) => {
        if (event.type === 4) { // HttpEventType.Response
          const response = event.body;
          if (response && response.artist) {
            this.artistUpdated.emit(response.artist);
            this.alertMessage.emit({
              type: 'success',
              message: response.message || 'Artist profile updated successfully!'
            });
            this.selectedFile = null;
            this.dirtyFields.clear();
            this.editingCustomData = this.normalizeCustomDataForEditing(response.artist.custom_data || {});
            this.savedProfile = { ...response.artist };
          } else {
            this.alertMessage.emit({
              type: 'error',
              message: response?.message || 'Failed to update artist profile.'
            });
          }
          this.saving = false;
        } else if (event.type === 1) { // HttpEventType.UploadProgress
          if (event.total) {
            this.uploadProgress = Math.round(100 * event.loaded / event.total);
          }
        }
      },
      error: (error) => {
        this.saving = false;
        this.uploadProgress = 0;
        if (this.planLimitService.handleLimitError(error)) return;
        console.error('Error updating artist profile:', error);
        this.alertMessage.emit({
          type: 'error',
          message: 'An error occurred while updating the profile.'
        });
      }
    });
  }

  getProfilePhotoUrl(): string {
    if (this.editingProfile.profile_photo && this.editingProfile.profile_photo.startsWith('data:')) {
      return this.editingProfile.profile_photo; // Preview image
    }

    // Use gallery image if available (profile_photo_id)
    if (this.editingProfile.profilePhotoImage?.path) {
      return this.editingProfile.profilePhotoImage.path;
    }
    
    // Fallback to legacy profile_photo field
    if (this.editingProfile.profile_photo) {
      return this.editingProfile.profile_photo.startsWith('http') 
        ? this.editingProfile.profile_photo 
        : `${environment.apiUrl}/uploads/artists/${this.editingProfile.profile_photo}`;
    }
    
    return 'assets/img/placeholder.jpg';
  }

  isFormValid(): boolean {
    // Basic validation - artist name is required
    return !!(this.editingProfile.name && this.editingProfile.name.trim().length > 0);
  }
}