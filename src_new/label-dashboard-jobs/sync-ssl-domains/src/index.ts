import { Handler, ScheduledEvent } from 'aws-lambda';
import axios, { AxiosInstance } from 'axios';
import nodemailer, { Transporter } from 'nodemailer';

interface LambdaResponse {
  statusCode: number;
  body: string;
}

interface DomainRecord {
  domain_name: string;
  status: string;
  brand_id: number;
}

interface APIDomainsResponse {
  frontend_ip: string;
  total: number;
  domains: string[];
  unverified_domains: string[];
  summary: {
    total_in_database: number;
    verified: number;
    unverified: number;
  };
}

interface SyncResult {
  dry_run: boolean;
  domains_removed: string[];
  domains_added: string[];
  domains_set_unverified: string[];
  errors: string[];
  ssl_domains_before: number;
  ssl_domains_after: number;
  api_domains_count: number;
  unverified_domains_count: number;
}

class SSLDomainSyncService {
  private apiBaseUrl: string;
  private apiUsername: string;
  private apiPassword: string;
  private apiClient: AxiosInstance;
  private accessToken: string | null = null;
  private sendSuccessNotif: boolean;
  private sendErrorNotif: boolean;
  private adminEmail: string;
  private fromEmail: string;
  private transporter: Transporter | null = null;
  private dryRun: boolean;
  private protectedDomains: string[];

  constructor() {
    // Validate required environment variables
    const requiredEnvVars = [
      'API_BASE_URL',
      'API_USERNAME',
      'API_PASSWORD',
    ];

    for (const envVar of requiredEnvVars) {
      if (!process.env[envVar]) {
        throw new Error(`Missing required environment variable: ${envVar}`);
      }
    }

    this.apiBaseUrl = process.env.API_BASE_URL!;
    this.apiUsername = process.env.API_USERNAME!;
    this.apiPassword = process.env.API_PASSWORD!;

    // Initialize API client
    this.apiClient = axios.create({
      baseURL: this.apiBaseUrl,
      timeout: 30000,
      headers: {
        'Content-Type': 'application/json',
      },
    });

    this.dryRun = process.env.DRY_RUN === 'true';

    // Names on the certificate that aren't in the dashboard, such as the API's own domain
    this.protectedDomains = (process.env.PROTECTED_DOMAINS || '')
      .split(',')
      .map(d => d.trim().toLowerCase())
      .filter(Boolean);

    // Email notification settings
    this.sendSuccessNotif = process.env.SEND_SUCCESS_NOTIF === 'true';
    this.sendErrorNotif = process.env.SEND_ERROR_NOTIF === 'true';
    this.adminEmail = process.env.ADMIN_EMAIL || '';
    this.fromEmail = process.env.FROM_EMAIL || 'noreply@spindly.app';

    // Initialize SMTP transporter if notifications are enabled
    if (this.sendSuccessNotif || this.sendErrorNotif) {
      if (!process.env.SMTP_HOST || !process.env.SMTP_USER || !process.env.SMTP_PASS || !this.adminEmail) {
        console.warn('[EMAIL] Notifications enabled but SMTP configuration incomplete');
        console.warn('[EMAIL] Required: SMTP_HOST, SMTP_USER, SMTP_PASS, ADMIN_EMAIL');
      } else {
        this.transporter = nodemailer.createTransport({
          host: process.env.SMTP_HOST,
          port: parseInt(process.env.SMTP_PORT || '587'),
          secure: process.env.SMTP_SECURE === 'true',
          auth: {
            user: process.env.SMTP_USER,
            pass: process.env.SMTP_PASS,
          },
        });
        console.log('[EMAIL] Email notifications configured');
      }
    }
  }

  /**
   * Authenticate with the system API
   */
  private async authenticateWithAPI(): Promise<void> {
    console.log('[API] Authenticating with system API...');

    try {
      const response = await this.apiClient.post('/api/system/auth/login', {
        email: this.apiUsername,
        password: this.apiPassword,
      });

      this.accessToken = response.data.token;
      console.log('[API] Successfully authenticated');
    } catch (error: any) {
      console.error('[API] Authentication failed:', error.response?.data || error.message);
      throw new Error(`API authentication failed: ${error.response?.data?.error || error.message}`);
    }
  }

  /**
   * Get domains from API that should have SSL certificates
   * Also performs DNS verification and returns frontend IP
   */
  private async getDomainsFromAPI(): Promise<APIDomainsResponse> {
    console.log('[API] Fetching domains with status Connected or No SSL...');
    // The preview has its own address, so an API without it fails instead of making changes
    const endpoint = this.dryRun ? '/api/system/ssl-domains/preview' : '/api/system/ssl-domains';
    console.log(`[API] API will verify DNS${this.dryRun ? ' (preview, no changes)' : ' and update unverified domains'}...`);

    if (!this.accessToken) {
      await this.authenticateWithAPI();
    }

    try {
      const response = await this.apiClient.get(endpoint, {
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
        },
      });

      const data: APIDomainsResponse = response.data;

      console.log(`[API] Frontend IP: ${data.frontend_ip}`);
      console.log(`[API] Found ${data.total} verified domains that should have SSL:`);
      data.domains.forEach((domain: string) => console.log(`  - ${domain}`));

      if (data.unverified_domains.length > 0) {
        console.log(`[API] Found ${data.unverified_domains.length} unverified domains (set to Unverified status):`);
        data.unverified_domains.forEach((domain: string) => console.log(`  ✗ ${domain}`));
      }

      return data;
    } catch (error: any) {
      // If authentication expired, retry once
      if (error.response?.status === 401) {
        console.log('[API] Token expired, re-authenticating...');
        await this.authenticateWithAPI();

        const response = await this.apiClient.get(endpoint, {
          headers: {
            Authorization: `Bearer ${this.accessToken}`,
          },
        });

        return response.data;
      }

      console.error('[API] Failed to fetch domains:', error.response?.data || error.message);
      throw new Error(`Failed to fetch domains from API: ${error.response?.data?.error || error.message}`);
    }
  }

  /**
   * Get domains from SSL certificate via API
   */
  private async getDomainsFromSSLCertificate(): Promise<string[]> {
    console.log('[API] Fetching SSL certificate domains...');

    if (!this.accessToken) {
      await this.authenticateWithAPI();
    }

    try {
      const response = await this.apiClient.get('/api/system/ssl-cert-domains', {
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
        },
      });

      const domains = response.data.domains;

      console.log(`[API] Found ${domains.length} domains in SSL certificate:`);
      domains.forEach((domain: string) => console.log(`  - ${domain}`));

      return domains;
    } catch (error: any) {
      // If authentication expired, retry once
      if (error.response?.status === 401) {
        console.log('[API] Token expired, re-authenticating...');
        await this.authenticateWithAPI();

        const response = await this.apiClient.get('/api/system/ssl-cert-domains', {
          headers: {
            Authorization: `Bearer ${this.accessToken}`,
          },
        });

        return response.data.domains;
      }

      console.error('[API] Failed to fetch SSL certificate domains:', error.response?.data || error.message);
      throw new Error(`Failed to fetch SSL certificate domains from API: ${error.response?.data?.error || error.message}`);
    }
  }

  /**
   * Remove domain from SSL certificate via API (without triggering renewal)
   */
  private async removeDomainFromSSL(domain: string): Promise<boolean> {
    if (this.dryRun) {
      console.log(`[DRY RUN] Would remove domain: ${domain}`);
      return true;
    }

    console.log(`[API] Removing domain: ${domain}`);

    if (!this.accessToken) {
      await this.authenticateWithAPI();
    }

    try {
      const response = await this.apiClient.post('/api/system/ssl-domain/remove', {
        domain: domain
      }, {
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
        },
      });

      if (response.data.success) {
        console.log(`[API] ✓ Successfully removed: ${domain}`);
        return true;
      } else {
        console.error(`[API] ✗ Failed to remove ${domain}:`, response.data.error);
        return false;
      }
    } catch (error: any) {
      // If authentication expired, retry once
      if (error.response?.status === 401) {
        console.log('[API] Token expired, re-authenticating...');
        await this.authenticateWithAPI();

        const response = await this.apiClient.post('/api/system/ssl-domain/remove', {
          domain: domain
        }, {
          headers: {
            Authorization: `Bearer ${this.accessToken}`,
          },
        });

        return response.data.success === true;
      }

      console.error(`[API] ✗ Failed to remove ${domain}:`, error.response?.data || error.message);
      return false;
    }
  }

  /**
   * Set domain status to Unverified via API
   */
  private async setDomainUnverified(domain: string): Promise<boolean> {
    if (this.dryRun) {
      console.log(`[DRY RUN] Would set to Unverified: ${domain}`);
      return true;
    }

    console.log(`[API] Setting domain to Unverified: ${domain}`);

    if (!this.accessToken) {
      await this.authenticateWithAPI();
    }

    try {
      const response = await this.apiClient.post('/api/system/domain/set-unverified', {
        domain: domain
      }, {
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
        },
      });

      if (response.data.success) {
        console.log(`[API] ✓ Successfully set to Unverified: ${domain}`);
        return true;
      } else {
        console.error(`[API] ✗ Failed to set ${domain} to Unverified:`, response.data.error);
        return false;
      }
    } catch (error: any) {
      // If authentication expired, retry once
      if (error.response?.status === 401) {
        console.log('[API] Token expired, re-authenticating...');
        await this.authenticateWithAPI();

        const response = await this.apiClient.post('/api/system/domain/set-unverified', {
          domain: domain
        }, {
          headers: {
            Authorization: `Bearer ${this.accessToken}`,
          },
        });

        return response.data.success === true;
      }

      console.error(`[API] ✗ Failed to set ${domain} to Unverified:`, error.response?.data || error.message);
      return false;
    }
  }

  /**
   * Generate HTML email for notification
   */
  private generateEmailHTML(result: SyncResult, isError: boolean): string {
    const currentDate = new Date().toLocaleDateString('en-US', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });

    const statusColor = isError ? '#dc2626' : '#059669';
    const statusBg = isError ? '#fef2f2' : '#f0fdf4';
    const statusIcon = isError ? '⚠️' : '✓';
    const statusTitle = isError ? 'SSL Domain Sync - Action Required' : 'SSL Domain Sync - Success';

    return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${statusTitle}</title>
</head>
<body style="margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background-color: #f3f4f6;">
  <table role="presentation" style="width: 100%; border-collapse: collapse;">
    <tr>
      <td style="padding: 40px 20px;">
        <table role="presentation" style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 8px; box-shadow: 0 4px 6px rgba(0, 0, 0, 0.1);">
          <!-- Header -->
          <tr>
            <td style="padding: 32px; background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); border-radius: 8px 8px 0 0;">
              <h1 style="margin: 0; color: #ffffff; font-size: 24px; font-weight: 700; text-align: center;">
                ${statusIcon} ${statusTitle}
              </h1>
              <p style="margin: 8px 0 0 0; color: #e0e7ff; text-align: center; font-size: 14px;">
                ${currentDate}
              </p>
            </td>
          </tr>

          <!-- Summary -->
          <tr>
            <td style="padding: 32px;">
              ${result.dry_run ? '<p style="margin: 0 0 24px 0; font-weight: 600; color: #111827;">Dry run: nothing was changed. The changes below are what a real run would do.</p>' : ''}
              <div style="background-color: ${statusBg}; border-left: 4px solid ${statusColor}; padding: 20px; border-radius: 6px; margin-bottom: 24px;">
                <h2 style="margin: 0 0 12px 0; color: ${statusColor}; font-size: 18px; font-weight: 600;">
                  Synchronization Summary
                </h2>
                <table style="width: 100%; border-collapse: collapse;">
                  <tr>
                    <td style="padding: 8px 0; color: #374151; font-size: 14px;">Orphaned domains removed:</td>
                    <td style="padding: 8px 0; text-align: right; font-weight: 600; color: ${statusColor};">${result.domains_removed.length}</td>
                  </tr>
                  <tr>
                    <td style="padding: 8px 0; color: #374151; font-size: 14px;">Domains set to Unverified:</td>
                    <td style="padding: 8px 0; text-align: right; font-weight: 600; color: ${statusColor};">${result.domains_set_unverified.length}</td>
                  </tr>
                  <tr>
                    <td style="padding: 8px 0; color: #374151; font-size: 14px;">SSL domains before:</td>
                    <td style="padding: 8px 0; text-align: right; font-weight: 600;">${result.ssl_domains_before}</td>
                  </tr>
                  <tr>
                    <td style="padding: 8px 0; color: #374151; font-size: 14px;">SSL domains after:</td>
                    <td style="padding: 8px 0; text-align: right; font-weight: 600;">${result.ssl_domains_after}</td>
                  </tr>
                  <tr>
                    <td style="padding: 8px 0; color: #374151; font-size: 14px;">API verified domains:</td>
                    <td style="padding: 8px 0; text-align: right; font-weight: 600;">${result.api_domains_count}</td>
                  </tr>
                  <tr>
                    <td style="padding: 8px 0; color: #374151; font-size: 14px;">API unverified domains:</td>
                    <td style="padding: 8px 0; text-align: right; font-weight: 600; color: ${result.unverified_domains_count > 0 ? '#f59e0b' : '#059669'};">${result.unverified_domains_count}</td>
                  </tr>
                  <tr>
                    <td style="padding: 8px 0; color: #374151; font-size: 14px;">Errors:</td>
                    <td style="padding: 8px 0; text-align: right; font-weight: 600; color: ${result.errors.length > 0 ? '#dc2626' : '#059669'};">${result.errors.length}</td>
                  </tr>
                </table>
              </div>

              ${result.domains_removed.length > 0 ? `
              <div style="margin-bottom: 24px;">
                <h3 style="margin: 0 0 12px 0; color: #111827; font-size: 16px; font-weight: 600;">Removed Domains</h3>
                <ul style="margin: 0; padding-left: 20px; color: #374151;">
                  ${result.domains_removed.map(d => `<li style="margin: 4px 0;">${d}</li>`).join('')}
                </ul>
                <p style="margin: 12px 0 0 0; color: #6b7280; font-size: 14px; font-style: italic;">
                  These domains were removed from the SSL renewal script and will not be included in the next renewal.
                </p>
              </div>
              ` : ''}

              ${result.domains_set_unverified.length > 0 ? `
              <div style="margin-bottom: 24px;">
                <h3 style="margin: 0 0 12px 0; color: #f59e0b; font-size: 16px; font-weight: 600;">⚠️ Domains Set to Unverified</h3>
                <ul style="margin: 0 0 12px 0; padding-left: 20px; color: #374151;">
                  ${result.domains_set_unverified.map(d => `<li style="margin: 4px 0;">${d}</li>`).join('')}
                </ul>
                <p style="margin: 0 0 8px 0; color: #6b7280; font-size: 14px;">
                  These domains were not found in the SSL certificate and have been marked as 'Unverified' in the database.
                </p>
                <p style="margin: 0; color: #6b7280; font-size: 14px; font-style: italic;">
                  They can be re-verified manually through the dashboard.
                </p>
              </div>
              ` : ''}

              ${result.unverified_domains_count > 0 ? `
              <div style="margin-bottom: 24px;">
                <h3 style="margin: 0 0 12px 0; color: #f59e0b; font-size: 16px; font-weight: 600;">⚠️ Unverified Domains</h3>
                <p style="margin: 0 0 12px 0; color: #6b7280; font-size: 14px;">
                  ${result.unverified_domains_count} domain(s) were automatically set to 'Unverified' status because their DNS does not point to the frontend server.
                </p>
                <p style="margin: 0; color: #6b7280; font-size: 14px; font-style: italic;">
                  These domains were also removed from the SSL renewal script. To re-enable them, update their DNS records to point to the frontend server.
                </p>
              </div>
              ` : ''}

              ${result.errors.length > 0 ? `
              <div style="margin-bottom: 24px;">
                <h3 style="margin: 0 0 12px 0; color: #dc2626; font-size: 16px; font-weight: 600;">⚠️ Errors</h3>
                <ul style="margin: 0; padding-left: 20px; color: #dc2626;">
                  ${result.errors.map(e => `<li style="margin: 4px 0;">${e}</li>`).join('')}
                </ul>
              </div>
              ` : ''}

              <div style="background-color: #f9fafb; border-radius: 6px; padding: 16px; margin-top: 24px;">
                <p style="margin: 0; color: #6b7280; font-size: 14px;">
                  <strong>Note:</strong> Removed domains will be excluded from the next SSL renewal. The current SSL certificate remains valid and unchanged.
                </p>
              </div>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="padding: 24px 32px; background-color: #f9fafb; border-radius: 0 0 8px 8px; border-top: 1px solid #e5e7eb;">
              <p style="margin: 0; color: #6b7280; font-size: 12px; text-align: center;">
                This is an automated report from SSL Domain Sync Lambda
              </p>
              <p style="margin: 8px 0 0 0; color: #9ca3af; font-size: 12px; text-align: center;">
                ${new Date().toLocaleString('en-US')}
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
    `;
  }

  /**
   * Generate plain text email for notification
   */
  private generateEmailText(result: SyncResult, isError: boolean): string {
    const currentDate = new Date().toLocaleDateString('en-US', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });

    let text = `SSL DOMAIN SYNCHRONIZATION ${isError ? '- ACTION REQUIRED' : '- SUCCESS'}\n`;
    text += `${currentDate}\n\n`;
    if (result.dry_run) {
      text += `DRY RUN: nothing was changed. The changes below are what a real run would do.\n\n`;
    }
    text += `===========================================\n\n`;
    text += `SUMMARY:\n`;
    text += `  Orphaned domains removed: ${result.domains_removed.length}\n`;
    text += `  Domains set to Unverified: ${result.domains_set_unverified.length}\n`;
    text += `  SSL domains before: ${result.ssl_domains_before}\n`;
    text += `  SSL domains after: ${result.ssl_domains_after}\n`;
    text += `  API verified domains: ${result.api_domains_count}\n`;
    text += `  API unverified domains: ${result.unverified_domains_count}\n`;
    text += `  Errors: ${result.errors.length}\n\n`;

    if (result.domains_removed.length > 0) {
      text += `REMOVED DOMAINS:\n`;
      result.domains_removed.forEach(d => {
        text += `  - ${d}\n`;
      });
      text += `\nThese domains were removed from the SSL renewal script.\n\n`;
    }

    if (result.domains_set_unverified.length > 0) {
      text += `DOMAINS SET TO UNVERIFIED:\n`;
      result.domains_set_unverified.forEach(d => {
        text += `  - ${d}\n`;
      });
      text += `\nThese domains were not found in the SSL certificate and have been\n`;
      text += `marked as 'Unverified' in the database. They can be re-verified\n`;
      text += `manually through the dashboard.\n\n`;
    }

    if (result.unverified_domains_count > 0) {
      text += `UNVERIFIED DOMAINS (DNS):\n`;
      text += `  ${result.unverified_domains_count} domain(s) were set to 'Unverified' status\n`;
      text += `  because their DNS does not point to the frontend server.\n`;
      text += `  These domains were also removed from the SSL renewal script.\n\n`;
    }

    if (result.errors.length > 0) {
      text += `ERRORS:\n`;
      result.errors.forEach(e => {
        text += `  - ${e}\n`;
      });
      text += `\n`;
    }

    text += `===========================================\n\n`;
    text += `Note: Removed domains will be excluded from the next SSL renewal.\n`;
    text += `The current SSL certificate remains valid and unchanged.\n\n`;
    text += `Report generated: ${new Date().toLocaleString('en-US')}\n`;

    return text;
  }

  /**
   * Send email notification
   */
  private async sendEmailNotification(result: SyncResult, isError: boolean): Promise<void> {
    if (!this.transporter || !this.adminEmail) {
      console.log('[EMAIL] Email not configured, skipping notification');
      return;
    }

    const changesCount = result.domains_removed.length + result.domains_set_unverified.length;
    const subject = isError
      ? `⚠️ SSL Domain Sync - ${changesCount} Domain${changesCount !== 1 ? 's' : ''} Changed${result.errors.length > 0 ? ' (Errors)' : ''}`
      : `✓ SSL Domain Sync - Success (No Changes)`;

    const htmlBody = this.generateEmailHTML(result, isError);
    const textBody = this.generateEmailText(result, isError);

    const mailOptions = {
      from: `SSL Domain Sync <${this.fromEmail}>`,
      to: this.adminEmail,
      subject: `[sync-ssl-domains] ${result.dry_run ? '[DRY RUN] ' : ''}${subject}`,
      html: htmlBody,
      text: textBody,
    };

    try {
      console.log(`[EMAIL] Sending notification to ${this.adminEmail}...`);
      const info = await this.transporter.sendMail(mailOptions);
      console.log('[EMAIL] Email sent successfully. Message ID:', info.messageId);
    } catch (error: any) {
      console.error('[EMAIL] Error sending email:', error.message);
    }
  }

  private stopIfMost(domains: string[], total: number, change: string): void {
    if (domains.length >= 2 && domains.length > total / 2) {
      throw new Error(`Stopped: ${domains.length} of ${total} domains would be ${change} (${domains.join(', ')}).`);
    }
  }

  /**
   * Main synchronization logic
   */
  async synchronizeDomains(): Promise<SyncResult> {
    console.log('='.repeat(80));
    console.log(`Starting SSL domain synchronization${this.dryRun ? ' (DRY RUN - nothing will be changed)' : ''}...`);
    console.log('='.repeat(80));

    const result: SyncResult = {
      dry_run: this.dryRun,
      domains_removed: [],
      domains_added: [],
      domains_set_unverified: [],
      errors: [],
      ssl_domains_before: 0,
      ssl_domains_after: 0,
      api_domains_count: 0,
      unverified_domains_count: 0,
    };

    try {
      // Step 1: Get domains from SSL certificate (via API). This comes first because the next
      // step can change domains, and nothing may change if this list can't be read.
      const sslDomainsBefore = await this.getDomainsFromSSLCertificate();
      result.ssl_domains_before = sslDomainsBefore.length;
      if (sslDomainsBefore.length === 0) {
        throw new Error('The SSL renewal script lists no domains. Nothing was changed.');
      }

      // Step 2: Get domains from API (includes DNS verification)
      const apiResponse = await this.getDomainsFromAPI();
      const dbDomains = apiResponse.domains;
      result.api_domains_count = dbDomains.length;
      result.unverified_domains_count = apiResponse.unverified_domains.length;

      console.log(`\n[INFO] Frontend IP: ${apiResponse.frontend_ip} (DNS-verified domains only)`);

      // Step 3: Find orphaned domains (in SSL but not in DB)
      // NOTE: We only remove orphaned domains, we don't add missing domains
      // Missing domains should be added manually by users via the admin interface

      // IMPORTANT: Never remove my.spindly.app (primary domain for certificate naming)
      const primaryDomain = 'my.spindly.app';
      const domainsToRemove = sslDomainsBefore
        .filter(d => !dbDomains.includes(d))
        .filter(d => d !== primaryDomain)  // Never remove primary domain
        .filter(d => !this.protectedDomains.includes(d.toLowerCase()));

      const domainsMissingFromSSL = dbDomains.filter(d => !sslDomainsBefore.includes(d));

      console.log('\n' + '='.repeat(80));
      console.log('SYNCHRONIZATION PLAN');
      console.log('='.repeat(80));
      console.log(`Primary domain (always first, never removed): ${primaryDomain}`);
      console.log(`Domains in API: ${dbDomains.length}`);
      console.log(`Domains in SSL certificate: ${sslDomainsBefore.length}`);
      console.log(`Orphaned domains (to remove): ${domainsToRemove.length}`);
      if (domainsMissingFromSSL.length > 0) {
        console.log(`Domains missing from SSL (manual add required): ${domainsMissingFromSSL.length}`);
        domainsMissingFromSSL.forEach(domain => console.log(`  ⚠️  ${domain} - Not in SSL certificate`));
      }

      // Changing most domains at once means that one of the two lists is wrong
      this.stopIfMost(domainsToRemove, sslDomainsBefore.length, 'removed from the SSL renewal script');
      this.stopIfMost(domainsMissingFromSSL, dbDomains.length, 'set to Unverified');

      // Check if primary domain would have been removed (but is protected)
      const wouldRemovePrimary = sslDomainsBefore.includes(primaryDomain) && !dbDomains.includes(primaryDomain);
      if (wouldRemovePrimary) {
        console.log(`\n✓ ${primaryDomain} is protected from removal (primary domain)`);
      }

      if (domainsToRemove.length === 0) {
        console.log('\n✓ No orphaned domains found - SSL renewal script is clean!');

        // Set domains in API but not in SSL to Unverified even if no domains need removal
        if (domainsMissingFromSSL.length > 0) {
          console.log('\n' + '='.repeat(80));
          console.log('UPDATING DOMAIN STATUS');
          console.log('='.repeat(80));
          console.log(`\nSetting ${domainsMissingFromSSL.length} domain(s) to 'Unverified' (not found in SSL certificate)...`);
          console.log('NOTE: These domains can be re-verified manually through the dashboard\n');

          for (const domain of domainsMissingFromSSL) {
            const success = await this.setDomainUnverified(domain);
            if (success) {
              result.domains_set_unverified.push(domain);
            } else {
              result.errors.push(`Failed to set domain to Unverified: ${domain}`);
            }
          }
        }

        result.ssl_domains_after = sslDomainsBefore.length;

        // Send email notification even when no orphaned domains were removed
        const hasChanges = result.errors.length > 0 || result.domains_removed.length > 0 || result.domains_set_unverified.length > 0;
        if (hasChanges && this.sendErrorNotif) {
          console.log('\n[EMAIL] Sending error/removal notification...');
          await this.sendEmailNotification(result, true);
        } else if (!hasChanges && this.sendSuccessNotif) {
          console.log('\n[EMAIL] Sending success notification...');
          await this.sendEmailNotification(result, false);
        }

        return result;
      }

      console.log('\n' + '='.repeat(80));
      console.log('EXECUTING SYNCHRONIZATION (REMOVAL ONLY)');
      console.log('='.repeat(80));

      // Step 4: Remove orphaned domains from SSL renewal script
      console.log(`\nRemoving ${domainsToRemove.length} orphaned domain(s) from SSL renewal script...`);
      console.log('NOTE: This will NOT trigger an immediate SSL renewal');
      console.log('      The current SSL certificate remains valid');
      console.log('      Domains will be excluded from the next scheduled renewal\n');

      for (const domain of domainsToRemove) {
        const success = await this.removeDomainFromSSL(domain);
        if (success) {
          result.domains_removed.push(domain);
        } else {
          result.errors.push(`Failed to remove domain: ${domain}`);
        }
      }

      // Step 5: Set domains in API but not in SSL to Unverified
      if (domainsMissingFromSSL.length > 0) {
        console.log('\n' + '='.repeat(80));
        console.log('UPDATING DOMAIN STATUS');
        console.log('='.repeat(80));
        console.log(`\nSetting ${domainsMissingFromSSL.length} domain(s) to 'Unverified' (not found in SSL certificate)...`);
        console.log('NOTE: These domains can be re-verified manually through the dashboard\n');

        for (const domain of domainsMissingFromSSL) {
          const success = await this.setDomainUnverified(domain);
          if (success) {
            result.domains_set_unverified.push(domain);
          } else {
            result.errors.push(`Failed to set domain to Unverified: ${domain}`);
          }
        }
      }

      // Step 6: Verify final state
      console.log('\n' + '='.repeat(80));
      console.log('VERIFICATION');
      console.log('='.repeat(80));

      const sslDomainsAfter = await this.getDomainsFromSSLCertificate();
      result.ssl_domains_after = sslDomainsAfter.length;

      console.log('\n' + '='.repeat(80));
      console.log('SYNCHRONIZATION COMPLETE');
      console.log('='.repeat(80));
      console.log(`✓ Orphaned domains removed: ${result.domains_removed.length}`);
      console.log(`✓ Domains set to Unverified: ${result.domains_set_unverified.length}`);
      console.log(`✗ Errors: ${result.errors.length}`);
      console.log(`\nSSL domains before: ${result.ssl_domains_before}`);
      console.log(`SSL domains after: ${result.ssl_domains_after}`);
      console.log(`API verified domains: ${result.api_domains_count}`);
      console.log(`API unverified domains: ${result.unverified_domains_count}`);

      if (result.unverified_domains_count > 0) {
        console.log(`\n⚠️  ${result.unverified_domains_count} domain(s) were set to 'Unverified' (DNS doesn't point to frontend)`);
      }

      if (result.domains_set_unverified.length > 0) {
        console.log(`\n⚠️  ${result.domains_set_unverified.length} domain(s) were set to 'Unverified' (not found in SSL certificate)`);
        console.log('   These can be re-verified manually through the dashboard:');
        result.domains_set_unverified.forEach(domain => console.log(`     - ${domain}`));
      }

      if (result.errors.length > 0) {
        console.log('\nErrors encountered:');
        result.errors.forEach(error => console.log(`  - ${error}`));
      }

      console.log('\nℹ️  Note: Removed domains will be excluded from the next SSL renewal');
      console.log('   The current SSL certificate remains valid until next renewal');

      // Send email notification if configured
      const hasErrors = result.errors.length > 0 || result.domains_removed.length > 0 || result.domains_set_unverified.length > 0;
      if (hasErrors && this.sendErrorNotif) {
        console.log('\n[EMAIL] Sending error/removal notification...');
        await this.sendEmailNotification(result, true);
      } else if (!hasErrors && this.sendSuccessNotif) {
        console.log('\n[EMAIL] Sending success notification...');
        await this.sendEmailNotification(result, false);
      } else {
        console.log('\n[EMAIL] Email notifications disabled or not applicable');
      }

      return result;

    } catch (error: any) {
      console.error('Synchronization failed:', error.message);
      result.errors.push(`Critical error: ${error.message}`);

      // Send error notification on critical failure
      if (this.sendErrorNotif) {
        console.log('\n[EMAIL] Sending critical error notification...');
        try {
          await this.sendEmailNotification(result, true);
        } catch (emailError: any) {
          console.error('[EMAIL] Failed to send error notification:', emailError.message);
        }
      }

      throw error;
    }
  }
}

/**
 * Lambda handler function
 */
export const handler: Handler<ScheduledEvent, LambdaResponse> = async (event, context) => {
  console.log('SSL Domain Sync Lambda triggered', { event, context });

  try {
    const service = new SSLDomainSyncService();
    const result = await service.synchronizeDomains();

    const success = result.errors.length === 0;

    return {
      statusCode: success ? 200 : 207, // 207 = Multi-Status (partial success)
      body: JSON.stringify({
        message: success ? 'SSL domain synchronization completed successfully' : 'SSL domain synchronization completed with errors',
        ...result,
      }),
    };
  } catch (error: any) {
    console.error('Lambda execution failed:', error);

    return {
      statusCode: 500,
      body: JSON.stringify({
        message: 'SSL domain synchronization failed',
        error: error.message,
      }),
    };
  }
};
