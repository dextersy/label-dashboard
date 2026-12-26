import { Injectable } from '@angular/core';
import { BehaviorSubject } from 'rxjs';
import { BrandService } from './brand.service';
import { AuthService } from './auth.service';

export type WorkspaceType = 'music' | 'merch' | 'campaigns' | 'labels' | 'admin';

export interface WorkspaceInfo {
  type: WorkspaceType;
  label: string;
  icon: string;
  description: string;
}

const WORKSPACE_CONFIG: Record<WorkspaceType, Omit<WorkspaceInfo, 'type'>> = {
  music:     { label: 'Music',          icon: 'music',    description: 'Artist information, music releases, and financial' },
  merch:     { label: 'Merch',          icon: 'shopping-bag', description: 'Merchandise products, earnings, and royalties' },
  campaigns: { label: 'Campaigns',      icon: 'bullhorn', description: 'Event tickets and fundraisers' },
  labels:    { label: 'Labels',         icon: 'tags',     description: 'Label and sublabel information' },
  admin:     { label: 'Administration', icon: 'settings', description: 'System settings and administration' },
};

@Injectable({
  providedIn: 'root'
})
export class WorkspaceService {
  private readonly STORAGE_KEY = 'selectedWorkspace';
  private currentWorkspaceSubject = new BehaviorSubject<WorkspaceType>(this.loadWorkspaceFromStorage());
  public currentWorkspace$ = this.currentWorkspaceSubject.asObservable();

  constructor(private brandService: BrandService, private authService: AuthService) {}

  get currentWorkspace(): WorkspaceType {
    return this.currentWorkspaceSubject.value;
  }

  setWorkspace(workspace: WorkspaceType): void {
    this.currentWorkspaceSubject.next(workspace);
    this.saveWorkspaceToStorage(workspace);
  }

  getWorkspaceInfo(workspace: WorkspaceType): WorkspaceInfo {
    return { type: workspace, ...WORKSPACE_CONFIG[workspace] };
  }

  getWorkspaceLabel(workspace: WorkspaceType): string {
    return WORKSPACE_CONFIG[workspace].label;
  }

  getWorkspaceIcon(workspace: WorkspaceType): string {
    return WORKSPACE_CONFIG[workspace].icon;
  }

  /**
   * Get available workspaces based on user permissions and brand feature flags
   */
  getAvailableWorkspaces(isAdmin: boolean = false): WorkspaceType[] {
    // Returns workspaces for the toolbar (admin is accessed via upper right menu)
    const settings = this.brandService.getCurrentBrandSettings();
    const workspaces: WorkspaceType[] = [];

    if (settings?.feature_music_workspace !== false) {
      workspaces.push('music');
    }

    if (settings?.feature_merch_workspace) {
      workspaces.push('merch');
    }

    if (isAdmin) {
      if (settings?.feature_campaigns_workspace !== false) {
        workspaces.push('campaigns');
      }
      workspaces.push('labels');
    } else if (this.authService.hasCampaignsAccess()) {
      // Non-admin collaborators get the campaigns workspace (limited to the sections shared with them)
      workspaces.push('campaigns');
    }

    return workspaces;
  }

  getAvailableWorkspaceInfos(isAdmin: boolean = false): WorkspaceInfo[] {
    return this.getAvailableWorkspaces(isAdmin).map(ws => this.getWorkspaceInfo(ws));
  }

  getWorkspaceLandingUrl(workspace: WorkspaceType): string {
    switch (workspace) {
      case 'music': return '/dashboard';
      case 'merch': return '/merch/products';
      case 'campaigns': 
        if (this.authService.isAdmin()) return '/campaigns/dashboard';
        return !this.authService.hasEventAccess() && this.authService.hasPressCampaignAccess()
          ? '/campaigns/press'
          : '/campaigns/events/tickets';
      case 'labels': {
        const settings = this.brandService.getCurrentBrandSettings();
        return settings?.feature_music_workspace !== false ? '/labels/dashboard' : '/labels/earnings';
      }
      case 'admin': return '/admin/users';
      default: return '/dashboard';
    }
  }

  private loadWorkspaceFromStorage(): WorkspaceType {
    const stored = localStorage.getItem(this.STORAGE_KEY);

    // Migration: handle old workspace values
    if (stored === 'events') {
      this.saveWorkspaceToStorage('campaigns');
      return 'campaigns';
    }

    if (stored && this.isValidWorkspace(stored)) {
      return stored as WorkspaceType;
    }

    // Default to campaigns for campaign collaborators (no stored preference yet)
    if (this.authService.hasCampaignsAccess() && !this.authService.isAdmin()) {
      return 'campaigns';
    }

    return 'music'; // Default workspace
  }

  private saveWorkspaceToStorage(workspace: WorkspaceType): void {
    localStorage.setItem(this.STORAGE_KEY, workspace);
  }

  private isValidWorkspace(value: string): boolean {
    return ['music', 'merch', 'campaigns', 'labels', 'admin'].includes(value);
  }
}
