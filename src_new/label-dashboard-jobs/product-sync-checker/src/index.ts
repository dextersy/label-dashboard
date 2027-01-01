import { Handler, ScheduledEvent } from 'aws-lambda';
import axios from 'axios';
import nodemailer from 'nodemailer';

// ---------------------------------------------------------------------------
// Types (mirrors productSyncCheckerController exports)
// ---------------------------------------------------------------------------

interface ConflictingField {
  field: string;
  dashboard_value: string | null;
  external_value: string | null;
}

interface ProductConflict {
  product_id: number;
  product_name: string;
  external_id: string | number;
  conflicting_fields: ConflictingField[];
}

interface InventoryConflict {
  product_id: number;
  product_name: string;
  variant_id: number | null;
  variant_label: string | null;
  dashboard_qty: number;
  external_qty: number;
}

interface PlatformCheckResult {
  platform: 'woocommerce' | 'loyverse' | 'lazada';
  total_checked: number;
  error: string | null;
  product_conflicts: ProductConflict[];
  inventory_conflicts: InventoryConflict[];
  locked_product_conflicts: ProductConflict[];
  locked_inventory_conflicts: InventoryConflict[];
}

interface BrandConflictReport {
  brand_id: number;
  brand_name: string;
  logo_url: string | null;
  brand_color: string | null;
  dashboard_url: string;
  admin_emails: string[];
  has_conflicts: boolean;
  platforms: PlatformCheckResult[];
}

interface SyncConflictsResponse {
  checked_at: string;
  duration_ms: number;
  brands: BrandConflictReport[];
}

interface LambdaResponse {
  statusCode: number;
  body: string;
}

// ---------------------------------------------------------------------------
// Email builder
// ---------------------------------------------------------------------------

const PLATFORM_LABELS: Record<PlatformCheckResult['platform'], string> = {
  woocommerce: 'WooCommerce',
  loyverse: 'Loyverse',
  lazada: 'Lazada',
};

function buildConflictEmailHtml(brand: BrandConflictReport): string {
  const primaryColor = brand.brand_color ?? '#7c3aed';

  const logoHtml = brand.logo_url
    ? `<img src="${brand.logo_url}" alt="${escapeHtml(brand.brand_name)}"
           width="105" style="width: auto; height: auto; max-width: 105px; max-height: 42px;display:block;" />`
    : `<span style="font-size:20px;font-weight:700;color:#fff;">${escapeHtml(brand.brand_name)}</span>`;

  const sections = brand.platforms.flatMap((p) => {
    const platformLabel = PLATFORM_LABELS[p.platform];
    const lines: string[] = [];

    if (p.error) {
      lines.push(`
        <div style="background:#fee2e2;border:1px solid #fca5a5;border-radius:6px;padding:10px 14px;
                    margin:16px 0;font-size:13px;color:#991b1b;">
          <strong>${platformLabel} check failed:</strong> ${escapeHtml(p.error)}<br>
          Some products were not checked. Make sure the store is online and its connection details are still valid.
        </div>
      `);
    }

    if (p.product_conflicts.length > 0) {
      lines.push(`
        <h3 style="margin-top:24px;margin-bottom:4px;font-size:15px;color:#111827;">
          ${platformLabel} — Product Info Conflicts
          <span style="font-weight:400;color:#6b7280;">(${p.product_conflicts.length})</span>
        </h3>
        <table style="width:100%;border-collapse:collapse;font-size:13px;">
          <thead>
            <tr style="background:#f3f4f6;">
              <th style="padding:7px 10px;text-align:left;border-bottom:1px solid #e5e7eb;">Product</th>
              <th style="padding:7px 10px;text-align:left;border-bottom:1px solid #e5e7eb;">Field</th>
              <th style="padding:7px 10px;text-align:left;border-bottom:1px solid #e5e7eb;">Dashboard</th>
              <th style="padding:7px 10px;text-align:left;border-bottom:1px solid #e5e7eb;">${platformLabel}</th>
            </tr>
          </thead>
          <tbody>
            ${p.product_conflicts.flatMap((c) =>
              c.conflicting_fields.map((f, i) => `
                <tr style="background:${i % 2 === 0 ? '#fff' : '#fafafa'};">
                  <td style="padding:6px 10px;border-bottom:1px solid #f3f4f6;vertical-align:top;">
                    ${i === 0 ? escapeHtml(c.product_name) : ''}
                  </td>
                  <td style="padding:6px 10px;border-bottom:1px solid #f3f4f6;color:#6b7280;">${escapeHtml(f.field)}</td>
                  <td style="padding:6px 10px;border-bottom:1px solid #f3f4f6;">${escapeHtml(truncate(f.dashboard_value))}</td>
                  <td style="padding:6px 10px;border-bottom:1px solid #f3f4f6;color:#dc2626;">${escapeHtml(truncate(f.external_value))}</td>
                </tr>
              `)
            ).join('')}
          </tbody>
        </table>
      `);
    }

    if (p.inventory_conflicts.length > 0) {
      lines.push(`
        <h3 style="margin-top:24px;margin-bottom:4px;font-size:15px;color:#111827;">
          ${platformLabel} — Inventory Conflicts
          <span style="font-weight:400;color:#6b7280;">(${p.inventory_conflicts.length})</span>
        </h3>
        <table style="width:100%;border-collapse:collapse;font-size:13px;">
          <thead>
            <tr style="background:#f3f4f6;">
              <th style="padding:7px 10px;text-align:left;border-bottom:1px solid #e5e7eb;">Product</th>
              <th style="padding:7px 10px;text-align:left;border-bottom:1px solid #e5e7eb;">Variant</th>
              <th style="padding:7px 10px;text-align:center;border-bottom:1px solid #e5e7eb;">Dashboard Qty</th>
              <th style="padding:7px 10px;text-align:center;border-bottom:1px solid #e5e7eb;">${platformLabel} Qty</th>
              <th style="padding:7px 10px;text-align:center;border-bottom:1px solid #e5e7eb;">Difference</th>
            </tr>
          </thead>
          <tbody>
            ${p.inventory_conflicts.map((c, i) => `
              <tr style="background:${i % 2 === 0 ? '#fff' : '#fafafa'};">
                <td style="padding:6px 10px;border-bottom:1px solid #f3f4f6;">${escapeHtml(c.product_name)}</td>
                <td style="padding:6px 10px;border-bottom:1px solid #f3f4f6;color:#6b7280;">${escapeHtml(c.variant_label ?? '—')}</td>
                <td style="padding:6px 10px;text-align:center;border-bottom:1px solid #f3f4f6;">${c.dashboard_qty}</td>
                <td style="padding:6px 10px;text-align:center;border-bottom:1px solid #f3f4f6;color:#dc2626;">${c.external_qty}</td>
                <td style="padding:6px 10px;text-align:center;border-bottom:1px solid #f3f4f6;color:#6b7280;">
                  ${c.dashboard_qty - c.external_qty > 0 ? '+' : ''}${c.dashboard_qty - c.external_qty}
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      `);
    }

    // Locked conflicts section
    const lockedPcCount = p.locked_product_conflicts?.length ?? 0;
    const lockedIcCount = p.locked_inventory_conflicts?.length ?? 0;
    if (lockedPcCount + lockedIcCount > 0) {
      lines.push(`
        <div style="background:#fffbeb;border:1px solid #fcd34d;border-radius:6px;padding:12px 14px;margin:20px 0;">
          <strong style="color:#92400e;">Locked products with sync conflicts (${lockedPcCount + lockedIcCount})</strong>
          <p style="color:#78350f;font-size:13px;margin:6px 0 0;">
            These products are over your plan&rsquo;s merch product limit and are excluded from automatic syncing.
            Their data may be out of sync.
            <a href="${brand.dashboard_url}/admin/subscription" style="color:#7c3aed;font-weight:600;">Upgrade your plan</a>
            to unlock them, or delete existing products to free up slots.
          </p>
        </div>
      `);

      if (lockedPcCount > 0) {
        lines.push(`
          <h3 style="margin-top:16px;margin-bottom:4px;font-size:14px;color:#92400e;">
            ${platformLabel} — Locked Product Info Conflicts
            <span style="font-weight:400;color:#6b7280;">(${lockedPcCount})</span>
          </h3>
          <table style="width:100%;border-collapse:collapse;font-size:13px;opacity:0.85;">
            <thead>
              <tr style="background:#fef3c7;">
                <th style="padding:7px 10px;text-align:left;border-bottom:1px solid #fcd34d;">Product</th>
                <th style="padding:7px 10px;text-align:left;border-bottom:1px solid #fcd34d;">Field</th>
                <th style="padding:7px 10px;text-align:left;border-bottom:1px solid #fcd34d;">Dashboard</th>
                <th style="padding:7px 10px;text-align:left;border-bottom:1px solid #fcd34d;">${platformLabel}</th>
              </tr>
            </thead>
            <tbody>
              ${(p.locked_product_conflicts ?? []).flatMap((c) =>
                c.conflicting_fields.map((f, i) => `
                  <tr style="background:${i % 2 === 0 ? '#fff' : '#fafafa'};">
                    <td style="padding:6px 10px;border-bottom:1px solid #f3f4f6;vertical-align:top;">
                      ${i === 0 ? escapeHtml(c.product_name) : ''}
                    </td>
                    <td style="padding:6px 10px;border-bottom:1px solid #f3f4f6;color:#6b7280;">${escapeHtml(f.field)}</td>
                    <td style="padding:6px 10px;border-bottom:1px solid #f3f4f6;">${escapeHtml(truncate(f.dashboard_value))}</td>
                    <td style="padding:6px 10px;border-bottom:1px solid #f3f4f6;color:#dc2626;">${escapeHtml(truncate(f.external_value))}</td>
                  </tr>
                `)
              ).join('')}
            </tbody>
          </table>
        `);
      }

      if (lockedIcCount > 0) {
        lines.push(`
          <h3 style="margin-top:16px;margin-bottom:4px;font-size:14px;color:#92400e;">
            ${platformLabel} — Locked Inventory Conflicts
            <span style="font-weight:400;color:#6b7280;">(${lockedIcCount})</span>
          </h3>
          <table style="width:100%;border-collapse:collapse;font-size:13px;opacity:0.85;">
            <thead>
              <tr style="background:#fef3c7;">
                <th style="padding:7px 10px;text-align:left;border-bottom:1px solid #fcd34d;">Product</th>
                <th style="padding:7px 10px;text-align:left;border-bottom:1px solid #fcd34d;">Variant</th>
                <th style="padding:7px 10px;text-align:center;border-bottom:1px solid #fcd34d;">Dashboard Qty</th>
                <th style="padding:7px 10px;text-align:center;border-bottom:1px solid #fcd34d;">${platformLabel} Qty</th>
                <th style="padding:7px 10px;text-align:center;border-bottom:1px solid #fcd34d;">Difference</th>
              </tr>
            </thead>
            <tbody>
              ${(p.locked_inventory_conflicts ?? []).map((c, i) => `
                <tr style="background:${i % 2 === 0 ? '#fff' : '#fafafa'};">
                  <td style="padding:6px 10px;border-bottom:1px solid #f3f4f6;">${escapeHtml(c.product_name)}</td>
                  <td style="padding:6px 10px;border-bottom:1px solid #f3f4f6;color:#6b7280;">${escapeHtml(c.variant_label ?? '—')}</td>
                  <td style="padding:6px 10px;text-align:center;border-bottom:1px solid #f3f4f6;">${c.dashboard_qty}</td>
                  <td style="padding:6px 10px;text-align:center;border-bottom:1px solid #f3f4f6;color:#dc2626;">${c.external_qty}</td>
                  <td style="padding:6px 10px;text-align:center;border-bottom:1px solid #f3f4f6;color:#6b7280;">
                    ${c.dashboard_qty - c.external_qty > 0 ? '+' : ''}${c.dashboard_qty - c.external_qty}
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        `);
      }
    }

    return lines;
  });

  const totalProductConflicts = brand.platforms.reduce((s, p) => s + p.product_conflicts.length, 0);
  const totalInventoryConflicts = brand.platforms.reduce((s, p) => s + p.inventory_conflicts.length, 0);
  const totalLockedConflicts = countLockedConflicts(brand);

  return `<!DOCTYPE html>
<html>
<head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /></head>
<body style="margin:0;padding:0;background:#f9fafb;">
<div style="font-family:sans-serif;max-width:640px;margin:24px auto;background:#fff;
            border-radius:8px;overflow:hidden;box-shadow:0 1px 4px rgba(0,0,0,.08);">

  <!-- Brand header: logo on brand-color background -->
  <div style="background:${primaryColor};padding:24px 28px;line-height:1;">
    ${logoHtml}
  </div>

  <div style="padding:24px 28px;">

    <h2 style="font-size:18px;margin:0 0 6px;color:#111827;">Product Sync Conflicts Detected</h2>
    <p style="color:#6b7280;font-size:14px;margin:0 0 16px;">
      The automated sync check found issues for <strong>${escapeHtml(brand.brand_name)}</strong>
      that may need your attention.
    </p>

    <!-- Summary pill -->
    <div style="background:#fef3c7;border:1px solid #fcd34d;border-radius:6px;
                padding:12px 16px;margin-bottom:4px;font-size:14px;">
      <strong>Summary:</strong>
      ${totalProductConflicts} product info conflict${totalProductConflicts !== 1 ? 's' : ''},
      ${totalInventoryConflicts} inventory conflict${totalInventoryConflicts !== 1 ? 's' : ''}${totalLockedConflicts > 0 ? `,
      ${totalLockedConflicts} on locked products` : ''}
    </div>

    ${sections.join('')}

    <!-- CTA -->
    <div style="margin-top:28px;">
      <a href="${brand.dashboard_url}/merch/integrations"
         style="display:inline-block;background:${primaryColor};color:#fff;text-decoration:none;
                padding:11px 22px;border-radius:6px;font-size:14px;font-weight:600;">
        Go to Merch Integrations &rarr;
      </a>
      <p style="font-size:12px;color:#9ca3af;margin-top:8px;">
        Use the &ldquo;Sync Now&rdquo; button on that page to resolve conflicts.
      </p>
    </div>

    <hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 16px;" />
    <p style="font-size:11px;color:#9ca3af;margin:0;">
      Generated on ${new Date().toUTCString()} by the automated product sync checker.
    </p>

  </div>
</div>
</body>
</html>`;
}

function countLockedConflicts(brand: BrandConflictReport): number {
  return brand.platforms.reduce(
    (s, p) => s + (p.locked_product_conflicts?.length ?? 0) + (p.locked_inventory_conflicts?.length ?? 0),
    0,
  );
}

function truncate(str: string | null, max = 120): string {
  if (!str) return '—';
  return str.length > max ? str.slice(0, max) + '…' : str;
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ---------------------------------------------------------------------------
// Lambda handler
// ---------------------------------------------------------------------------

export const handler: Handler<ScheduledEvent, LambdaResponse> = async (_event) => {
  console.log('Product sync checker Lambda started');

  const requiredEnvVars = ['API_BASE_URL', 'API_USERNAME', 'API_PASSWORD', 'FROM_EMAIL', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS'];
  for (const v of requiredEnvVars) {
    if (!process.env[v]) throw new Error(`Missing required env var: ${v}`);
  }

  // --- Authenticate with system API ---
  let authToken: string;
  try {
    const loginRes = await axios.post(`${process.env.API_BASE_URL}/api/system/auth/login`, {
      email: process.env.API_USERNAME,
      password: process.env.API_PASSWORD,
    });
    authToken = loginRes.data.token;
    console.log('Authenticated. Token expires in:', loginRes.data.expiresIn);
  } catch (err: any) {
    console.error('Authentication failed:', err.response?.data ?? err.message);
    throw err;
  }

  // --- Fetch conflict data ---
  let data: SyncConflictsResponse;
  try {
    const res = await axios.get<SyncConflictsResponse>(
      `${process.env.API_BASE_URL}/api/system/product-sync-conflicts`,
      { headers: { Authorization: `Bearer ${authToken}` } },
    );
    data = res.data;
    console.log(`Conflict check complete. ${data.brands.length} brand(s) checked in ${data.duration_ms}ms.`);
  } catch (err: any) {
    console.error('Conflict check failed:', err.response?.data ?? err.message);
    throw err;
  }

  // --- Send email reports ---
  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST!,
    port: parseInt(process.env.SMTP_PORT!),
    secure: process.env.SMTP_SECURE === 'ssl',
    auth: { user: process.env.SMTP_USER!, pass: process.env.SMTP_PASS! },
  });

  let emailsSent = 0;
  let totalConflicts = 0;

  for (const brand of data.brands) {
    const productConflicts = brand.platforms.reduce((s, p) => s + p.product_conflicts.length, 0);
    const inventoryConflicts = brand.platforms.reduce((s, p) => s + p.inventory_conflicts.length, 0);
    totalConflicts += productConflicts + inventoryConflicts + countLockedConflicts(brand);

    // A failed check must be reported too: otherwise silence would look like everything is in sync
    const checkFailed = brand.platforms.some((p) => p.error);
    if (!brand.has_conflicts && !checkFailed) continue;
    if (brand.admin_emails.length === 0) {
      console.warn(`Brand ${brand.brand_id} has issues but no admin emails configured — skipping.`);
      continue;
    }

    const html = buildConflictEmailHtml(brand);
    const subject = brand.has_conflicts
      ? `Product sync conflicts detected for ${brand.brand_name}`
      : `Product sync check failed for ${brand.brand_name}`;

    try {
      await transporter.sendMail({
        from: `${brand.brand_name} <${process.env.FROM_EMAIL}>`,
        to: brand.admin_emails.join(', '),
        subject,
        html,
      });
      console.log(`Email sent for brand ${brand.brand_id} to: ${brand.admin_emails.join(', ')}`);
      emailsSent++;
    } catch (err: any) {
      console.error(`Failed to send email for brand ${brand.brand_id}:`, err.message);
    }
  }

  const summary = {
    message: 'Product sync check completed',
    checked_at: data.checked_at,
    brands_checked: data.brands.length,
    brands_with_conflicts: data.brands.filter((b) => b.has_conflicts).length,
    brands_with_failed_checks: data.brands.filter((b) => b.platforms.some((p) => p.error)).length,
    total_conflicts: totalConflicts,
    email_reports_sent: emailsSent,
    duration_ms: data.duration_ms,
  };

  console.log('Summary:', summary);

  return {
    statusCode: 200,
    body: JSON.stringify(summary),
  };
};
