import { Injectable } from '@angular/core';
import { HttpClient, HttpHeaders, HttpEvent, HttpResponse } from '@angular/common/http';
import { Observable, retry, throwError, timer } from 'rxjs';
import { environment } from '../../environments/environment';
import { PlanLimitService } from './plan-limit.service';

export interface SongCollaborator {
  id?: number;
  artist_id: number;
  artist?: any;
  streaming_royalty_percentage?: number;
  streaming_royalty_type?: string;
  sync_royalty_percentage?: number;
  sync_royalty_type?: string;
  download_royalty_percentage?: number;
  download_royalty_type?: string;
  physical_royalty_percentage?: number;
  physical_royalty_type?: string;
  isReleaseArtist?: boolean; // UI-only flag
}

export interface Songwriter {
  id: number;
  name: string;
  pro_affiliation?: string;
  ipi_number?: string;
}

export interface SongAuthor {
  id?: number;
  songwriter_id: number;
  songwriter?: Songwriter;
  share_percentage?: number;
}

export interface SongComposer {
  id?: number;
  songwriter_id: number;
  songwriter?: Songwriter;
  share_percentage?: number;
}

export interface Song {
  id?: number;
  title: string;
  track_number?: number;
  duration?: number;
  lyrics?: string;
  audio_file?: string;
  audio_file_mp3?: string;
  isrc?: string;
  spotify_link?: string;
  apple_music_link?: string;
  youtube_link?: string;
  collaborators?: SongCollaborator[];
  authors?: SongAuthor[];
  composers?: SongComposer[];
  releases?: any[];
  createdAt?: Date;
  updatedAt?: Date;
}

export interface SongFormData {
  release_id: number;
  title: string;
  track_number?: number;
  duration?: number;
  lyrics?: string;
  isrc?: string;
  spotify_link?: string;
  apple_music_link?: string;
  youtube_link?: string;
  collaborators?: SongCollaborator[];
  authors?: SongAuthor[];
  composers?: SongComposer[];
}

@Injectable({
  providedIn: 'root'
})
export class SongService {
  private baseUrl = environment.apiUrl;
  /** Settles when the last queued audio upload has ended */
  private audioUploadsDone: Promise<void> = Promise.resolve();

  constructor(private http: HttpClient, private planLimitService: PlanLimitService) { }

  private getAuthHeaders(): HttpHeaders {
    const token = localStorage.getItem('auth_token');
    return new HttpHeaders({
      'Authorization': token ? `Bearer ${token}` : ''
    });
  }

  getSongsByRelease(releaseId: number): Observable<{ songs: Song[] }> {
    return this.http.get<{ songs: Song[] }>(
      `${this.baseUrl}/songs/release/${releaseId}`,
      { headers: this.getAuthHeaders() }
    );
  }

  getSong(id: number): Observable<{ song: Song }> {
    return this.http.get<{ song: Song }>(
      `${this.baseUrl}/songs/${id}`,
      { headers: this.getAuthHeaders() }
    );
  }

  createSong(songData: SongFormData): Observable<{ song: Song }> {
    return this.http.post<{ song: Song }>(
      `${this.baseUrl}/songs`,
      songData,
      { headers: this.getAuthHeaders() }
    );
  }

  updateSong(id: number, songData: Partial<SongFormData>): Observable<{ song: Song }> {
    return this.http.put<{ song: Song }>(
      `${this.baseUrl}/songs/${id}`,
      songData,
      { headers: this.getAuthHeaders() }
    );
  }

  deleteSong(id: number, releaseId?: number): Observable<{ message: string; song_deleted?: boolean }> {
    const url = releaseId
      ? `${this.baseUrl}/songs/${id}/release/${releaseId}`
      : `${this.baseUrl}/songs/${id}`;
    return this.http.delete<{ message: string; song_deleted?: boolean }>(
      url,
      { headers: this.getAuthHeaders() }
    );
  }

  uploadAudio(songId: number, audioFile: File): Observable<HttpEvent<{ message: string; audio_file: string; audio_file_size: number; audio_file_mp3?: string; audio_file_mp3_size?: number; duration: number | null }>> {
    const formData = new FormData();
    formData.append('audio', audioFile);

    const token = localStorage.getItem('auth_token');
    const headers = new HttpHeaders({
      'Authorization': token ? `Bearer ${token}` : ''
    });

    const url = `${this.baseUrl}/songs/${songId}/audio`;
    const upload = this.planLimitService.uploadIfSpace('POST', url, formData,
      this.http.post<{ message: string; audio_file: string; audio_file_size: number; audio_file_mp3?: string; audio_file_mp3_size?: number; duration: number | null }>(url, formData, {
        headers,
        reportProgress: true,
        observe: 'events'
      }),
      true
    );

    // One master at a time, and the API may ask us to wait while it handles other people's
    return this.afterOtherAudioUploads(upload.pipe(
      retry({
        count: 90,
        delay: error => error?.status === 409 && error?.error?.error === 'UPLOADS_BUSY'
          ? timer(10_000)
          : throwError(() => error)
      })
    ));
  }

  /** Delays `upload` until the audio uploads queued before it have finished, failed or been cancelled. */
  private afterOtherAudioUploads<T>(upload: Observable<T>): Observable<T> {
    return new Observable<T>(subscriber => {
      const previous = this.audioUploadsDone;
      this.audioUploadsDone = previous.then(() => new Promise<void>(resolve => {
        subscriber.add(resolve); // runs at once if already cancelled
        if (!subscriber.closed) subscriber.add(upload.subscribe(subscriber));
      }));
    });
  }

  searchSongsInBrand(search: string, excludeReleaseId?: number): Observable<{ songs: Song[] }> {
    let params = `?search=${encodeURIComponent(search)}`;
    if (excludeReleaseId) {
      params += `&excludeReleaseId=${excludeReleaseId}`;
    }
    return this.http.get<{ songs: Song[] }>(
      `${this.baseUrl}/songs/search${params}`,
      { headers: this.getAuthHeaders() }
    );
  }

  addExistingSongToRelease(releaseId: number, songId: number): Observable<{ song: Song }> {
    return this.http.post<{ song: Song }>(
      `${this.baseUrl}/songs/release/${releaseId}/add-existing`,
      { song_id: songId },
      { headers: this.getAuthHeaders() }
    );
  }

  reorderSongs(releaseId: number, songOrder: number[]): Observable<{ songs: Song[] }> {
    return this.http.put<{ songs: Song[] }>(
      `${this.baseUrl}/songs/release/${releaseId}/reorder`,
      { songOrder },
      { headers: this.getAuthHeaders() }
    );
  }

  downloadSongMaster(songId: number): Observable<HttpResponse<Blob>> {
    return this.http.get(`${this.baseUrl}/songs/${songId}/download-master`, {
      headers: this.getAuthHeaders(),
      responseType: 'blob',
      observe: 'response'
    });
  }

  downloadSongMp3(songId: number): Observable<HttpResponse<Blob>> {
    return this.http.get(`${this.baseUrl}/songs/${songId}/download-mp3`, {
      headers: this.getAuthHeaders(),
      responseType: 'blob',
      observe: 'response'
    });
  }
}
