import { Injectable } from '@angular/core';
import { Router, NavigationEnd, ActivatedRoute } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { filter, map } from 'rxjs/operators';

export interface BreadcrumbItem {
  label: string;
  route?: string;
  icon?: string;
}

interface MenuItemBase {
  label: string;
  icon?: string;
  parent?: string;
}

@Injectable({
  providedIn: 'root'
})
export class BreadcrumbService {
  private breadcrumbsSubject = new BehaviorSubject<BreadcrumbItem[]>([]);
  public breadcrumbs$ = this.breadcrumbsSubject.asObservable();

  // Menu structure for breadcrumb generation
  private menuStructure: Record<string, MenuItemBase> = {
    '/dashboard': { label: 'Dashboard', icon: 'chart-bar' },
    '/campaigns/sync-licensing': { label: 'Sync Licensing', icon: 'film' },

    // Artist section
    '/artist': { label: 'Artist', icon: 'headphones' },
    '/artist/profile': { label: 'Profile', parent: '/artist' },
    '/artist/gallery': { label: 'Media Gallery', parent: '/artist' },
    '/artist/epk': { label: 'Electronic Press Kit (EPK)', parent: '/artist' },
    '/artist/new': { label: 'Add New Artist', parent: '/artist' },

    // Team (top-level)
    '/team': { label: 'Team', icon: 'users' },

    // Music section
    '/music': { label: 'Music', icon: 'music' },
    '/music/releases': { label: 'Releases', parent: '/music' },
    '/music/releases/new': { label: 'Create Release', parent: '/music/releases' },
    '/music/releases/edit/:id': { label: 'Edit Release', parent: '/music/releases' },

    // Financial section
    '/financial': { label: 'Financial', icon: 'currency' },
    '/financial/summary': { label: 'Summary', parent: '/financial' },
    '/financial/documents': { label: 'Documents', parent: '/financial' },
    '/financial/earnings': { label: 'Earnings', parent: '/financial' },
    '/financial/royalties': { label: 'Royalties', parent: '/financial' },
    '/financial/payments': { label: 'Payouts and Advances', parent: '/financial' },
    '/financial/release': { label: 'Release Information', parent: '/financial' },
    '/financial/release/:id': { label: 'Song Splits', parent: '/financial/release' },
    '/financial/royalties/new': { label: 'New Royalty', parent: '/financial/royalties' },
    '/financial/payments/new': { label: 'New Payment', parent: '/financial/payments' },
    '/financial/earnings/new': { label: 'New Earning', parent: '/financial/earnings' },

    // Campaigns section
    '/campaigns': { label: 'Campaigns', icon: 'bullhorn' },

    // Events (under campaigns)
    '/campaigns/dashboard': { label: 'Dashboard', parent: '/campaigns' },
    '/campaigns/events': { label: 'Events', parent: '/campaigns', icon: 'ticket' },
    '/campaigns/events/new': { label: 'New Event', parent: '/campaigns/events' },
    '/campaigns/events/details': { label: 'Manage Event', parent: '/campaigns/events' },
    '/campaigns/events/view-sales': { label: 'View Sales', parent: '/campaigns/events' },
    '/campaigns/events/tickets': { label: 'Tickets', parent: '/campaigns/events/view-sales' },
    '/campaigns/events/walk-ins': { label: 'Walk-ins', parent: '/campaigns/events/view-sales' },
    '/campaigns/events/abandoned': { label: 'Pending Orders', parent: '/campaigns/events/view-sales' },
    '/campaigns/events/referrals': { label: 'Referrals', parent: '/campaigns/events/view-sales' },
    '/campaigns/events/email': { label: 'Email Attendees', parent: '/campaigns/events' },
    '/campaigns/events/custom-ticket': { label: 'Create Custom Ticket', parent: '/campaigns/events' },
    '/campaigns/events/access': { label: 'Manage Event', parent: '/campaigns/events' },
    '/campaigns/events/listing': { label: 'Manage Event', parent: '/campaigns/events' },
    '/campaigns/events/add-ons': { label: 'Manage Event', parent: '/campaigns/events' },

    // Fundraisers (under campaigns)
    '/campaigns/fundraisers': { label: 'Fundraisers', parent: '/campaigns', icon: 'heart' },
    '/campaigns/fundraisers/new': { label: 'New Fundraiser', parent: '/campaigns/fundraisers' },
    '/campaigns/fundraisers/details': { label: 'Manage Fundraisers', parent: '/campaigns/fundraisers' },
    '/campaigns/fundraisers/donations': { label: 'Donations', parent: '/campaigns/fundraisers' },

    // Admin section
    '/admin': { label: 'Admin', icon: 'settings' },
    '/admin/tools': { label: 'Tools', parent: '/admin' },
    '/admin/tools/email-logs': { label: 'Email Logs', parent: '/admin/tools' },
    '/admin/tools/bulk-add-earnings': { label: 'Bulk Add Earnings', parent: '/admin/tools' },
    '/admin/tools/ai-chat-log': { label: 'Ask Spindly Log', parent: '/admin/tools' },
    '/admin/tools/security-log': { label: 'Security Log', parent: '/admin/tools' },
    '/admin/users': { label: 'Users', parent: '/admin' },

    // Labels section
    '/labels': { label: 'Labels', icon: 'tags' },
    '/labels/dashboard': { label: 'Dashboard', icon: 'chart-bar', parent: '/labels' },
    '/labels/discography': { label: 'Discography', icon: 'disc', parent: '/labels' },
    '/labels/earnings': { label: 'Financials', icon: 'coins', parent: '/labels' },
    '/labels/sublabels': { label: 'Sublabels', icon: 'layers', parent: '/labels' },
    '/labels/setup': { label: 'Settings', icon: 'settings', parent: '/labels' },
    '/admin/subscription': { label: 'Billing', icon: 'credit-card', parent: '/admin' },
    '/labels/reports': { label: 'Reports', icon: 'chart-line', parent: '/labels' },
    '/labels/reports/music-earnings': { label: 'Earnings', parent: '/labels/reports' },
    '/labels/reports/artist-balances': { label: 'Artist Balances', parent: '/labels/reports' },
    '/labels/reports/payments-royalties': { label: 'Payouts & Royalties', parent: '/labels/reports' },
    '/labels/reports/recuperable-expense-balance': { label: 'Recuperable Expenses', parent: '/labels/reports' },

    // Merch section
    '/merch': { label: 'Merch', icon: 'shopping-bag' },
    '/merch/dashboard': { label: 'Dashboard', parent: '/merch' },
    '/merch/products': { label: 'Products', parent: '/merch' },
    '/merch/products/new': { label: 'New Product', parent: '/merch/products' },
    '/merch/products/:id': { label: 'View Product', parent: '/merch/products' },
    '/merch/products/:id/gallery': { label: 'Gallery', parent: '/merch/products/:id' },
    '/merch/products/:id/edit': { label: 'Edit Product', parent: '/merch/products/:id' },
    '/merch/sales': { label: 'View Sales', parent: '/merch/products' },
    '/merch/products/:id/sales': { label: 'View Sales', parent: '/merch/products/:id' },
    '/merch/products/:id/variants': { label: 'Variants', parent: '/merch/products/:id' },
    '/merch/products/:id/inventory': { label: 'Inventory', parent: '/merch/products/:id' },
    '/merch/categories': { label: 'Categories', parent: '/merch' },
    '/merch/locations': { label: 'Locations', parent: '/merch' },
    '/merch/integrations': { label: 'Channels', parent: '/merch' },
    '/merch/products/:id/integrations': { label: 'Channels', parent: '/merch/products/:id' },

    // Campaigns press
    '/campaigns/press': { label: 'Press', parent: '/campaigns' },
  };

  constructor(private router: Router, private activatedRoute: ActivatedRoute) {
    this.router.events.pipe(
      filter(event => event instanceof NavigationEnd),
      map(() => this.createBreadcrumbs())
    ).subscribe(breadcrumbs => {
      // Only overwrite stored breadcrumbs if we actually found breadcrumbs for the route
      if (breadcrumbs && breadcrumbs.length > 0) {
        this.breadcrumbsSubject.next(breadcrumbs);
      }
    });

    // Generate breadcrumbs for the current route on service init (handles page refresh/direct navigation).
    // Deferred by one tick to ensure router.url is stable when the service is first injected
    // mid-navigation (e.g. during initial route activation).
    setTimeout(() => {
      const breadcrumbs = this.createBreadcrumbs();
      if (breadcrumbs.length > 0) {
        this.breadcrumbsSubject.next(breadcrumbs);
      }
    }, 0);
  }

  private createBreadcrumbs(): BreadcrumbItem[] {
    const currentUrl = this.router.url.split('?')[0]; // Remove query params
    // createBreadcrumbs: generate breadcrumbs for current route
    const breadcrumbs: BreadcrumbItem[] = [];

    // First try exact match
    let menuItem = this.menuStructure[currentUrl];
    // exact match check
    
    // If no exact match, try to match parameterized routes
    if (!menuItem) {
      for (const routePattern of Object.keys(this.menuStructure)) {
        if (this.matchesRoutePattern(currentUrl, routePattern)) {
          menuItem = this.menuStructure[routePattern];
          break;
        }
      }
    }
    
    if (menuItem) {
      // Recursively build the full hierarchy
      this.buildBreadcrumbHierarchy(currentUrl, breadcrumbs);
      // built breadcrumbs
    }

    // Fallback: if no exact or parameterized match, try prefix matches (useful for nested paths)
    if (!menuItem) {
      for (const routePattern of Object.keys(this.menuStructure)) {
        if (currentUrl === routePattern || currentUrl.startsWith(routePattern + '/')) {
          this.buildBreadcrumbHierarchy(routePattern, breadcrumbs);
          break;
        }
      }
    }

    return breadcrumbs;
  }

  private matchesRoutePattern(url: string, pattern: string): boolean {
    // Convert route pattern to regex
    // Replace :param with [^/]+ (one or more characters that are not /)
    const regexPattern = pattern.replace(/:[^/]+/g, '[^/]+');
    const regex = new RegExp(`^${regexPattern}$`);
    return regex.test(url);
  }

  private extractParams(url: string, pattern: string): Record<string, string> {
    const urlParts = url.split('/');
    const patternParts = pattern.split('/');
    const params: Record<string, string> = {};
    for (let i = 0; i < patternParts.length; i++) {
      if (patternParts[i].startsWith(':')) {
        params[patternParts[i].slice(1)] = urlParts[i] ?? '';
      }
    }
    return params;
  }

  private substituteParams(pattern: string, params: Record<string, string>): string {
    return pattern.replace(/:([^/]+)/g, (_, key) => params[key] ?? `:${key}`);
  }

  private buildBreadcrumbHierarchy(url: string, breadcrumbs: BreadcrumbItem[], params: Record<string, string> = {}): void {
    // First try exact match for the URL
    let menuItem = this.menuStructure[url];
    let resolvedUrl = url;

    // If no exact match, try to match parameterized routes
    if (!menuItem) {
      for (const routePattern of Object.keys(this.menuStructure)) {
        if (this.matchesRoutePattern(url, routePattern)) {
          menuItem = this.menuStructure[routePattern];
          // Extract params from the actual URL so we can resolve parent patterns
          const extracted = this.extractParams(url, routePattern);
          params = { ...params, ...extracted };
          break;
        }
      }
    } else {
      // Exact match — URL may itself be a pattern (e.g. when called via parent lookup).
      // Substitute any known params so the route link is a real URL.
      resolvedUrl = this.substituteParams(url, params);
    }

    if (menuItem) {
      // If this item has a parent, recursively add the parent hierarchy first.
      // Substitute accumulated params into the parent pattern before recursing.
      if (menuItem.parent) {
        const resolvedParent = this.substituteParams(menuItem.parent, params);
        this.buildBreadcrumbHierarchy(resolvedParent, breadcrumbs, params);
      }

      // Add the current item
      breadcrumbs.push({
        label: menuItem.label,
        route: resolvedUrl,
        icon: menuItem.icon
      });
    }
  }

  // Method to manually set breadcrumbs if needed
  setBreadcrumbs(breadcrumbs: BreadcrumbItem[]): void {
    this.breadcrumbsSubject.next(breadcrumbs);
  }

  // Get current breadcrumbs synchronously
  getCurrentBreadcrumbs(): BreadcrumbItem[] {
    return this.breadcrumbsSubject.value;
  }
}