import { Component, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { environment } from '../../../environments/environment';

interface BrandChoice {
  id: number;
  name: string;
  logo_url: string | null;
}

const VERIFIER_KEY = 'google_sign_in_verifier';

const GOOGLE_ERRORS: Record<string, string> = {
  google_account_not_found: 'No dashboard found for that Google account. Try the email your label invited.',
  google_cancelled: 'Google sign-in was cancelled.',
  google_unverified_email: 'Your Google account email is not verified.',
};

const base64Url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');

/**
 * Helps people reach their label's dashboard, either through emailed sign-in links or Google.
 * Passwords are only ever entered on the dashboard itself.
 *
 * Google sign-in returns here with ?code=. The code only works together with the verifier this
 * browser saved before leaving, so a link sent by someone else can't sign the visitor in.
 *
 * Emailed links arrive as #link=. They wait for a click, because mail scanners open links too.
 */
@Component({
  selector: 'app-login',
  imports: [FormsModule, RouterLink],
  templateUrl: './login.component.html',
  styleUrl: './login.component.scss'
})
export class LoginComponent implements OnInit {
  email = '';

  state = signal<'form' | 'email_sent' | 'confirm_link' | 'signing_in' | 'pick_label'>('form');
  loading = signal(false);
  errorMessage = signal('');
  brands = signal<BrandChoice[]>([]);

  linkAccount = signal<{ brand_name: string; email: string } | null>(null);

  private linkToken = '';
  private code = '';
  private verifier = '';

  constructor(private http: HttpClient, private route: ActivatedRoute, private router: Router) {}

  ngOnInit(): void {
    const params = this.route.snapshot.queryParamMap;
    const code = params.get('code');
    const error = params.get('error');
    const link = new URLSearchParams(this.route.snapshot.fragment || '').get('link');
    if (!code && !error && !link) return;

    // Drop the code or link token from the address bar and browser history
    this.router.navigate([], { queryParams: {}, replaceUrl: true });

    if (error) {
      this.errorMessage.set(GOOGLE_ERRORS[error] || 'Google sign-in failed. Please try again.');
      return;
    }

    if (link) {
      this.linkToken = link;
      this.previewLink();
      return;
    }

    this.code = code!;
    this.verifier = sessionStorage.getItem(VERIFIER_KEY) || '';
    sessionStorage.removeItem(VERIFIER_KEY);
    this.loadBrands();
  }

  findDashboard(): void {
    this.loading.set(true);
    this.errorMessage.set('');

    this.http.post(`${environment.apiUrl}/auth/spindly/find-dashboard`, { email: this.email }).subscribe({
      next: () => {
        this.loading.set(false);
        this.state.set('email_sent');
      },
      error: (err) => {
        this.loading.set(false);
        this.errorMessage.set(err.error?.error || 'Something went wrong. Please try again.');
      }
    });
  }

  async googleSignIn(): Promise<void> {
    const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    sessionStorage.setItem(VERIFIER_KEY, verifier);
    window.location.href = `${environment.apiUrl}/auth/spindly/google?challenge=${base64Url(new Uint8Array(hash))}`;
  }

  selectBrand(brandId: number): void {
    this.loading.set(true);
    this.errorMessage.set('');

    this.http.post<{ redirect_url: string }>(`${environment.apiUrl}/auth/spindly/google/select`, {
      code: this.code,
      verifier: this.verifier,
      brand_id: brandId,
    }).subscribe({
      next: ({ redirect_url }) => window.location.replace(redirect_url),
      error: (err) => this.failSignIn(err)
    });
  }

  useLink(): void {
    this.loading.set(true);

    this.http.post<{ redirect_url: string }>(`${environment.apiUrl}/auth/spindly/email-link/use`, {
      token: this.linkToken,
    }).subscribe({
      next: ({ redirect_url }) => window.location.replace(redirect_url),
      error: (err) => this.failSignIn(err)
    });
  }

  backToForm(): void {
    this.state.set('form');
    this.errorMessage.set('');
  }

  private previewLink(): void {
    this.state.set('signing_in');

    this.http.post<{ brand_name: string; email: string }>(`${environment.apiUrl}/auth/spindly/email-link/preview`, {
      token: this.linkToken,
    }).subscribe({
      next: (account) => {
        this.linkAccount.set(account);
        this.state.set('confirm_link');
      },
      error: (err) => this.failSignIn(err)
    });
  }

  private loadBrands(): void {
    this.state.set('signing_in');

    this.http.post<{ brands: BrandChoice[] }>(`${environment.apiUrl}/auth/spindly/google/accounts`, {
      code: this.code,
      verifier: this.verifier,
    }).subscribe({
      next: ({ brands }) => {
        if (brands.length === 1) {
          this.selectBrand(brands[0].id);
          return;
        }
        this.brands.set(brands);
        this.state.set('pick_label');
      },
      error: (err) => this.failSignIn(err)
    });
  }

  private failSignIn(err: any): void {
    this.loading.set(false);
    this.state.set('form');
    this.errorMessage.set(err.error?.error || 'Sign-in failed. Please try again.');
  }
}
