import { Component, Input, Output, EventEmitter, OnInit, OnDestroy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { CdkDragDrop, moveItemInArray, DragDropModule } from '@angular/cdk/drag-drop';
import { Artist } from '../../../../models/artist.model';
import { environment } from 'environments/environment';
import { LightboxComponent } from '../../../../components/shared/lightbox/lightbox.component';
import { ConfirmationService } from '../../../../services/confirmation.service';
import { IconComponent } from '../../../../components/shared/icon/icon.component';
import { FileUploadComponent } from '../../../../components/shared/file-upload/file-upload.component';
import { PlanLimitService } from '../../../../services/plan-limit.service';

export interface ArtistPhoto {
  id: number;
  filename: string;
  caption: string;
  upload_date: string;
  url: string;
  exclude_from_epk: boolean;
  display_order?: number;
}

@Component({
    selector: 'app-artist-gallery-tab',
    imports: [CommonModule, FormsModule, LightboxComponent, DragDropModule, IconComponent, FileUploadComponent],
    templateUrl: './artist-gallery-tab.component.html',
    styleUrl: './artist-gallery-tab.component.scss'
})
export class ArtistGalleryTabComponent implements OnInit, OnDestroy {
  @Input() artist: Artist | null = null;
  @Input() isReadOnly = false;
  @Output() alertMessage = new EventEmitter<{type: 'success' | 'error', message: string}>();
  @Output() profilePhotoUpdated = new EventEmitter<Artist>();

  photos: ArtistPhoto[] = [];
  epkFilter: 'all' | 'visible' | 'hidden' = 'all';
  loading = false;
  uploading = false;
  selectedFiles: File[] | null = null;
  uploadProgress = 0;
  editingCaptions: { [key: number]: boolean } = {};
  editingCaptionTexts: { [key: number]: string } = {};
  
  // Reorder mode
  reorderMode = false;
  savingReorder = false;

  // Lightbox properties
  showLightbox = false;
  lightboxImageUrl = '';
  lightboxImageAlt = '';
  lightboxCaption = '';

  // Kebab menu (mobile)
  openKebabMenuId: number | null = null;

  constructor(
    private http: HttpClient,
    private confirmationService: ConfirmationService,
    private planLimitService: PlanLimitService,
  ) {}

  ngOnInit(): void {
    if (this.artist) {
      this.loadPhotos();
    }
  }

  ngOnDestroy(): void {}

  ngOnChanges(): void {
    if (this.artist) {
      this.loadPhotos();
    }
  }

  get filteredPhotos(): ArtistPhoto[] {
    if (this.epkFilter === 'all') {
      return this.photos;
    } else if (this.epkFilter === 'visible') {
      return this.photos.filter(photo => !photo.exclude_from_epk);
    } else { // 'hidden'
      return this.photos.filter(photo => photo.exclude_from_epk);
    }
  }

  private getAuthHeaders(): HttpHeaders {
    const token = localStorage.getItem('auth_token');
    return new HttpHeaders({
      'Authorization': `Bearer ${token}`
    });
  }

  loadPhotos(): void {
    if (!this.artist) return;

    this.loading = true;
    
    this.http.get<{photos: ArtistPhoto[]}>(`${environment.apiUrl}/artists/${this.artist.id}/photos`, {
      headers: this.getAuthHeaders()
    }).subscribe({
      next: (data) => {
        // Ensure exclude_from_epk is properly converted to boolean
        this.photos = data.photos.map(photo => ({
          ...photo,
          exclude_from_epk: Boolean(photo.exclude_from_epk)
        }));
        this.loading = false;
      },
      error: (error) => {
        console.error('Error loading photos:', error);
        this.alertMessage.emit({
          type: 'error',
          message: 'Failed to load photo gallery.'
        });
        this.loading = false;
      }
    });
  }

  onFilesSelected(files: File[]): void {
    if (files.length > 0) {
      this.selectedFiles = files;
    }
  }

  async uploadPhotos(): Promise<void> {
    if (!this.artist || !this.selectedFiles || this.selectedFiles.length === 0) {
      return;
    }

    this.uploading = true;
    this.uploadProgress = 0;

    const formData = new FormData();

    for (const file of this.selectedFiles) {

      // Validate file type
      const allowedTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/gif'];
      if (!allowedTypes.includes(file.type)) {
        this.alertMessage.emit({
          type: 'error',
          message: `File ${file.name} is not a valid image format.`
        });
        continue;
      }

      // Validate file size (max 10MB)
      if (file.size > 10 * 1024 * 1024) {
        this.alertMessage.emit({
          type: 'error',
          message: `File ${file.name} is too large (max 10MB).`
        });
        continue;
      }

      formData.append('photos', file);
    }

    const url = `${environment.apiUrl}/artists/${this.artist.id}/photos`;
    this.planLimitService.uploadIfSpace('POST', url, formData,
      this.http.post<{success: boolean, message: string, photos: ArtistPhoto[]}>(url, formData, {
        headers: this.getAuthHeaders(),
        reportProgress: true,
        observe: 'events'
      })
    ).subscribe({
      next: (event: any) => {
        if (event.type === 4) { // HttpEventType.Response
          const response = event.body;
          if (response.success) {
            this.photos = [...this.photos, ...response.photos];
            this.alertMessage.emit({
              type: 'success',
              message: response.message || 'Photos uploaded successfully!'
            });
            this.selectedFiles = null;
            this.planLimitService.refreshStorageInfo();
          } else {
            this.alertMessage.emit({
              type: 'error',
              message: response.message || 'Failed to upload photos.'
            });
          }
          this.uploading = false;
          this.uploadProgress = 0;
        } else if (event.type === 1) { // HttpEventType.UploadProgress
          if (event.total) {
            this.uploadProgress = Math.round(100 * event.loaded / event.total);
          }
        }
      },
      error: (error) => {
        this.uploading = false;
        this.uploadProgress = 0;
        if (this.planLimitService.handleLimitError(error)) return;
        console.error('Error uploading photos:', error);
        this.alertMessage.emit({
          type: 'error',
          message: 'An error occurred while uploading photos.'
        });
      }
    });
  }

  startEditingCaption(photo: ArtistPhoto): void {
    this.editingCaptions[photo.id] = true;
    this.editingCaptionTexts[photo.id] = photo.caption || '';
  }

  cancelEditingCaption(photoId: number): void {
    this.editingCaptions[photoId] = false;
    delete this.editingCaptionTexts[photoId];
  }

  saveCaption(photo: ArtistPhoto): void {
    if (!this.artist) return;

    const newCaption = this.editingCaptionTexts[photo.id] || '';
    
    this.http.put<{success: boolean, message: string}>(
      `${environment.apiUrl}/artists/${this.artist.id}/photos/${photo.id}/caption`,
      { caption: newCaption },
      { headers: this.getAuthHeaders() }
    ).subscribe({
      next: (response) => {
        if (response.success) {
          photo.caption = newCaption;
          this.editingCaptions[photo.id] = false;
          delete this.editingCaptionTexts[photo.id];
          this.alertMessage.emit({
            type: 'success',
            message: 'Caption updated successfully!'
          });
        } else {
          this.alertMessage.emit({
            type: 'error',
            message: response.message || 'Failed to update caption.'
          });
        }
      },
      error: (error) => {
        console.error('Error updating caption:', error);
        this.alertMessage.emit({
          type: 'error',
          message: 'An error occurred while updating the caption.'
        });
      }
    });
  }

  async deletePhoto(photo: ArtistPhoto): Promise<void> {
    if (!this.artist) return;

    const confirmed = await this.confirmationService.confirm({
      title: 'Delete Photo',
      message: 'Are you sure you want to delete this photo?',
      warning: 'This action cannot be undone.',
      confirmText: 'Delete',
      cancelText: 'Cancel',
      type: 'danger'
    });

    if (!confirmed) {
      return;
    }

    this.http.delete<{success: boolean, message: string}>(
      `${environment.apiUrl}/artists/${this.artist.id}/photos/${photo.id}`,
      { headers: this.getAuthHeaders() }
    ).subscribe({
      next: (response) => {
        if (response.success) {
          this.photos = this.photos.filter(p => p.id !== photo.id);
          
          // If the deleted photo was the profile photo, update the artist state
          if (this.artist?.profile_photo_id === photo.id) {
            const updatedArtist: Artist = {
              ...this.artist!,
              profile_photo: '',
              profile_photo_id: undefined,
              profilePhotoImage: undefined
            };
            this.profilePhotoUpdated.emit(updatedArtist);
          }
          
          this.alertMessage.emit({
            type: 'success',
            message: 'Photo deleted successfully!'
          });
        } else {
          this.alertMessage.emit({
            type: 'error',
            message: response.message || 'Failed to delete photo.'
          });
        }
      },
      error: (error) => {
        console.error('Error deleting photo:', error);
        this.alertMessage.emit({
          type: 'error',
          message: 'An error occurred while deleting the photo.'
        });
      }
    });
  }

  toggleExcludeFromEPK(photo: ArtistPhoto): void {
    if (!this.artist) return;

    this.http.patch<{success: boolean, exclude_from_epk: boolean, message: string}>(
      `${environment.apiUrl}/artists/${this.artist.id}/photos/${photo.id}/exclude-from-epk`,
      {},
      { headers: this.getAuthHeaders() }
    ).subscribe({
      next: (response) => {
        if (response.success) {
          // Convert to boolean in case backend returns 0/1
          photo.exclude_from_epk = Boolean(response.exclude_from_epk);
          this.alertMessage.emit({
            type: 'success',
            message: response.message
          });
        } else {
          this.alertMessage.emit({
            type: 'error',
            message: response.message || 'Failed to update photo EPK visibility.'
          });
        }
      },
      error: (error) => {
        console.error('Error toggling EPK visibility:', error);
        this.alertMessage.emit({
          type: 'error',
          message: 'An error occurred while updating photo EPK visibility.'
        });
      }
    });
  }

  getPhotoUrl(photo: ArtistPhoto): string {
    // Same approach as profile photo - check if URL is absolute or relative
    if (photo.url.startsWith('http')) {
      return photo.url; // Already absolute URL (S3 or external)
    }
    
    // For relative URLs, prepend the API base URL
    return `${environment.apiUrl}${photo.url}`;
  }

  formatDate(dateString: string): string {
    const date = new Date(dateString);
    return date.toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric'
    });
  }

  getSelectedFilesArray(): File[] {
    return this.selectedFiles ?? [];
  }

  // Lightbox methods
  openLightbox(photo: ArtistPhoto): void {
    this.lightboxImageUrl = this.getPhotoUrl(photo);
    this.lightboxImageAlt = photo.caption || 'Artist photo';
    this.lightboxCaption = photo.caption || '';
    this.showLightbox = true;
  }

  closeLightbox(): void {
    this.showLightbox = false;
    this.lightboxImageUrl = '';
    this.lightboxImageAlt = '';
    this.lightboxCaption = '';
  }

  toggleReorderMode(): void {
    this.reorderMode = !this.reorderMode;
  }

  onDrop(event: CdkDragDrop<ArtistPhoto[]>): void {
    if (event.previousIndex === event.currentIndex) return;

    // Apply reorder to the filtered list, then map back to full photos array
    const filtered = this.filteredPhotos;
    moveItemInArray(filtered, event.previousIndex, event.currentIndex);

    // Rebuild photos array with reordered filtered items in place
    if (this.epkFilter === 'all') {
      this.photos = [...filtered];
    } else {
      // Replace matching items in the full array while keeping non-matching ones in place
      const result: ArtistPhoto[] = [];
      let filteredIdx = 0;
      for (const photo of this.photos) {
        const inFiltered = this.epkFilter === 'visible' ? !photo.exclude_from_epk : photo.exclude_from_epk;
        if (inFiltered) {
          result.push(filtered[filteredIdx++]);
        } else {
          result.push(photo);
        }
      }
      this.photos = result;
    }

    this.savePhotoOrder();
  }

  private savePhotoOrder(): void {
    if (!this.artist) return;

    this.savingReorder = true;
    const photoIds = this.photos.map(p => p.id);

    this.http.put<{success: boolean, message: string}>(
      `${environment.apiUrl}/artists/${this.artist.id}/photos/reorder`,
      { photoIds },
      { headers: this.getAuthHeaders() }
    ).subscribe({
      next: (response) => {
        this.savingReorder = false;
        if (!response.success) {
          this.alertMessage.emit({ type: 'error', message: 'Failed to save photo order.' });
        }
      },
      error: (error) => {
        console.error('Error saving photo order:', error);
        this.savingReorder = false;
        this.alertMessage.emit({ type: 'error', message: 'Failed to save photo order.' });
      }
    });
  }

  onPhotoDoubleClick(photo: ArtistPhoto): void {
    this.openLightbox(photo);
  }

  toggleKebabMenu(photoId: number, event: Event): void {
    event.stopPropagation();
    this.openKebabMenuId = this.openKebabMenuId === photoId ? null : photoId;
  }

  closeKebabMenu(): void {
    this.openKebabMenuId = null;
  }

  async setAsProfilePhoto(photo: ArtistPhoto): Promise<void> {
    if (!this.artist) return;

    const confirmed = await this.confirmationService.confirm({
      title: 'Set Profile Photo',
      message: 'Set this photo as the profile photo?',
      confirmText: 'Yes',
      cancelText: 'No',
      type: 'info'
    });

    if (!confirmed) {
      return;
    }

    this.http.put<{success: boolean, message: string}>(
      `${environment.apiUrl}/artists/${this.artist.id}/photos/${photo.id}/set-profile`,
      {},
      { headers: this.getAuthHeaders() }
    ).subscribe({
      next: (response) => {
        if (response.success) {
          // Update the local artist object with the new profile photo info
          const updatedArtist: Artist = {
            ...this.artist!,
            profile_photo: photo.url,
            profile_photo_id: photo.id,
            profilePhotoImage: {
              id: photo.id,
              path: photo.url,
              credits: photo.caption,
              date_uploaded: new Date(photo.upload_date)
            }
          };

          // Emit the updated artist so parent components can update their state
          this.profilePhotoUpdated.emit(updatedArtist);
          
          this.alertMessage.emit({
            type: 'success',
            message: 'Profile photo updated successfully!'
          });
        } else {
          this.alertMessage.emit({
            type: 'error',
            message: response.message || 'Failed to set profile photo.'
          });
        }
      },
      error: (error) => {
        console.error('Error setting profile photo:', error);
        this.alertMessage.emit({
          type: 'error',
          message: 'An error occurred while setting the profile photo.'
        });
      }
    });
  }
}