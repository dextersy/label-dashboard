import { Component, OnInit, OnDestroy, ChangeDetectorRef, ViewChild } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router, ActivatedRoute } from '@angular/router';
import { Subscription } from 'rxjs';
import { Artist } from '../../../models/artist.model';
import { ReleaseService, Release } from '../../../services/release.service';
import { AuthService } from '../../../services/auth.service';
import { SongService } from '../../../services/song.service';
import { NotificationService } from '../../../services/notification.service';
import { ConfirmationService } from '../../../services/confirmation.service';
import { PlanLimitService } from '../../../services/plan-limit.service';
import { ArtistStateService } from '../../../services/artist-state.service';
import { BreadcrumbComponent } from '../../../shared/breadcrumb/breadcrumb.component';
import { ReleaseInfoSectionComponent, ReleaseInfoData } from './release-info-section/release-info-section.component';
import { TrackListSectionComponent, TrackListData } from './track-list-section/track-list-section.component';
import { AlbumCreditsSectionComponent, AlbumCreditsData } from './album-credits-section/album-credits-section.component';
import { SubmissionSectionComponent } from './submission-section/submission-section.component';
import { ReleaseViewComponent } from './release-view/release-view.component';
import { ReleasePlanningTabComponent } from './release-planning-tab/release-planning-tab.component';
import { ValidationResult } from '../../../services/release-validation.service';
import { ReleaseValidationService } from '../../../services/release-validation.service';
import { ReleaseSubmittedService } from '../../../services/release-submitted.service';
import { HasUnsavedChanges } from '../../../guards/unsaved-changes.guard';
import { InPageNavComponent, InPageNavTab } from '../../../components/shared/in-page-nav/in-page-nav.component';
import { IconComponent } from '../../../components/shared/icon/icon.component';

export type ReleaseSubmissionSection = 'info' | 'credits' | 'tracks' | 'submit';

@Component({
    selector: 'app-release-submission',
    imports: [
        CommonModule,
        InPageNavComponent,
        BreadcrumbComponent,
        ReleaseInfoSectionComponent,
        AlbumCreditsSectionComponent,
        TrackListSectionComponent,
        SubmissionSectionComponent,
        ReleaseViewComponent,
        ReleasePlanningTabComponent,
        IconComponent],
    templateUrl: './release-submission.component.html',
    styleUrl: './release-submission.component.scss'
})
export class ReleaseSubmissionComponent implements OnInit, OnDestroy, HasUnsavedChanges {
  @ViewChild(ReleaseViewComponent) private releaseViewComponent?: ReleaseViewComponent;

  artist: Artist | null = null;
  private subscriptions: Subscription = new Subscription();
  private programmaticArtistChange = false;

  private _activeSection: ReleaseSubmissionSection = 'info';
  private sectionFromQueryParam: ReleaseSubmissionSection | null = null;

  get activeSection(): ReleaseSubmissionSection {
    return this._activeSection;
  }

  set activeSection(value: ReleaseSubmissionSection) {
    this._activeSection = value;
    this.cdr.detectChanges();
  }
  isSubmitting = false;
  isEditing = false; // Track if we're editing an existing release
  isLoading = false; // True while the release is being fetched (suppresses premature form flash)
  showReadOnlyView = false; // Track if we should show read-only view for non-draft releases
  activeReadOnlySection: 'details' | 'planning' = 'details';

  // Section data
  releaseInfoData: ReleaseInfoData | null = null;
  albumCreditsData: AlbumCreditsData | null = null;
  trackListData: TrackListData | null = null;
  releaseId: number | null = null;
  editingRelease: any = null; // Store the full release data when editing
  releaseForView: Release | null = null; // Release data formatted for the view component

  // Validation states
  isReleaseInfoValid = false;
  isAlbumCreditsValid = false;
  releaseInfoValidation: ValidationResult | null = null;
  albumCreditsValidation: ValidationResult | null = null;
  trackListValidation: ValidationResult | null = null;

  constructor(
    private releaseService: ReleaseService,
    private authService: AuthService,
    private songService: SongService,
    private notificationService: NotificationService,
    private confirmationService: ConfirmationService,
    private artistStateService: ArtistStateService,
    private validationService: ReleaseValidationService,
    private releaseSubmittedService: ReleaseSubmittedService,
    private planLimitService: PlanLimitService,
    private router: Router,
    private route: ActivatedRoute,
    private cdr: ChangeDetectorRef
  ) {}

  ngOnInit(): void {
    // Subscribe to artist state changes.
    // - First emission: capture initial artist (component load).
    // - Programmatic change (Fix 1): update artist + initialArtistId without side-effects.
    // - User-driven change (Fix 2 & 3): navigate away (edit) or reinit form (new release).
    let initialArtistId: number | null | undefined = undefined;
    this.subscriptions.add(
      this.artistStateService.selectedArtist$.subscribe(artist => {
        if (this.programmaticArtistChange) {
          this.programmaticArtistChange = false;
          this.artist = artist;
          initialArtistId = artist?.id ?? null;
          return;
        }

        if (initialArtistId === undefined) {
          // First emission on subscribe — just capture artist without triggering nav
          this.artist = artist;
          initialArtistId = artist?.id ?? null;
          return;
        }

        // User-driven artist switch
        const newArtistId = artist?.id ?? null;
        this.artist = artist;
        if (newArtistId !== initialArtistId) {
          initialArtistId = newArtistId;
          // Navigate to the releases list for the newly selected artist.
          // Covers both editing an existing release and creating a new one — in both
          // cases staying on this page would show stale or mismatched artist data.
          this.router.navigate(['/music/releases']);
        }
      })
    );

    // Check for section/tab query parameters synchronously
    const currentQueryParams = this.route.snapshot.queryParams;
    const section = currentQueryParams['section'];
    if (section && ['info', 'credits', 'tracks', 'submit'].includes(section)) {
      this.activeSection = section as ReleaseSubmissionSection;
      this.sectionFromQueryParam = section as ReleaseSubmissionSection;
      this.cdr.detectChanges();
    }
    if (currentQueryParams['tab'] === 'planning') {
      this.activeReadOnlySection = 'planning';
    }

    // Check if we're editing an existing release
    this.subscriptions.add(
      this.route.params.subscribe(async params => {
        const releaseId = params['id'];
        if (releaseId) {
          this.loadReleaseForEditing(+releaseId);
        } else {
          // Locked artists cannot create new releases.
          if (this.artist?.locked) {
            this.router.navigate(['/music/releases']);
            return;
          }
          // New releases start as Draft, which doesn't count toward the limit.
          // The limit is enforced when the release is promoted to Live/Pending.
        }
      })
    );

    // Also subscribe to query param changes in case they change dynamically
    this.subscriptions.add(
      this.route.queryParams.subscribe(queryParams => {
        const section = queryParams['section'];
        if (section && ['info', 'credits', 'tracks', 'submit'].includes(section)) {
          this.activeSection = section as ReleaseSubmissionSection;
          this.sectionFromQueryParam = section as ReleaseSubmissionSection;
          this.cdr.detectChanges();
        } else if (!section && this.sectionFromQueryParam) {
          // If query param is removed but we had one initially, keep the section
          this.activeSection = this.sectionFromQueryParam;
          this.cdr.detectChanges();
        }
      })
    );
  }

  isFormDirty(): boolean {
    return this.showReadOnlyView && (this.releaseViewComponent?.hasDirtyFields() ?? false);
  }

  ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
  }

  private loadReleaseForEditing(releaseId: number): void {
    this.isEditing = true;
    this.isLoading = true;
    this.releaseService.getRelease(releaseId).subscribe({
      next: (response) => {
        // Store the full release data for editing
        this.editingRelease = response.release;
        
        // Set the release data for editing
        this.releaseId = releaseId;

        // Fix 1: sync navbar/sidebar artist state from the release's primary artist.
        // This handles the case where the user navigated here from the dashboard by clicking
        // a release that belongs to a different artist than the currently selected one.
        const rawArtist = response.release.artists?.[0] as any;
        const releaseArtist: Artist | undefined = rawArtist ? {
          id: rawArtist.id,
          name: rawArtist.name,
          profile_photo: rawArtist.profile_photo ?? '',
          band_members: rawArtist.band_members,
          profile_photo_id: rawArtist.profile_photo_id,
          profilePhotoImage: rawArtist.profilePhotoImage,
          locked: rawArtist.locked,
          status: rawArtist.status
        } : undefined;
        if (releaseArtist && releaseArtist.id !== this.artistStateService.getSelectedArtist()?.id) {
          localStorage.setItem('selected_artist_id', String(releaseArtist.id));
          this.programmaticArtistChange = true;
          this.artistStateService.setSelectedArtist(releaseArtist);
        }

        // Check if this is a non-draft release or belongs to a locked/deactivated artist - show read-only view
        if (response.release.status !== 'Draft' || this.artist?.locked || this.artist?.status === 'Inactive') {
          this.showReadOnlyView = true;
          this.releaseForView = response.release;
          this.isLoading = false;
          return;
        }

        // Initialize the form data from the loaded release
        this.initReleaseInfoFromRelease(response.release);
        this.initAlbumCreditsFromRelease(response.release);
        
        // Mark as valid since we're editing existing data
        this.isReleaseInfoValid = true;
        this.isAlbumCreditsValid = true;
        
        // Start with the section from query params, or default to release info for editing
        this.activeSection = this.sectionFromQueryParam || 'info';

        // Perform initial validation with complete data from single API call
        this.performInitialValidation(response.release, response.release.songs || []);
        this.isLoading = false;
      },
      error: (error) => {
        console.error('Error loading release for editing:', error);
        this.isLoading = false;
        this.notificationService.showError('Failed to load release for editing');
        this.router.navigate(['/music/releases']);
      }
    });
  }



  private performInitialValidation(release: any, songs: any[] = []): void {
    // Validate release info (cover art, description)
    // Note: liner notes validation is handled by album credits validation
    const releaseInfoRelease = { ...release };
    delete releaseInfoRelease.liner_notes; // Remove liner notes so they're not validated here
    this.releaseInfoValidation = this.validationService.validateRelease(releaseInfoRelease, true);

    // Validate album credits (liner notes, royalty percentages)
    // For non-admin users, normalize to 50% split since that's what the form enforces
    const isAdmin = this.authService.isAdmin();
    // Values from API are in decimal format (0-1), keep them as-is for validation
    let normalizedArtists = this.albumCreditsData?.artists?.map((artist: any) => ({
      ...artist,
      streaming_royalty_percentage: artist.streaming_royalty_percentage || artist.ReleaseArtist?.streaming_royalty_percentage || 0,
      sync_royalty_percentage: artist.sync_royalty_percentage || artist.ReleaseArtist?.sync_royalty_percentage || 0,
      download_royalty_percentage: artist.download_royalty_percentage || artist.ReleaseArtist?.download_royalty_percentage || 0,
      physical_royalty_percentage: artist.physical_royalty_percentage || artist.ReleaseArtist?.physical_royalty_percentage || 0
    })) || [];

    // For non-admin users, override with 50% split calculation (0.5 decimal = 50%)
    if (!isAdmin && normalizedArtists.length > 0) {
      const percentagePerArtist = 0.5 / normalizedArtists.length; // 0.5 (50%) total divided by number of artists
      normalizedArtists = normalizedArtists.map(artist => ({
        ...artist,
        streaming_royalty_percentage: percentagePerArtist,
        sync_royalty_percentage: percentagePerArtist,
        download_royalty_percentage: percentagePerArtist,
        physical_royalty_percentage: percentagePerArtist
      }));
    }

    const normalizedAlbumCreditsData = {
      liner_notes: this.albumCreditsData?.liner_notes || '',
      artists: normalizedArtists
    };
    this.albumCreditsValidation = this.validationService.validateAlbumCredits(normalizedAlbumCreditsData);

    // Initialize track list data with loaded songs
    this.trackListData = {
      songs: songs,
      validation: {
        hasErrors: false,
        hasWarnings: false,
        errors: [],
        warnings: []
      }
    };

    // Validate track list with the loaded songs
    this.trackListValidation = this.validationService.validateSongs(songs);

    // Trigger change detection to update the UI
    this.cdr.detectChanges();
  }

  private initializeDefaultData(): void {
    this.releaseInfoData = {
      title: '',
      catalog_no: '',
      UPC: '',
      release_date: '',
      description: '',
      status: 'Draft',
      cover_art: null,
      cover_art_preview: null,
      artists: this.artist ? [{
        id: this.artist.id,
        name: this.artist.name,
        role: 'Main Artist'
      }] : []
    };

    this.albumCreditsData = {
      liner_notes: '',
      artists: this.artist ? [{
        artist_id: this.artist.id,
        // Store as decimal (0-1) to match format used by album-credits emitFormData
        streaming_royalty_percentage: 0.5,
        sync_royalty_percentage: 0.5,
        download_royalty_percentage: 0.5,
        physical_royalty_percentage: 0.5
      }] : []
    };

    this.trackListData = {
      songs: [],
      validation: {
        hasErrors: false,
        hasWarnings: false,
        errors: [],
        warnings: []
      }
    };
  }

  get navTabs(): InPageNavTab[] {
    const s = (v: 'completed' | 'warning' | 'error' | 'none') => v === 'none' ? null : v;
    const tabs: InPageNavTab[] = [
      { id: 'info',    label: 'Info',    icon: 'info',        status: s(this.releaseInfoStatus),   tooltip: this.releaseInfoTooltip },
      { id: 'credits', label: 'Credits', icon: 'users',       status: s(this.albumCreditsStatus), tooltip: this.albumCreditsTooltip, disabled: !this.canProceedToCredits },
      { id: 'tracks',  label: 'Tracks',  icon: 'music',       status: s(this.trackListStatus),    tooltip: this.trackListTooltip,    disabled: !this.canProceedToTracks },
    ];
    if (this.isDraftStatus) {
      tabs.push({ id: 'submit', label: 'Submit', icon: 'paper-plane', disabled: !this.canProceedToSubmit });
    }
    if (this.canCancelToViewMode) {
      tabs.push({ id: 'cancel', label: 'Cancel', icon: 'x', color: 'danger' });
    }
    return tabs;
  }

  onNavTabChange(id: string): void {
    if (id === 'cancel') {
      this.onCancelEditMode();
      return;
    }
    this.setActiveSection(id as ReleaseSubmissionSection);
  }

  setActiveSection(section: ReleaseSubmissionSection): void {
    console.log('setActiveSection called with:', section);
    this.activeSection = section;
  }

  onReleaseInfoDataChange(data: ReleaseInfoData): void {
    this.releaseInfoData = data;
  }

  onReleaseInfoValidityChange(isValid: boolean): void {
    this.isReleaseInfoValid = isValid;
  }

  onReleaseInfoValidationChange(validation: ValidationResult): void {
    this.releaseInfoValidation = validation;
  }

  onAlbumCreditsValidationChange(validation: ValidationResult): void {
    this.albumCreditsValidation = validation;
  }

  onTrackListValidationChange(validation: ValidationResult): void {
    this.trackListValidation = validation;
  }

  onAlbumCreditsDataChange(data: AlbumCreditsData): void {
    this.albumCreditsData = data;
  }

  onAlbumCreditsValidityChange(isValid: boolean): void {
    this.isAlbumCreditsValid = isValid;
  }

  onAlbumCreditsSaved(data: AlbumCreditsData): void {
    this.albumCreditsData = data;

    // Update editingRelease with the saved liner notes and artists
    if (this.editingRelease) {
      // Create a new editingRelease object to trigger ngOnChanges
      this.editingRelease = {
        ...this.editingRelease,
        liner_notes: data.liner_notes,
        artists: data.artists.map(savedArtist => ({
          id: savedArtist.artist_id,
          name: savedArtist.artist_name,
          ReleaseArtist: {
            streaming_royalty_percentage: savedArtist.streaming_royalty_percentage,
            sync_royalty_percentage: savedArtist.sync_royalty_percentage,
            download_royalty_percentage: savedArtist.download_royalty_percentage,
            physical_royalty_percentage: savedArtist.physical_royalty_percentage
          }
        }))
      };
    }

    // Return to read-only view after saving on non-draft releases
    if (!this.isDraftStatus) {
      this.onCancelEditMode();
    }
  }
  
  onReleaseSaved(data: {releaseId: number, releaseData: ReleaseInfoData}): void {
    this.releaseId = data.releaseId;
    this.releaseInfoData = data.releaseData;
    this.isReleaseInfoValid = true; // Mark as valid since it was successfully saved
    
    // Update editingRelease with the saved data so form repopulates correctly when switching sections
    if (this.editingRelease) {
      this.editingRelease = {
        ...this.editingRelease,
        title: data.releaseData.title,
        catalog_no: data.releaseData.catalog_no,
        UPC: data.releaseData.UPC,
        release_date: data.releaseData.release_date,
        description: data.releaseData.description,
        status: data.releaseData.status,
        cover_art: data.releaseData.cover_art_preview || this.editingRelease.cover_art,
        artists: data.releaseData.artists
      };
    }
    
    // For new releases, redirect to the edit route to unify the flow
    if (!this.isEditing) {
      this.router.navigate(['/music/releases/edit', data.releaseId]);
    }
  }

  onTrackListDataChange(data: TrackListData): void {
    this.trackListData = data;
  }

  onAlertMessage(message: {type: 'success' | 'error', message: string}): void {
    if (message.type === 'success') {
      this.notificationService.showSuccess(message.message);
    } else {
      this.notificationService.showError(message.message);
    }
  }

  async onSubmit(): Promise<void> {
    if (!this.releaseId) {
      this.notificationService.showError('Cannot submit release: No release ID found. Please save the release information first.');
      return;
    }

    if (this.artist?.locked || this.artist?.status === 'Inactive') {
      this.notificationService.showError('Cannot submit a release for a locked or deactivated artist.');
      return;
    }

    if (!this.releaseInfoData || !this.trackListData) {
      this.notificationService.showError('Missing required data');
      return;
    }

    // Final confirmation
    const confirmed = await this.confirmationService.confirm({
      title: 'Submit Release',
      message: 'Are you sure you want to submit this release? Once submitted, it will be processed for distribution.',
      warning: 'You won\'t be able to make any changes after this point. You may still contact your label representative if you need to make any changes.',
      confirmText: 'Submit',
      cancelText: 'Cancel',
      type: 'info'
    });

    if (!confirmed) {
      return;
    }

    this.isSubmitting = true;

    try {
      // Update existing release status to "For Submission"
      const response = await this.releaseService.updateRelease(this.releaseId, {
        status: 'For Submission'
      }).toPromise();

      this.isSubmitting = false;

      if (response) {
        // Show the release submitted modal
        this.releaseSubmittedService.show({
          releaseTitle: this.releaseInfoData?.title || 'Release',
          message: 'The release will be processed within the next few days and your label representative might reach out to you if there are any concerns.'
        });
        
        // Navigate back to releases list after a short delay
        setTimeout(() => {
          this.router.navigate(['/music/releases']);
        }, 3000);
      } else {
        throw new Error('No response received');
      }

    } catch (error: any) {
      this.isSubmitting = false;
      console.error('Release submission error:', error);
      this.notificationService.showError(error.error?.error || 'Failed to submit release. Please try again.');
    }
  }

  onCancel(): void {
    // Navigate back to releases list
    this.router.navigate(['/music/releases']);
  }

  get canProceedToCredits(): boolean {
    // For editing existing releases, always allow proceeding to credits
    // For new releases, only allow after release info has been saved
    return this.isEditing || !!this.releaseId;
  }

  get canProceedToTracks(): boolean {
    // For editing existing releases, always allow proceeding to tracks
    // For new releases, only allow after release info has been saved
    return this.isEditing || !!this.releaseId;
  }

  get isReleaseInfoCompleted(): boolean {
    // Only mark as completed for new releases after saving
    return !this.isEditing && !!this.releaseId;
  }

  get canProceedToSubmit(): boolean {
    // Allow access to submit tab for draft releases, even with validation errors
    return this.isEditing && this.isDraftStatus;
  }

  get isDraftStatus(): boolean {
    return this.releaseInfoData?.status === 'Draft';
  }

  // Section status getters for icons
  get releaseInfoStatus(): 'completed' | 'error' | 'warning' | 'none' {
    if (!this.releaseInfoValidation) return 'none';
    if (this.releaseInfoValidation.hasErrors) return 'error';
    if (this.releaseInfoValidation.hasWarnings) return 'warning';
    return 'completed';
  }

  get albumCreditsStatus(): 'completed' | 'warning' | 'error' | 'none' {
    if (!this.albumCreditsValidation) return 'none';
    if (this.albumCreditsValidation.hasErrors) return 'error';
    if (this.albumCreditsValidation.hasWarnings) return 'warning';
    return 'completed';
  }

  get trackListStatus(): 'completed' | 'warning' | 'error' | 'none' {
    if (!this.trackListValidation) return 'none';
    if (this.trackListValidation.hasErrors) return 'error';
    if (this.trackListValidation.hasWarnings) return 'warning';
    return 'completed';
  }
  get releaseInfoTooltip(): string {
    if (!this.releaseInfoValidation || (!this.releaseInfoValidation.hasErrors && !this.releaseInfoValidation.hasWarnings)) {
      return '';
    }

    const messages: string[] = [];
    this.releaseInfoValidation.errors.forEach(error => messages.push(`❌ ${error.message}`));
    this.releaseInfoValidation.warnings.forEach(warning => messages.push(`⚠️ ${warning.message}`));
    return messages.join('\n');
  }

  get albumCreditsTooltip(): string {
    if (!this.albumCreditsValidation || (!this.albumCreditsValidation.hasErrors && !this.albumCreditsValidation.hasWarnings)) {
      return '';
    }

    const messages: string[] = [];
    this.albumCreditsValidation.errors.forEach(error => messages.push(`❌ ${error.message}`));
    this.albumCreditsValidation.warnings.forEach(warning => messages.push(`⚠️ ${warning.message}`));
    return messages.join('\n');
  }

  get trackListTooltip(): string {
    if (!this.trackListValidation || (!this.trackListValidation.hasErrors && !this.trackListValidation.hasWarnings)) {
      return '';
    }

    const messages: string[] = [];
    this.trackListValidation.errors.forEach(error => messages.push(`❌ ${error.message}`));
    this.trackListValidation.warnings.forEach(warning => messages.push(`⚠️ ${warning.message}`));
    return messages.join('\n');
  }

  // Check if current user is admin
  get isUserAdmin(): boolean {
    return this.authService.isAdmin();
  }

  get showPlanningTab(): boolean {
    return this.releaseForView?.status === 'Pending' || this.releaseForView?.status === 'Live';
  }

  get readOnlyNavTabs(): InPageNavTab[] {
    const tabs: InPageNavTab[] = [
      { id: 'details', label: 'Details', icon: 'info' },
    ];
    if (this.showPlanningTab) {
      tabs.push({ id: 'planning', label: 'Tasks', icon: 'list' });
    }
    return tabs;
  }

  onReadOnlyTabChange(id: string): void {
    this.activeReadOnlySection = id as 'details' | 'planning';
  }

  // Switch from read-only view to edit mode (admin only)
  onEnableEditMode(section: ReleaseSubmissionSection = 'info'): void {
    if (!this.isUserAdmin) return;

    this.showReadOnlyView = false;

    // Initialize the form data from the loaded release
    if (this.editingRelease) {
      this.initReleaseInfoFromRelease(this.editingRelease);
      this.initAlbumCreditsFromRelease(this.editingRelease);

      // Mark as valid since we're editing existing data
      this.isReleaseInfoValid = true;
      this.isAlbumCreditsValid = true;

      this.activeSection = section;

      // Perform initial validation
      this.performInitialValidation(this.editingRelease, this.editingRelease.songs || []);
    }
  }

  // Handle release submission from view mode (admin only)
  onReleaseSubmitted(release: Release): void {
    // Update the local release data with the new status
    this.releaseForView = release;
    this.editingRelease = release;
  }

  // Handle inline release field edits from view mode (admin only)
  onReleaseUpdated(release: Release): void {
    const previousStatus = this.editingRelease?.status;
    this.releaseForView = release;
    this.editingRelease = release;

    // If status changed to Draft, switch to the edit form
    if (release.status === 'Draft' && previousStatus !== 'Draft') {
      this.showReadOnlyView = false;
      this.initReleaseInfoFromRelease(release);
      this.initAlbumCreditsFromRelease(release);
      this.isReleaseInfoValid = true;
      this.isAlbumCreditsValid = true;
      this.activeSection = 'info';
      this.performInitialValidation(release, (release as any).songs || []);
      return;
    }

    // If status changed away from Draft while in edit mode, switch to read-only view
    if (release.status !== 'Draft' && previousStatus === 'Draft' && !this.showReadOnlyView) {
      this.showReadOnlyView = true;
    }
  }

  // Cancel edit mode and return to read-only view (for non-Draft releases)
  onCancelEditMode(): void {
    if (this.editingRelease && this.editingRelease.status !== 'Draft') {
      this.showReadOnlyView = true;
      // Reload release from API to get fresh data (e.g. updated lyrics)
      this.releaseService.getRelease(this.editingRelease.id).subscribe({
        next: (response) => {
          this.editingRelease = response.release;
          this.releaseForView = response.release;
        },
        error: () => {
          // Fallback to stale data if reload fails
          this.releaseForView = this.editingRelease;
        }
      });
    }
  }

  // Check if we can show the cancel button (editing a non-Draft release)
  get canCancelToViewMode(): boolean {
    return this.isEditing && !this.isDraftStatus && this.editingRelease?.status !== 'Draft';
  }

  /**
   * Initialize releaseInfoData from a Release object.
   * Extracted to avoid code duplication between loadRelease() and onEnableEditMode().
   */
  private initAlbumCreditsFromRelease(release: any): void {
    this.albumCreditsData = {
      liner_notes: release.liner_notes || '',
      artists: (release.artists || []).map((artist: any) => ({
        artist_id: artist.id,
        name: artist.name,
        artist_name: artist.name,
        profile_photo: artist.profile_photo || null,
        streaming_royalty_percentage: artist.ReleaseArtist?.streaming_royalty_percentage ?? artist.streaming_royalty_percentage ?? 0,
        sync_royalty_percentage: artist.ReleaseArtist?.sync_royalty_percentage ?? artist.sync_royalty_percentage ?? 0,
        download_royalty_percentage: artist.ReleaseArtist?.download_royalty_percentage ?? artist.download_royalty_percentage ?? 0,
        physical_royalty_percentage: artist.ReleaseArtist?.physical_royalty_percentage ?? artist.physical_royalty_percentage ?? 0,
        ReleaseArtist: artist.ReleaseArtist
      }))
    };
  }

  private initReleaseInfoFromRelease(release: Release): void {
    this.releaseInfoData = {
      title: release.title,
      catalog_no: release.catalog_no || '',
      UPC: release.UPC || '',
      release_date: release.release_date,
      description: release.description || '',
      status: release.status,
      cover_art: null, // File not returned from API
      cover_art_preview: release.cover_art || null,
      artists: release.artists || []
    };
  }
}