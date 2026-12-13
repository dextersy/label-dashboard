import { Handler, ScheduledEvent } from 'aws-lambda';
import nodemailer from 'nodemailer';
import axios from 'axios';

interface LambdaResponse {
  statusCode: number;
  body: string;
}

interface SublabelBalance {
  sublabel_id: number;
  sublabel_name: string;
  parent_brand_id: number;
  parent_brand_name: string;
  balance: number;
  music_earnings: number;
  music_gross_earnings: number;
  event_earnings: number;
  event_sales: number;
  total_royalties: number;
  platform_fees: number;
  payments: number;
  has_payment_method: boolean;
  is_ready_for_payment: boolean;
  payout_schedule: string | null;
  payout_on_event_close: boolean;
  payout_threshold: number | null;
  admin_emails: string[];
  last_updated: string;
}

interface SystemApiResponse {
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  results: SublabelBalance[];
  filters: {
    min_balance: number;
  };
}

interface WalletBalance {
  brand_id: number;
  brand_name: string;
  wallet_id: string;
  available_balance: number;
  currency: string;
}

interface WalletBalancesResponse {
  total_brands: number;
  total_balance: number;
  wallets: WalletBalance[];
  currency: string;
}

interface SublabelBalanceSummary {
  sublabels: SublabelBalance[];
  total_amount: number;
  wallet_info?: {
    total_balance: number;
    is_sufficient: boolean;
    shortage: number;
  };
}

class LabelBalanceCheckService {
  private transporter: ReturnType<typeof nodemailer.createTransport>;
  private apiBaseUrl: string;
  private superadminEmail: string;
  private fromEmail: string;
  private authToken: string | null = null;

  constructor() {
    // Validate required environment variables
    const requiredEnvVars = [
      'API_BASE_URL',
      'API_USERNAME',
      'API_PASSWORD',
      'SUPERADMIN_EMAIL',
      'FROM_EMAIL',
      'SMTP_HOST',
      'SMTP_PORT',
      'SMTP_USER',
      'SMTP_PASS',
    ];
    for (const envVar of requiredEnvVars) {
      if (!process.env[envVar]) {
        throw new Error(`Missing required environment variable: ${envVar}`);
      }
    }

    this.apiBaseUrl = process.env.API_BASE_URL!;
    this.superadminEmail = process.env.SUPERADMIN_EMAIL!;
    this.fromEmail = process.env.FROM_EMAIL!;

    // Initialize nodemailer transporter with SMTP
    this.transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST!,
      port: parseInt(process.env.SMTP_PORT!),
      secure: process.env.SMTP_SECURE === 'ssl',
      auth: {
        user: process.env.SMTP_USER!,
        pass: process.env.SMTP_PASS!,
      },
    });
  }

  /**
   * Authenticate with the System API and get JWT token
   */
  private async authenticate(): Promise<void> {
    try {
      console.log('Authenticating with System API...');

      const loginData = {
        email: process.env.API_USERNAME,
        password: process.env.API_PASSWORD,
      };

      // Use System API authentication endpoint
      const response = await axios.post(`${this.apiBaseUrl}/api/system/auth/login`, loginData);

      if (response.data && response.data.token) {
        this.authToken = response.data.token;
        console.log('Successfully authenticated with System API');
        console.log('Token expires in:', response.data.expiresIn);
      } else {
        throw new Error('No token received from System API');
      }
    } catch (error: any) {
      if (error.response) {
        console.error('System authentication failed with status:', error.response.status);
        console.error('Error response:', error.response.data);
      } else {
        console.error('System authentication failed:', error.message);
      }
      throw error;
    }
  }

  /**
   * Make authenticated API request
   */
  private async apiRequest<T>(endpoint: string): Promise<T> {
    if (!this.authToken) {
      await this.authenticate();
    }

    try {
      const response = await axios.get<T>(`${this.apiBaseUrl}${endpoint}`, {
        headers: {
          Authorization: `Bearer ${this.authToken}`,
        },
      });
      return response.data;
    } catch (error: any) {
      // If unauthorized, try to re-authenticate once
      if (error.response?.status === 401) {
        console.log('Token expired, re-authenticating...');
        await this.authenticate();
        const response = await axios.get<T>(`${this.apiBaseUrl}${endpoint}`, {
          headers: {
            Authorization: `Bearer ${this.authToken}`,
          },
        });
        return response.data;
      }
      throw error;
    }
  }

  /**
   * Fetch wallet balances from the System API
   */
  private async fetchWalletBalances(): Promise<WalletBalancesResponse | null> {
    try {
      console.log('Fetching wallet balances from System API...');

      const response = await this.apiRequest<WalletBalancesResponse>('/api/system/wallet-balances');

      console.log(`Retrieved wallet balances for ${response.total_brands} brands`);
      console.log(`Total available balance: ₱${response.total_balance.toFixed(2)}`);

      return response;
    } catch (error: any) {
      console.error('Error fetching wallet balances:', error.message);
      return null;
    }
  }

  /**
   * Fetch sublabels ready for payment from the System API
   *
   * The System API automatically filters for sublabels that are ready for payment:
   * - balance > 0 (positive balance)
   * - parent brand has at least one payment method
   */
  async fetchSublabelsReadyForPayment(): Promise<SublabelBalanceSummary> {
    console.log('Fetching sublabels ready for payment from System API (cross-brand)...');

    try {
      // Fetch all sublabels ready for payment across all brands using System API
      let allSublabels: SublabelBalance[] = [];
      let currentPage = 1;
      let hasMorePages = true;

      while (hasMorePages) {
        // System API filters sublabels that are ready for payment
        // min_balance=0 means we get all sublabels that meet the payment readiness criteria
        const endpoint = `/api/system/sublabels-due-payment?page=${currentPage}&limit=100&min_balance=0&include_admin_emails=true`;
        const response = await this.apiRequest<SystemApiResponse>(endpoint);

        allSublabels = allSublabels.concat(response.results);

        console.log(`Fetched page ${currentPage} of ${response.totalPages} (${response.results.length} sublabels ready for payment)`);

        hasMorePages = currentPage < response.totalPages;
        currentPage++;
      }

      console.log(`Retrieved ${allSublabels.length} total sublabels ready for payment from all brands`);

      // Group by parent brand for logging
      const parentBrandCounts = allSublabels.reduce((acc, sublabel) => {
        const parentBrandName = sublabel.parent_brand_name || 'Unknown';
        acc[parentBrandName] = (acc[parentBrandName] || 0) + 1;
        return acc;
      }, {} as Record<string, number>);

      console.log('Sublabels ready for payment by parent brand:');
      Object.entries(parentBrandCounts).forEach(([brandName, count]) => {
        console.log(`  - ${brandName}: ${count} sublabel${count === 1 ? '' : 's'}`);
      });

      // Calculate total amount
      const totalAmount = allSublabels.reduce((sum, sublabel) => sum + sublabel.balance, 0);

      console.log(`\nTotal: ${allSublabels.length} sublabels ready for payment across ${Object.keys(parentBrandCounts).length} parent brands`);
      console.log(`Total amount due: ₱${totalAmount.toFixed(2)}`);

      // Fetch wallet balances
      const walletBalances = await this.fetchWalletBalances();

      let walletInfo = undefined;
      if (walletBalances) {
        const isSufficient = walletBalances.total_balance >= totalAmount;
        const shortage = isSufficient ? 0 : totalAmount - walletBalances.total_balance;

        walletInfo = {
          total_balance: walletBalances.total_balance,
          is_sufficient: isSufficient,
          shortage
        };

        console.log(`\nWallet Balance: ₱${walletBalances.total_balance.toFixed(2)}`);
        console.log(`Sufficient for payments: ${isSufficient ? 'YES ✓' : 'NO ✗'}`);
        if (!isSufficient) {
          console.log(`Shortage: ₱${shortage.toFixed(2)}`);
        }
      }

      return {
        sublabels: allSublabels,
        total_amount: totalAmount,
        wallet_info: walletInfo
      };
    } catch (error: any) {
      console.error('Error fetching sublabel balances:', error.message);
      throw error;
    }
  }

  /**
   * Generate HTML email content
   */
  private generateEmailHTML(summary: SublabelBalanceSummary): string {
    const currentDate = new Date().toLocaleDateString('en-US', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });

    const sublabelRows = summary.sublabels
      .map(
        (sublabel) => `
        <tr>
          <td style="padding: 12px; border-bottom: 1px solid #e5e7eb; color: #374151;">
            ${sublabel.sublabel_name}
            <div style="font-size: 11px; color: #9ca3af; margin-top: 2px;">${sublabel.parent_brand_name}</div>
          </td>
          <td style="padding: 12px; border-bottom: 1px solid #e5e7eb; text-align: right; font-weight: 600; color: #059669;">
            ₱${sublabel.balance.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </td>
        </tr>
      `
      )
      .join('');

    return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Sublabel Balance Summary</title>
</head>
<body style="margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; background-color: #f3f4f6;">
  <table role="presentation" style="width: 100%; border-collapse: collapse; background-color: #f3f4f6;">
    <tr>
      <td style="padding: 40px 20px;">
        <table role="presentation" style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 8px; box-shadow: 0 4px 6px rgba(0, 0, 0, 0.1);">
          <!-- Header -->
          <tr>
            <td style="padding: 32px 32px 24px 32px; background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); border-radius: 8px 8px 0 0;">
              <h1 style="margin: 0; color: #ffffff; font-size: 24px; font-weight: 700; text-align: center;">
                Sublabel Balance Summary
              </h1>
              <p style="margin: 8px 0 0 0; color: #e0e7ff; text-align: center; font-size: 14px;">
                ${currentDate}
              </p>
            </td>
          </tr>

          <!-- Summary Card -->
          <tr>
            <td style="padding: 32px;">
              <!-- Total Amount Due -->
              <div style="background-color: #f0fdf4; border-left: 4px solid #059669; padding: 20px; border-radius: 6px; margin-bottom: 16px;">
                <div style="display: flex; justify-content: space-between; align-items: center;">
                  <div>
                    <p style="margin: 0 0 4px 0; color: #065f46; font-size: 14px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.05em;">
                      Total Amount Due
                    </p>
                    <p style="margin: 0; color: #059669; font-size: 32px; font-weight: 700;">
                      ₱${summary.total_amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </p>
                  </div>
                  <div style="background-color: #059669; color: #ffffff; padding: 8px 16px; border-radius: 20px; font-size: 14px; font-weight: 600;">
                    ${summary.sublabels.length} ${summary.sublabels.length === 1 ? 'Sublabel' : 'Sublabels'}
                  </div>
                </div>
              </div>

              ${
                summary.wallet_info
                  ? `
              <!-- Wallet Balance Card -->
              <div style="background-color: ${summary.wallet_info.is_sufficient ? '#f0fdf4' : '#fef2f2'}; border-left: 4px solid ${summary.wallet_info.is_sufficient ? '#059669' : '#dc2626'}; padding: 20px; border-radius: 6px; margin-bottom: 24px;">
                <div style="display: flex; justify-content: space-between; align-items: center;">
                  <div>
                    <p style="margin: 0 0 4px 0; color: ${summary.wallet_info.is_sufficient ? '#065f46' : '#991b1b'}; font-size: 14px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.05em;">
                      Paymongo Wallet Balance
                    </p>
                    <p style="margin: 0; color: ${summary.wallet_info.is_sufficient ? '#059669' : '#dc2626'}; font-size: 28px; font-weight: 700;">
                      ₱${summary.wallet_info.total_balance.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </p>
                    ${
                      !summary.wallet_info.is_sufficient
                        ? `<p style="margin: 8px 0 0 0; color: #dc2626; font-size: 14px; font-weight: 600;">
                             ⚠️ Shortage: ₱${summary.wallet_info.shortage.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                           </p>`
                        : ''
                    }
                  </div>
                  <div style="background-color: ${summary.wallet_info.is_sufficient ? '#059669' : '#dc2626'}; color: #ffffff; padding: 12px 20px; border-radius: 50%; font-size: 24px; line-height: 1;">
                    ${summary.wallet_info.is_sufficient ? '✓' : '✗'}
                  </div>
                </div>
              </div>
              `
                  : ''
              }

              ${
                summary.sublabels.length > 0
                  ? `
              <!-- Sublabels Table -->
              <div style="margin-top: 24px;">
                <h2 style="margin: 0 0 16px 0; color: #111827; font-size: 18px; font-weight: 600;">
                  Sublabels Ready for Payment
                </h2>
                <table role="presentation" style="width: 100%; border-collapse: collapse; background-color: #ffffff; border: 1px solid #e5e7eb; border-radius: 6px; overflow: hidden;">
                  <thead>
                    <tr style="background-color: #f9fafb;">
                      <th style="padding: 12px; text-align: left; font-size: 12px; font-weight: 600; color: #6b7280; text-transform: uppercase; letter-spacing: 0.05em; border-bottom: 2px solid #e5e7eb;">
                        Sublabel Name
                      </th>
                      <th style="padding: 12px; text-align: right; font-size: 12px; font-weight: 600; color: #6b7280; text-transform: uppercase; letter-spacing: 0.05em; border-bottom: 2px solid #e5e7eb;">
                        Balance Due
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    ${sublabelRows}
                  </tbody>
                </table>
              </div>
              `
                  : `
              <!-- No Sublabels Message -->
              <div style="text-align: center; padding: 32px; background-color: #f9fafb; border-radius: 6px;">
                <p style="margin: 0; color: #6b7280; font-size: 16px;">
                  No sublabels are currently ready for payment.
                </p>
              </div>
              `
              }
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="padding: 24px 32px; background-color: #f9fafb; border-radius: 0 0 8px 8px; border-top: 1px solid #e5e7eb;">
              <p style="margin: 0; color: #6b7280; font-size: 12px; text-align: center;">
                This is an automated report generated by the Label Balance Check system.
              </p>
              <p style="margin: 8px 0 0 0; color: #9ca3af; font-size: 12px; text-align: center;">
                Report generated on ${new Date().toLocaleString('en-US')}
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
   * Generate plain text email content (fallback)
   */
  private generateEmailText(summary: SublabelBalanceSummary): string {
    const currentDate = new Date().toLocaleDateString('en-US', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });

    let text = `SUBLABEL BALANCE SUMMARY\n`;
    text += `${currentDate}\n\n`;
    text += `===========================================\n\n`;
    text += `TOTAL AMOUNT DUE: ₱${summary.total_amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}\n`;
    text += `SUBLABELS READY FOR PAYMENT: ${summary.sublabels.length}\n\n`;

    if (summary.wallet_info) {
      text += `PAYMONGO WALLET BALANCE: ₱${summary.wallet_info.total_balance.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}\n`;
      if (summary.wallet_info.is_sufficient) {
        text += `STATUS: SUFFICIENT ✓\n\n`;
      } else {
        text += `STATUS: INSUFFICIENT ✗\n`;
        text += `SHORTAGE: ₱${summary.wallet_info.shortage.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}\n\n`;
      }
    }

    if (summary.sublabels.length > 0) {
      text += `BREAKDOWN BY SUBLABEL:\n`;
      text += `-------------------------------------------\n\n`;

      summary.sublabels.forEach((sublabel) => {
        text += `${sublabel.sublabel_name} (${sublabel.parent_brand_name})\n`;
        text += `  Balance Due: ₱${sublabel.balance.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}\n\n`;
      });
    } else {
      text += `No sublabels are currently ready for payment.\n\n`;
    }

    text += `===========================================\n\n`;
    text += `This is an automated report generated by the Label Balance Check system.\n`;
    text += `Report generated on ${new Date().toLocaleString('en-US')}\n`;

    return text;
  }

  /**
   * Send email summary using SMTP
   */
  async sendEmailSummary(summary: SublabelBalanceSummary): Promise<void> {
    console.log(`Sending email summary to ${this.superadminEmail}...`);

    let subject = `Sublabel Balance Summary - ${summary.sublabels.length} Sublabels Ready for Payment (₱${summary.total_amount.toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })})`;

    // Add wallet status to subject if available
    if (summary.wallet_info) {
      if (summary.wallet_info.is_sufficient) {
        subject += ' ✓';
      } else {
        subject = `⚠️ ${subject} - INSUFFICIENT WALLET BALANCE`;
      }
    }

    const htmlBody = this.generateEmailHTML(summary);
    const textBody = this.generateEmailText(summary);

    const mailOptions = {
      from: `Spindly - System Notifications <${this.fromEmail}>`,
      to: this.superadminEmail,
      subject: `[label-balance-check] ${subject}`,
      html: htmlBody,
      text: textBody,
    };

    try {
      const info = await this.transporter.sendMail(mailOptions);
      console.log('Email sent successfully. Message ID:', info.messageId);
    } catch (error: any) {
      console.error('Error sending email:', error.message);
      throw error;
    }
  }

  /**
   * Send a targeted email to sublabel admins who are missing payout setup
   */
  private async sendSetupReminderEmail(sublabel: SublabelBalance): Promise<void> {
    if (!sublabel.admin_emails || sublabel.admin_emails.length === 0) return;

    const missingItems: string[] = [];
    if (!sublabel.has_payment_method) missingItems.push('Add a payout bank account or e-wallet');
    if (!sublabel.payout_schedule) missingItems.push('Set a payout schedule (e.g. every 1st of the month)');

    if (missingItems.length === 0) return;

    const missingListHtml = missingItems.map(item => `<li style="margin-bottom: 6px;">${item}</li>`).join('');
    const balanceFormatted = sublabel.balance.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

    const html = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body style="margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; background-color: #f3f4f6;">
  <table role="presentation" style="width: 100%; border-collapse: collapse; background-color: #f3f4f6;">
    <tr>
      <td style="padding: 40px 20px;">
        <table role="presentation" style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 8px; box-shadow: 0 4px 6px rgba(0,0,0,0.1);">
          <tr>
            <td style="padding: 32px; background: linear-gradient(135deg, #f59e0b 0%, #d97706 100%); border-radius: 8px 8px 0 0; text-align: center;">
              <h1 style="margin: 0; color: #fff; font-size: 22px; font-weight: 700;">Action Required: Set Up Your Payout Settings</h1>
            </td>
          </tr>
          <tr>
            <td style="padding: 32px;">
              <p style="margin: 0 0 16px 0; color: #374151; font-size: 15px;">
                You currently have <strong style="color: #059669;">₱${balanceFormatted}</strong> in your balance for <strong>${sublabel.sublabel_name}</strong>.
              </p>
              <p style="margin: 0 0 12px 0; color: #374151; font-size: 15px;">
                To get your payouts, make sure to complete the following:
              </p>
              <ul style="margin: 0 0 24px 0; padding-left: 20px; color: #374151; font-size: 14px;">
                ${missingListHtml}
              </ul>
              <p style="margin: 0; color: #6b7280; font-size: 13px;">
                You can update these settings in your dashboard under Label Setup → Payout Settings.
              </p>
            </td>
          </tr>
          <tr>
            <td style="padding: 24px 32px; background-color: #f9fafb; border-radius: 0 0 8px 8px; border-top: 1px solid #e5e7eb;">
              <p style="margin: 0; color: #9ca3af; font-size: 12px; text-align: center;">
                This is an automated reminder. Report generated on ${new Date().toLocaleString('en-US')}
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

    await this.transporter.sendMail({
      from: `System Notifications <${this.fromEmail}>`,
      to: sublabel.admin_emails.join(', '),
      subject: `Action required: Set up payouts for ${sublabel.sublabel_name} — ₱${balanceFormatted} available`,
      html,
    });

    console.log(`Setup reminder sent to ${sublabel.admin_emails.join(', ')} for sublabel "${sublabel.sublabel_name}"`);
  }

  /**
   * Main process to check balances and send email
   */
  async checkAndNotify(): Promise<{ sublabelCount: number; totalAmount: number }> {
    console.log('Starting sublabel balance check process...');

    try {
      // Authenticate with API
      await this.authenticate();

      // Fetch sublabel balances
      const summary = await this.fetchSublabelsReadyForPayment();

      // Filter out zero-balance sublabels from the summary email
      const summaryForEmail: SublabelBalanceSummary = {
        ...summary,
        sublabels: summary.sublabels.filter(s => s.balance > 0),
        total_amount: summary.sublabels.filter(s => s.balance > 0).reduce((sum, s) => sum + s.balance, 0),
      };

      // Send email summary (only sublabels with positive balance)
      await this.sendEmailSummary(summaryForEmail);

      // Send targeted setup reminder emails to sublabels missing payment method or payout schedule
      const needsSetup = summary.sublabels.filter(
        s => s.balance > 0 && (!s.has_payment_method || !s.payout_schedule)
      );

      for (const sublabel of needsSetup) {
        try {
          await this.sendSetupReminderEmail(sublabel);
        } catch (emailErr: any) {
          console.error(`Failed to send setup reminder for "${sublabel.sublabel_name}":`, emailErr.message);
        }
      }

      console.log('Sublabel balance check completed successfully');

      return {
        sublabelCount: summaryForEmail.sublabels.length,
        totalAmount: summaryForEmail.total_amount,
      };
    } catch (error: any) {
      console.error('Sublabel balance check process failed:', error.message);
      throw error;
    }
  }
}

/**
 * Lambda handler function
 */
export const handler: Handler<ScheduledEvent, LambdaResponse> = async (event, context) => {
  console.log('Label Balance Check Lambda triggered', { event, context });

  try {
    const service = new LabelBalanceCheckService();
    const result = await service.checkAndNotify();

    return {
      statusCode: 200,
      body: JSON.stringify({
        message: 'Label balance check completed successfully',
        ...result,
      }),
    };
  } catch (error: any) {
    console.error('Lambda execution failed:', error);

    return {
      statusCode: 500,
      body: JSON.stringify({
        message: 'Label balance check failed',
        error: error.message,
      }),
    };
  }
};
