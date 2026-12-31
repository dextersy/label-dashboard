import nodemailer from 'nodemailer';
import fs from 'fs';
import path from 'path';
import EmailAttempt from '../models/EmailAttempt';
import User from '../models/User';
import Brand from '../models/Brand';
import { Domain, EventAccess, EventBrandCollaboration } from '../models';
import { getBrandFrontendUrl } from './brandUtils';
import { createNotificationsForUsers } from './notificationService';
import { buildInvoicePdfBuffer } from '../controllers/subscriptionController';

// Create transporter
const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST,
  port: parseInt(process.env.SMTP_PORT || '587'),
  secure: process.env.SMTP_SECURE === 'ssl',
  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
  },
});

/**
 * The email log is readable by brand admins, so invite, password reset and sign-in links must not be
 * usable from it. New emailed links that give access must use one of these parameter names.
 */
export const removeLinkTokens = (body: string): string =>
  body.replace(/([?&#;](?:hash|token|code|link)=)[\w-]{20,}/g, '$1removed');

// Log email attempt to database (matching PHP implementation)
const logEmailAttempt = async (
  recipients: string[],
  subject: string,
  body: string,
  result: boolean,
  brandId: number
): Promise<void> => {
  try {
    await EmailAttempt.create({
      recipients: recipients.join(','),
      subject,
      body: removeLinkTokens(body),
      result: result ? 'Success' : 'Failed',
      brand_id: brandId,
    });
  } catch (error) {
    console.error('Error logging email attempt:', error);
    // Don't throw - logging failure shouldn't prevent email sending
  }
};

export const sendEmail = async (
  recipients: string[],
  subject: string,
  htmlBody: string,
  brandId: number,
  textBody?: string
): Promise<boolean> => {
  let success = false;
  
  try {
    // Fetch brand information to use brand name as "From" name
    const brand = await Brand.findByPk(brandId);
    const fromName = brand?.brand_name || 'Dashboard';
    const fromEmail = process.env.FROM_EMAIL;
    
    // Quote the display name if it contains special characters like parentheses
    const quotedFromName = /[()<>@,;:\\".\[\]]/.test(fromName) ? `"${fromName}"` : fromName;
    
    const mailOptions = {
      from: `${quotedFromName} <${fromEmail}>`,
      to: recipients.join(', '),
      subject,
      html: htmlBody,
      text: textBody || htmlToText(htmlBody), // Convert HTML to clean text for preview
    };

    const result = await transporter.sendMail(mailOptions);
    console.log('Email sent successfully:', result.messageId);
    success = true;
  } catch (error) {
    console.error('Email sending failed:', error);
    success = false;
  }

  // Log the email attempt (matching PHP implementation)
  await logEmailAttempt(recipients, subject, htmlBody, success, brandId);
  
  return success;
};

// Helper function to get all admin users for a brand
const getBrandAdministrators = async (brandId: number): Promise<string[]> => {
  try {
    const adminUsers = await User.findAll({
      where: {
        brand_id: brandId,
        is_admin: true
      },
      attributes: ['email_address']
    });

    return adminUsers
      .filter(user => user.email_address)
      .map(user => user.email_address);
  } catch (error) {
    console.error('Error fetching brand administrators:', error);
    return [];
  }
};

// Helper function to get admin emails for a brand and its parent brand
export const getBrandAndParentAdministrators = async (brandId: number): Promise<string[]> => {
  try {
    const brand = await Brand.findByPk(brandId, { attributes: ['id', 'parent_brand'] });
    const brandIds: number[] = [brandId];
    if ((brand as any)?.parent_brand) {
      brandIds.push((brand as any).parent_brand);
    }
    const adminUsers = await User.findAll({
      where: { brand_id: brandIds, is_admin: true },
      attributes: ['email_address']
    });
    return [...new Set(adminUsers.filter(u => u.email_address).map(u => u.email_address))];
  } catch (error) {
    console.error('Error fetching brand and parent administrators:', error);
    return [];
  }
};

export const sendNotificationEmail = async (
  type: 'login_success' | 'login_failure' | 'admin_alert',
  data: any,
  brandId: number
): Promise<boolean> => {
  let subject: string;
  let body: string;
  let recipients: string[];

  switch (type) {
    case 'login_success':
      subject = 'Successful login to your account';
      recipients = [data.user.email_address];
      body = `
        <h2>Successful Login Notification</h2>
        <p>Hi ${data.user.first_name}!</p>
        <p>We've detected a successful login from your account just now.</p>
        <p>If this was you, you can safely ignore this notification.</p>
        <p>If you didn't log in to your account, please notify your administrator.</p>
        <p><strong>Login Details:</strong></p>
        <ul>
          <li>Remote IP: ${data.remote_ip}</li>
          <li>Proxy IP: ${data.proxy_ip}</li>
          <li>Time: ${new Date().toLocaleString()}</li>
        </ul>
      `;
      break;

    case 'login_failure':
      subject = 'WARNING: Too many failed logins detected';
      const adminEmailForLogin = process.env.ADMIN_EMAIL;
      if (!adminEmailForLogin) {
        console.log('No admin email configured for login failure notifications, skipping email');
        return false;
      }
      recipients = [adminEmailForLogin];
      body = `
        <h2>Security Alert: Multiple Login Failures</h2>
        <p>We've detected multiple login failures for user <strong>${data.username}</strong>.</p>
        <p><strong>Details:</strong></p>
        <ul>
          <li>Username: ${data.username}</li>
          <li>Remote IP: ${data.remote_ip}</li>
          <li>Proxy IP: ${data.proxy_ip}</li>
          <li>Failed Attempts: ${data.attempts}</li>
          <li>Time: ${new Date().toLocaleString()}</li>
        </ul>
        <p>Please investigate this potential security threat.</p>
      `;
      break;

    case 'admin_alert':
      subject = data.subject;
      const adminEmailForAlert = process.env.ADMIN_EMAIL;
      if (!adminEmailForAlert) {
        console.log('No admin email configured for admin alerts, skipping email');
        return false;
      }
      recipients = [adminEmailForAlert];
      body = data.body;
      break;

    default:
      return false;
  }

  return await sendEmail(recipients, subject, body, brandId);
};

// Load email template from file
export const loadEmailTemplate = (templateName: string): string => {
  try {
    const templatePath = path.join(__dirname, '../assets/templates', `${templateName}.html`);
    return fs.readFileSync(templatePath, 'utf8');
  } catch (error) {
    console.error(`Failed to load email template ${templateName}:`, error);
    return '';
  }
};

// Replace template variables with actual values
export const processTemplate = (template: string, data: Record<string, any>): string => {
  let processedTemplate = template;

  // Always inject a support email footer snippet for all templates
  const SUPPORT_EMAIL = 'support@melt-records.com';
  const dataWithSupport = {
    SUPPORT_EMAIL,
    SUPPORT_EMAIL_LINE: `<div style="font-size: 12px; color: #999999; margin-top: 6px;">Need help? <a href="mailto:${SUPPORT_EMAIL}" style="color: #999999;">${SUPPORT_EMAIL}</a></div>`,
    ...data,
  };

  // Optional sections: %SHOW_X%...%/SHOW_X% is kept when show_x is true and removed when false.
  // Don't hide them with <!-- -->, since comments inside the section would end it early.
  for (const [key, value] of Object.entries(dataWithSupport)) {
    if (typeof value !== 'boolean') continue;
    const name = key.toUpperCase();
    processedTemplate = processedTemplate.replace(
      new RegExp(`%${name}%([\\s\\S]*?)%/${name}%`, 'g'),
      (_match, content) => (value ? content : '')
    );
  }

  // Replace all %VARIABLE% placeholders with actual values
  for (const [key, value] of Object.entries(dataWithSupport)) {
    const placeholder = `%${key.toUpperCase()}%`;
    processedTemplate = processedTemplate.replace(new RegExp(placeholder, 'g'), String(value || ''));
  }

  return processedTemplate;
};

export const sendBrandedEmail = async (
  recipients: string | string[],
  templateName: string,
  templateData: Record<string, any>,
  brandId: number,
  attachments?: Array<{ filename: string; content: Buffer; contentType: string }>,
): Promise<boolean> => {

  // Load the email template
  const template = loadEmailTemplate(templateName);
  if (!template) {
    console.error(`Template ${templateName} not found`);
    return false;
  }

  // Process template with data
  const htmlBody = processTemplate(template, templateData);

  // Determine subject based on template
  let subject = '';
  switch (templateName) {
    case 'invite_email':
      subject = `You've been invited to join ${templateData.artist || 'the team'}!`;
      break;
    case 'artist_update_email':
      subject = `${templateData.artist_name || 'Artist'} profile has been updated`;
      break;
    case 'reset_password_email':
      subject = 'Reset your password';
      break;
    case 'payment_notification_email':
      subject = `Payment made to ${templateData.artist || templateData.artistName}!`;
      break;
    case 'event_ticket_email':
      subject = `Here's your ticket to ${templateData.event_name}!`;
      break;
    case 'event_ticket_payment_link':
      subject = `Payment link for ${templateData.event_name}`;
      break;
    case 'event_ticket_canceled_email':
      subject = `Ticket to ${templateData.event_name} has been canceled.`;
      break;
    case 'event_ticket_refund_email':
      subject = `Your refund for ${templateData.event_name} is on the way.`;
      break;
    case 'payment_confirmed':
      subject = `Payment confirmed for ${templateData.event_name}!`;
      break;
    case 'donation_thank_you':
      subject = `Thank you for contributing to ${templateData.FUNDRAISER_TITLE}!`;
      break;
    case 'ticket_admin_notification':
      subject = templateData.IS_FREE
        ? `New registration for ${templateData.EVENT_TITLE}`
        : `New ticket order for ${templateData.EVENT_TITLE} completed.`;
      break;
    case 'donation_admin_notification':
      subject = `New Donation: ${templateData.FUNDRAISER_TITLE}`;
      break;
    case 'wristband_order_status':
      subject = templateData.STATUS_LABEL === 'Order Accepted'
        ? `Your wristband order is confirmed! 🎉 — Order #${templateData.ORDER_ID}`
        : templateData.STATUS_LABEL === 'Order Placed'
        ? `We received your wristband order — Order #${templateData.ORDER_ID}`
        : templateData.STATUS_LABEL === 'Order Rejected'
        ? `Your wristband order was rejected — Order #${templateData.ORDER_ID}`
        : templateData.STATUS_LABEL === 'Order Shipped'
        ? `Your wristband order has been shipped — Order #${templateData.ORDER_ID}`
        : templateData.STATUS_LABEL === 'Payment Received'
        ? `Payment received for your wristband order — Order #${templateData.ORDER_ID}`
        : `Update on your wristband order — Order #${templateData.ORDER_ID}`;
      break;
    case 'wristband_order_created':
      subject = `Your wristband order has been started — Order #${templateData.ORDER_ID}`;
      break;
    case 'wristband_order_saved':
      subject = `Your wristband order draft has been saved — Order #${templateData.ORDER_ID}`;
      break;
    case 'event_invite_email':
      subject = `You've been invited to manage ${templateData.event_title} as a ${templateData.role_label}`;
      break;
    case 'event_brand_collab_invite_email':
      subject = `${templateData.inviting_brand_name} invited your brand to collaborate on ${templateData.event_title}`;
      break;
    case 'addon_payment_receipt':
      subject = `We've got your payment for ${templateData.EVENT_TITLE} add-ons!`;
      break;
    case 'subscription_activated_email':
      subject = `Your ${templateData.PLAN_NAME} for ${templateData.OWN_BRAND_NAME} is now active`;
      break;
    case 'subscription_past_due_email':
      subject = `Action required: payment failed for your ${templateData.PLAN_NAME} subscription for ${templateData.OWN_BRAND_NAME}`;
      break;
    case 'subscription_downgraded_email':
      subject = `Your ${templateData.PLAN_NAME} subscription for ${templateData.OWN_BRAND_NAME} has ended`;
      break;
    case 'subscription_downgrade_scheduled_email':
      subject = `Your plan change to ${templateData.NEW_PLAN_NAME} for ${templateData.OWN_BRAND_NAME} is scheduled`;
      break;
    case 'subscription_plan_activated_email':
      subject = `Your plan for ${templateData.OWN_BRAND_NAME} has changed to ${templateData.NEW_PLAN_NAME}`;
      break;
    case 'subscription_cancelled_email':
      subject = `Your ${templateData.PLAN_NAME} subscription for ${templateData.OWN_BRAND_NAME} has been cancelled`;
      break;
    case 'subscription_plan_assigned_email':
      subject = `Your plan for ${templateData.OWN_BRAND_NAME} has been updated to ${templateData.NEW_PLAN_NAME}`;
      break;
    case 'subscription_renewal_email':
      subject = `Your ${templateData.PLAN_NAME} for ${templateData.OWN_BRAND_NAME} has been renewed`;
      break;
    case 'subscription_restored_email':
      subject = `Your ${templateData.PLAN_NAME} subscription for ${templateData.OWN_BRAND_NAME} has been restored`;
      break;
    case 'inventory_out_of_stock_email':
      subject = `Stock alert: ${templateData.PRODUCT_NAME} is out of stock at ${templateData.LOCATION_NAME}`;
      break;
    case 'webhook_error_email':
      subject = `Integration error: ${templateData.SOURCE} failed for ${templateData.BRAND_NAME}`;
      break;
    case 'dashboard_links_email':
      subject = 'Your sign-in links';
      break;
    default:
      subject = 'Notification';
  }

  // Normalize recipients to array
  const recipientList = Array.isArray(recipients) ? recipients : [recipients];

  try {
    // Fetch brand information to use brand name as "From" name
    const brand = await Brand.findByPk(brandId);
    const fromName = brand?.brand_name || 'Dashboard';
    const fromEmail = process.env.FROM_EMAIL;

    // Quote the display name if it contains special characters like parentheses
    const quotedFromName = /[()<>@,;:\\".\[\]]/.test(fromName) ? `"${fromName}"` : fromName;

    let allSucceeded = true;

    // Send to each recipient individually
    for (const email of recipientList) {
      try {
        const mailOptions: Record<string, any> = {
          from: `${quotedFromName} <${fromEmail}>`,
          to: email,
          subject,
          html: htmlBody,
        };
        if (attachments && attachments.length > 0) {
          mailOptions['attachments'] = attachments;
        }

        const result = await transporter.sendMail(mailOptions);
        console.log('Branded email sent successfully:', result.messageId);
      } catch (error) {
        console.error(`Branded email sending failed for ${email}:`, error);
        allSucceeded = false;
      }
    }

    // Log once with all recipients grouped
    await logEmailAttempt(recipientList, subject, htmlBody, allSucceeded, brandId);

    return allSucceeded;
  } catch (error) {
    console.error('Branded email sending failed:', error);

    // Log failed email attempt
    await logEmailAttempt(recipientList, subject, htmlBody, false, brandId);

    return false;
  }
};

// Send team invitation email
export const sendTeamInviteEmail = async (
  email: string,
  artistName: string,
  inviterName: string,
  inviteUrl: string,
  brandInfo: any
): Promise<boolean> => {
  const templateData = {
    artist: artistName,
    member_name: inviterName,
    url: inviteUrl,
    brand_color: brandInfo?.brand_color || '#1595e7',
    logo: brandInfo?.logo_url || ''
  };

  return await sendBrandedEmail(email, 'invite_email', templateData, brandInfo?.id || 1);
};

// Send artist update notification email to specific recipient(s)
export const sendArtistUpdateEmail = async (
  email: string,
  artistName: string,
  updaterName: string,
  changes: Array<{field: string, oldValue: string, newValue: string}>,
  dashboardUrl: string,
  brandInfo: any
): Promise<boolean> => {
  // Generate changed items HTML
  const changedItemsHtml = changes.map(change => {
    return `
      <table width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation">
        <tr>
          <td align="left" valign="top" style="padding: 10px 0;">
            <table border="0" cellpadding="0" cellspacing="0" role="presentation" width="100%">
              <tr>
                <td valign="top" align="left" style="width: 30%; padding-right: 10px;">
                  <div class="pc-font-alt" style="font-family: Arial, Helvetica, sans-serif; font-size: 14px; font-weight: bold; color: #333333;">
                    ${change.field}:
                  </div>
                </td>
                <td valign="top" align="left" style="width: 70%;">
                  <div class="pc-font-alt" style="font-family: Arial, Helvetica, sans-serif; font-size: 14px; color: #333333;">
                    <div style="color: #999999; text-decoration: line-through;">${change.oldValue || '(empty)'}</div>
                    <div style="color: #000000; font-weight: bold;">${change.newValue || '(empty)'}</div>
                  </div>
                </td>
              </tr>
            </table>
          </td>
        </tr>
      </table>
    `;
  }).join('');

  const templateData = {
    artist_name: artistName,
    member_name: updaterName,
    changed_items: changedItemsHtml,
    url: dashboardUrl,
    brand_color: brandInfo?.brand_color || '#1595e7',
    logo: brandInfo?.logo_url || ''
  };

  return await sendBrandedEmail(email, 'artist_update_email', templateData, brandInfo?.id || 1);
};

// Send artist update notifications to team members AND brand administrators
export const sendArtistUpdateNotifications = async (
  teamEmails: string[],
  artistName: string,
  updaterName: string,
  changes: Array<{field: string, oldValue: string, newValue: string}>,
  dashboardUrl: string,
  brandInfo: any
): Promise<boolean> => {
  try {
    // Get brand administrators
    const adminEmails = await getBrandAdministrators(brandInfo?.id || 1);

    // Combine team member emails and admin emails, removing duplicates
    const allRecipients = [...new Set([...teamEmails, ...adminEmails])];

    if (allRecipients.length === 0) {
      console.log('No recipients found for artist update notification');
      return false;
    }

    // Generate changed items HTML
    const changedItemsHtml = changes.map(change => {
      return `
        <table width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation">
          <tr>
            <td align="left" valign="top" style="padding: 10px 0;">
              <table border="0" cellpadding="0" cellspacing="0" role="presentation" width="100%">
                <tr>
                  <td valign="top" align="left" style="width: 30%; padding-right: 10px;">
                    <div class="pc-font-alt" style="font-family: Arial, Helvetica, sans-serif; font-size: 14px; font-weight: bold; color: #333333;">
                      ${change.field}:
                    </div>
                  </td>
                  <td valign="top" align="left" style="width: 70%;">
                    <div class="pc-font-alt" style="font-family: Arial, Helvetica, sans-serif; font-size: 14px; color: #333333;">
                      <div style="color: #999999; text-decoration: line-through;">${change.oldValue || '(empty)'}</div>
                      <div style="color: #000000; font-weight: bold;">${change.newValue || '(empty)'}</div>
                    </div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
        </table>
      `;
    }).join('');

    const templateData = {
      artist_name: artistName,
      member_name: updaterName,
      changed_items: changedItemsHtml,
      url: dashboardUrl,
      brand_color: brandInfo?.brand_color || '#1595e7',
      logo: brandInfo?.logo_url || ''
    };

    // sendBrandedEmail handles the loop + grouped logging internally
    return await sendBrandedEmail(allRecipients, 'artist_update_email', templateData, brandInfo?.id || 1);
  } catch (error) {
    console.error('Error sending artist update notifications:', error);
    return false;
  }
};

// Send payment method update notification to team members AND brand administrators
export const sendPaymentMethodNotification = async (
  teamRecipients: string[],
  artistName: string,
  paymentMethodData: {
    type: string;
    account_name: string;
    account_number_or_email: string;
  },
  updaterName: string,
  brand: any,
  artistId: number
): Promise<boolean> => {
  try {
    // Get brand administrators
    const adminEmails = await getBrandAdministrators(brand?.id || 1);
    
    // Combine team member emails and admin emails, removing duplicates
    const allRecipients = [...new Set([...teamRecipients, ...adminEmails])];
    
    if (allRecipients.length === 0) {
      console.log('No recipients found for payment method notification');
      return false;
    }

    const templatePath = path.join(__dirname, '../assets/templates/add_payment_method_email.html');
    let template = fs.readFileSync(templatePath, 'utf8');

    // Replace template variables
    template = template.replace(/%LOGO%/g, brand?.logo_url || '');
    template = template.replace(/%ARTIST_NAME%/g, artistName);
    template = template.replace(/%BANK_NAME%/g, paymentMethodData.type);
    template = template.replace(/%ACCOUNT_NAME%/g, paymentMethodData.account_name);
    template = template.replace(/%ACCOUNT_NUMBER%/g, paymentMethodData.account_number_or_email);
    template = template.replace(/%MEMBER_NAME%/g, updaterName);
    template = template.replace(/%BRAND%/g, brand?.name || 'Your Label');
    template = template.replace(/%BRAND_COLOR%/g, brand?.brand_color || '#1595e7');
    template = template.replace(/%LINK%/g, `${await getBrandFrontendUrl(brand?.id || 1)}/artist?select=${artistId}&redirect=/financial`);

    const subject = `A new payment method has been added to ${artistName}`;
    return await sendEmail(allRecipients, subject, template, brand?.id || 1);
  } catch (error) {
    console.error('Error sending payment method notification:', error);
    return false;
  }
};

// Send payout point update notification
export const sendPayoutPointNotification = async (
  recipients: string[],
  artistName: string,
  newPayoutPoint: number,
  updaterName: string,
  brand: any,
  artistId: number
): Promise<boolean> => {
  try {
    const templatePath = path.join(__dirname, '../assets/templates/artist_update_payout_point.html');
    let template = fs.readFileSync(templatePath, 'utf8');

    // Replace template variables
    template = template.replace(/%LOGO%/g, brand?.logo_url || '');
    template = template.replace(/%ARTIST_NAME%/g, artistName);
    template = template.replace(/%PAYOUT_POINT%/g, `₱ ${newPayoutPoint.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
    template = template.replace(/%BRAND_NAME%/g, brand?.name || 'Your Label');
    template = template.replace(/%BRAND_COLOR%/g, brand?.brand_color || '#1595e7');
    template = template.replace(/%MEMBER_NAME%/g, updaterName);
    template = template.replace(/%URL%/g, `${await getBrandFrontendUrl(brand?.id || 1)}/artist?select=${artistId}&redirect=/financial`);

    const subject = `Payout point for ${artistName} updated.`;
    return await sendEmail(recipients, subject, template, brand?.id || 1);
  } catch (error) {
    console.error('Error sending payout point notification:', error);
    return false;
  }
};

// Helper function to format currency with thousands separator and 2 decimal places
const formatCurrency = (value: string | number): string => {
  const numValue = typeof value === 'string' ? parseFloat(value) : value;
  if (isNaN(numValue)) return '0.00';
  return numValue.toLocaleString('en-US', { 
    minimumFractionDigits: 2, 
    maximumFractionDigits: 2 
  });
};

// Send earnings notification (matching PHP logic)
export const sendEarningsNotification = async (
  recipients: string[],
  artistName: string,
  releaseTitle: string,
  earningDescription: string,
  earningAmount: string,
  recuperatedExpense: string,
  recuperableBalance: string,
  royaltyAmount: string | null,
  brandName: string,
  brandColor: string,
  brandLogo: string,
  dashboardUrl: string,
  brandId: number,
  needsPaymentMethod: boolean = false,
  paymentScreenUrl: string = ''
): Promise<boolean> => {
  try {
    const templatePath = path.join(__dirname, '../assets/templates/earning_notification.html');
    let template = fs.readFileSync(templatePath, 'utf8');

    // Format all monetary values with thousands separator and 2 decimal places
    const formattedEarningAmount = formatCurrency(earningAmount);
    const formattedRecuperatedExpense = formatCurrency(recuperatedExpense);
    const formattedRecuperableBalance = formatCurrency(recuperableBalance);
    const formattedRoyalty = royaltyAmount ? formatCurrency(royaltyAmount) : '(Not applied)';

    // Create payment method note if needed
    const paymentMethodNote = needsPaymentMethod && paymentScreenUrl
      ? `<div class="pc-font-alt" style="line-height: 21px; letter-spacing: -0.2px; font-family: Arial, Helvetica, sans-serif; font-size: 14px; font-weight: normal; font-variant-ligatures: normal; color: #31708f; text-align: left; text-align-last: left; background-color: #d9edf7; padding: 15px; margin: 10px 0; border-left: 4px solid #5bc0de;">
          <div><span style="font-weight: 700;">ℹ️ Payment Method Required</span></div>
          <div style="margin-top: 5px;"><span>You haven't set up a payment method yet. To receive payments, please <a href="${paymentScreenUrl}" style="color: #31708f; text-decoration: underline;">add your payment details here</a>.</span></div>
        </div>`
      : '';

    // Replace template variables (matching PHP logic)
    template = template.replace(/%LOGO%/g, brandLogo);
    template = template.replace(/%ARTIST_NAME%/g, artistName);
    template = template.replace(/%RELEASE_TITLE%/g, releaseTitle);
    template = template.replace(/%EARNING_DESC%/g, earningDescription);
    template = template.replace(/%EARNING_AMOUNT%/g, formattedEarningAmount);
    template = template.replace(/%RECUPERATED_EXPENSE%/g, formattedRecuperatedExpense);
    template = template.replace(/%RECUPERABLE_BALANCE%/g, formattedRecuperableBalance);
    template = template.replace(/%ROYALTY%/g, formattedRoyalty);
    template = template.replace(/%BRAND_NAME%/g, brandName);
    template = template.replace(/%BRAND_COLOR%/g, brandColor);
    template = template.replace(/%URL%/g, dashboardUrl);
    template = template.replace(/%PAYMENT_METHOD_NOTE%/g, paymentMethodNote);

    const subject = `New earnings posted for ${artistName} - ${releaseTitle}`;
    return await sendEmail(recipients, subject, template, brandId);
  } catch (error) {
    console.error('Error sending earnings notification:', error);
    return false;
  }
};

// Send admin notification when a parent label posts an earning for a sublabel
export const sendEarningAdminNotification = async (
  recipients: string[],
  releaseTitle: string,
  earningType: string,
  earningAmount: number,
  postedByBrandName: string,
  sublabelBrandName: string,
  brandColor: string,
  dashboardUrl: string,
  brandId: number
): Promise<boolean> => {
  const formattedAmount = formatCurrency(earningAmount);
  const subject = `New earnings posted for ${releaseTitle} by ${postedByBrandName}`;
  const body = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e5e7eb; border-radius: 8px; overflow: hidden;">
      <div style="background-color: ${brandColor || '#667eea'}; padding: 20px 24px;">
        <h2 style="color: #ffffff; margin: 0; font-size: 18px;">${sublabelBrandName}</h2>
      </div>
      <div style="padding: 24px;">
        <p style="color: #374151; font-size: 15px; margin-top: 0;">Hello,</p>
        <p style="color: #374151; font-size: 15px;">
          <strong>${postedByBrandName}</strong> has posted new earnings for your label:
        </p>
        <table style="width: 100%; border-collapse: collapse; margin: 16px 0;">
          <tr>
            <td style="padding: 8px 12px; background: #f9fafb; border: 1px solid #e5e7eb; font-weight: 600; color: #374151;">Release</td>
            <td style="padding: 8px 12px; border: 1px solid #e5e7eb; color: #374151;">${releaseTitle}</td>
          </tr>
          <tr>
            <td style="padding: 8px 12px; background: #f9fafb; border: 1px solid #e5e7eb; font-weight: 600; color: #374151;">Earning Type</td>
            <td style="padding: 8px 12px; border: 1px solid #e5e7eb; color: #374151;">${earningType}</td>
          </tr>
          <tr>
            <td style="padding: 8px 12px; background: #f9fafb; border: 1px solid #e5e7eb; font-weight: 600; color: #374151;">Amount</td>
            <td style="padding: 8px 12px; border: 1px solid #e5e7eb; color: #374151; font-weight: 700;">₱${formattedAmount}</td>
          </tr>
          <tr>
            <td style="padding: 8px 12px; background: #f9fafb; border: 1px solid #e5e7eb; font-weight: 600; color: #374151;">Posted By</td>
            <td style="padding: 8px 12px; border: 1px solid #e5e7eb; color: #374151;">${postedByBrandName}</td>
          </tr>
        </table>
        <p style="color: #6b7280; font-size: 14px;">
          You can view this earning in your dashboard:
          <a href="${dashboardUrl}" style="color: ${brandColor || '#667eea'};">${dashboardUrl}</a>
        </p>
        <p style="color: #9ca3af; font-size: 12px; margin-top: 24px;">
          This is an automated notification. Please do not reply to this email.
        </p>
      </div>
    </div>
  `;
  return await sendEmail(recipients, subject, body, brandId);
};

// Send login success notification (matching PHP logic)
export const sendLoginNotification = async (
  userEmail: string,
  firstName: string,
  remoteIp: string,
  proxyIp: string,
  brandId: number
): Promise<boolean> => {
  const subject = 'Successful login to your account.';
  
  // Using simple HTML template matching PHP logic
  const body = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h3>Hi ${firstName}!</h3>
      <p>We've detected a successful login from your account just now.</p>
      <p>If this was you, you can safely ignore this notification.</p>
      <p>If you didn't log in to your account, please notify your administrator or reply to this email.</p>
      <br>
      <p><strong>Remote login IP:</strong> ${remoteIp}</p>
      <p><strong>Proxy login IP:</strong> ${proxyIp}</p>
      <br>
      <p style="color: #666; font-size: 12px;">
        This is an automated message. Please do not reply to this email.
      </p>
    </div>
  `;

  return await sendEmail([userEmail], subject, body, brandId);
};

// Send admin failed login alert (matching PHP logic)
export const sendAdminFailedLoginAlert = async (
  username: string,
  remoteIp: string,
  proxyIp: string,
  brandId: number
): Promise<boolean> => {
  const subject = 'WARNING: Too many failed logins detected.';
  
  // Match exact PHP email format
  const body = `We've detected multiple login failures for user <b>${username}</b>.<br>Remote login IP: ${remoteIp}<br>Proxy login IP: ${proxyIp}<br><br>`;

  const adminEmail = process.env.ADMIN_EMAIL;
  if (!adminEmail) {
    console.log('No admin email configured for failed login alerts, skipping email');
    return false;
  }
  return await sendEmail([adminEmail], subject, body, brandId);
};

// Send payment notification email (matching PHP logic)
export const sendPaymentNotification = async (
  recipients: string[],
  artistName: string,
  payment: {
    amount: number;
    description?: string;
    payment_processing_fee?: number;
    paid_thru_type?: string;
    paid_thru_account_name?: string;
    paid_thru_account_number?: string;
    paymentMethod?: {
      type: string;
      account_name: string;
      account_number_or_email: string;
    } | null;
  },
  brand: {
    name?: string;
    brand_color?: string;
    logo_url?: string;
    id: number;
  },
  dashboardUrl?: string
): Promise<boolean> => {
  try {
    const templatePath = path.join(__dirname, '../assets/templates/payment_notification_email.html');
    let template = fs.readFileSync(templatePath, 'utf8');

    // Calculate net amount (matching PHP logic)
    const processingFee = payment.payment_processing_fee || 0;
    const netAmount = payment.amount - processingFee;

    // Format payment method as "Bank name - Account name - Account number" (matching PHP logic)
    // Prioritize PaymentMethod data over legacy paid_thru_* fields
    let formattedMethod = 'Non-cash / adjustment';
    
    if (payment.paymentMethod) {
      // Use PaymentMethod data (preferred for new payments)
      const { type, account_name, account_number_or_email } = payment.paymentMethod;
      if (type && account_name && account_number_or_email) {
        formattedMethod = `${type} - ${account_name} - ${account_number_or_email}`;
      } else if (type && account_name) {
        formattedMethod = `${type} - ${account_name}`;
      } else if (type) {
        formattedMethod = type;
      }
    } else {
      // Fall back to legacy paid_thru_* fields (for backward compatibility)
      if (payment.paid_thru_type && payment.paid_thru_account_name && payment.paid_thru_account_number) {
        formattedMethod = `${payment.paid_thru_type} - ${payment.paid_thru_account_name} - ${payment.paid_thru_account_number}`;
      } else if (payment.paid_thru_type && payment.paid_thru_account_name) {
        formattedMethod = `${payment.paid_thru_type} - ${payment.paid_thru_account_name}`;
      } else if (payment.paid_thru_type) {
        formattedMethod = payment.paid_thru_type;
      }
    }

    // Replace template variables (matching PHP __generatePaymentEmailFromTemplate logic)
    template = template.replace(/%LOGO%/g, brand.logo_url || '');
    template = template.replace(/%BRAND_NAME%/g, brand.name || '');
    template = template.replace(/%BRAND_COLOR%/g, brand.brand_color || '#1595e7');
    template = template.replace(/%ARTIST%/g, artistName);
    template = template.replace(/%AMOUNT%/g, `₱ ${payment.amount.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
    template = template.replace(/%PROCESSING_FEE%/g, `₱ ${processingFee.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
    template = template.replace(/%NET_AMOUNT%/g, `₱ ${netAmount.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
    template = template.replace(/%DESCRIPTION%/g, payment.description || '');
    template = template.replace(/%METHOD%/g, formattedMethod);
    
    // Set dashboard URL (matching PHP logic)
    if (!dashboardUrl) {
      dashboardUrl = `${await getBrandFrontendUrl(brand.id)}/financial#payments`;
    }
    template = template.replace(/%URL%/g, dashboardUrl);

    // Subject matches PHP logic exactly
    const subject = `Payment made to ${artistName}!`;

    return await sendEmail(recipients, subject, template, brand.id);
  } catch (error) {
    console.error('Error sending payment notification:', error);
    return false;
  }
};

// Send payment failed notification to brand admins
export const sendPaymentFailedAdminNotification = async (
  brandId: number,
  recipientName: string,
  payment: {
    amount: number;
    description?: string;
    reference_number?: string;
  }
): Promise<boolean> => {
  try {
    const recipients = await getBrandAdministrators(brandId);

    if (recipients.length === 0) {
      console.log('No administrators found for brand, skipping payment failed notification');
      return false;
    }

    const brand = await Brand.findByPk(brandId);
    const brandName = brand?.brand_name || 'Your Label';

    const subject = `A payment to ${recipientName} has failed`;
    const body = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
        <h3>Payment Failed</h3>
        <p>A payment transfer to <strong>${recipientName}</strong> has failed.</p>
        <p><strong>Details:</strong></p>
        <ul>
          <li>Amount: ₱${payment.amount.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</li>
          ${payment.description ? `<li>Description: ${payment.description}</li>` : ''}
          ${payment.reference_number ? `<li>Reference: ${payment.reference_number}</li>` : ''}
        </ul>
        <p>Please log in to your dashboard to review and retry the payment.</p>
        <p style="color: #666; font-size: 12px;">This is an automated message from ${brandName}.</p>
      </div>
    `;

    return await sendEmail(recipients, subject, body, brandId);
  } catch (error) {
    console.error('Error sending payment failed admin notification:', error);
    return false;
  }
};

export const sendPaymentSucceededAdminNotification = async (
  brandId: number,
  recipientName: string,
  payment: {
    amount: number;
    description?: string;
    reference_number?: string;
  }
): Promise<boolean> => {
  try {
    const recipients = await getBrandAdministrators(brandId);

    if (recipients.length === 0) {
      console.log('No administrators found for brand, skipping payment succeeded notification');
      return false;
    }

    const brand = await Brand.findByPk(brandId);
    const brandName = brand?.brand_name || 'Your Label';

    const subject = `Payment to ${recipientName} was successful`;
    const body = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
        <h3>Payment Successful</h3>
        <p>A payment transfer to <strong>${recipientName}</strong> has been successfully processed.</p>
        <p><strong>Details:</strong></p>
        <ul>
          <li>Amount: ₱${payment.amount.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</li>
          ${payment.description ? `<li>Description: ${payment.description}</li>` : ''}
          ${payment.reference_number ? `<li>Reference: ${payment.reference_number}</li>` : ''}
        </ul>
        <p style="color: #666; font-size: 12px;">This is an automated message from ${brandName}.</p>
      </div>
    `;

    return await sendEmail(recipients, subject, body, brandId);
  } catch (error) {
    console.error('Error sending payment succeeded admin notification:', error);
    return false;
  }
};

// Send sublabel payment notification email to sublabel admins
export const sendSublabelPaymentNotification = async (
  sublabelBrandId: number,
  sublabelName: string,
  payment: {
    amount: number;
    description?: string;
    payment_processing_fee?: number;
    paid_thru_type?: string;
    paid_thru_account_name?: string;
    paid_thru_account_number?: string;
    paymentMethod?: {
      type: string;
      account_name: string;
      account_number_or_email: string;
    } | null;
  },
  parentBrand: {
    name?: string;
    brand_color?: string;
    logo_url?: string;
    id: number;
  }
): Promise<boolean> => {
  try {
    // Get sublabel administrators
    const recipients = await getBrandAdministrators(sublabelBrandId);
    
    if (recipients.length === 0) {
      console.log('No administrators found for sublabel, skipping payment notification');
      return false;
    }

    // Use the same template as artist payments
    const templatePath = path.join(__dirname, '../assets/templates/payment_notification_email.html');
    let template = fs.readFileSync(templatePath, 'utf8');

    // Calculate net amount
    const processingFee = payment.payment_processing_fee || 0;
    const netAmount = payment.amount - processingFee;

    // Format payment method as "Bank name - Account name - Account number"
    let formattedMethod = 'Non-cash / adjustment';
    
    if (payment.paymentMethod) {
      const { type, account_name, account_number_or_email } = payment.paymentMethod;
      if (type && account_name && account_number_or_email) {
        formattedMethod = `${type} - ${account_name} - ${account_number_or_email}`;
      } else if (type && account_name) {
        formattedMethod = `${type} - ${account_name}`;
      } else if (type) {
        formattedMethod = type;
      }
    } else {
      if (payment.paid_thru_type && payment.paid_thru_account_name && payment.paid_thru_account_number) {
        formattedMethod = `${payment.paid_thru_type} - ${payment.paid_thru_account_name} - ${payment.paid_thru_account_number}`;
      } else if (payment.paid_thru_type && payment.paid_thru_account_name) {
        formattedMethod = `${payment.paid_thru_type} - ${payment.paid_thru_account_name}`;
      } else if (payment.paid_thru_type) {
        formattedMethod = payment.paid_thru_type;
      }
    }

    // Get sublabel's frontend URL for the dashboard link (labels earnings page)
    const dashboardUrl = `${await getBrandFrontendUrl(sublabelBrandId)}/labels/earnings`;

    // Replace template variables - using sublabel name instead of artist name
    template = template.replace(/%LOGO%/g, parentBrand.logo_url || '');
    template = template.replace(/%BRAND_NAME%/g, parentBrand.name || '');
    template = template.replace(/%BRAND_COLOR%/g, parentBrand.brand_color || '#1595e7');
    template = template.replace(/%ARTIST%/g, sublabelName); // Sublabel name in place of artist
    template = template.replace(/%AMOUNT%/g, `₱ ${payment.amount.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
    template = template.replace(/%PROCESSING_FEE%/g, `₱ ${processingFee.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
    template = template.replace(/%NET_AMOUNT%/g, `₱ ${netAmount.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
    template = template.replace(/%DESCRIPTION%/g, payment.description || '');
    template = template.replace(/%METHOD%/g, formattedMethod);
    template = template.replace(/%URL%/g, dashboardUrl);

    const subject = `Payment made to ${sublabelName}!`;

    return await sendEmail(recipients, subject, template, sublabelBrandId);
  } catch (error) {
    console.error('Error sending sublabel payment notification:', error);
    return false;
  }
};

// Send release submission notification to admins
export const sendReleaseSubmissionNotification = async (
  releaseData: {
    id: number;
    title: string;
    catalog_no: string;
    release_date: string;
    track_count: number;
  },
  artistName: string,
  brandId: number
): Promise<boolean> => {
  try {
    // Fetch brand information
    const brand = await Brand.findByPk(brandId);
    if (!brand) {
      console.error('Brand not found for release submission notification');
      return false;
    }

    // Build list of brand IDs to notify: the release's brand and its parent (if any)
    const brandIds: number[] = [brandId];
    if ((brand as any)?.parent_brand) {
      brandIds.push((brand as any).parent_brand);
    }

    // Load email template once
    const templatePath = path.join(__dirname, '../assets/templates/release_submission_notification.html');
    const templateSource = fs.readFileSync(templatePath, 'utf8');

    // Format release date once
    const formattedDate = new Date(releaseData.release_date).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    });

    const subject = `New Release Submitted: ${releaseData.title}`;
    let anySent = false;

    // Send a separate email per brand so the "Review Release" link uses each recipient's domain
    for (const bid of brandIds) {
      const adminUsers = await User.findAll({
        where: { brand_id: bid, is_admin: true },
        attributes: ['email_address']
      });
      const emails = [...new Set(adminUsers.filter(u => u.email_address).map(u => u.email_address))];
      if (emails.length === 0) continue;

      const recipientBrand = bid === brandId ? brand : await Brand.findByPk(bid);
      if (!recipientBrand) continue;

      const brandUrl = await getBrandFrontendUrl(bid);
      const releaseUrl = `${brandUrl}/music/releases/edit/${releaseData.id}`;

      let template = templateSource
        .replace(/%BRAND_NAME%/g, brand.brand_name || 'Dashboard')
        .replace(/%BRAND_COLOR%/g, brand.brand_color || '#1595e7')
        .replace(/%LOGO%/g, brand.logo_url || '')
        .replace(/%ARTIST_NAME%/g, artistName)
        .replace(/%RELEASE_TITLE%/g, releaseData.title)
        .replace(/%CATALOG_NO%/g, releaseData.catalog_no)
        .replace(/%RELEASE_DATE%/g, formattedDate)
        .replace(/%TRACK_COUNT%/g, releaseData.track_count.toString())
        .replace(/%DASHBOARD_URL%/g, releaseUrl);

      const sent = await sendEmail(emails, subject, template, brand.id);
      if (sent) anySent = true;
    }

    if (!anySent) {
      console.log('No administrators found for brand, skipping release submission notification');
    }

    return anySent;
  } catch (error) {
    console.error('Error sending release submission notification:', error);
    return false;
  }
};

// Send release pending notification to artist team members
// This is sent when a release status changes to "Pending" (submitted for distribution)
export const sendReleasePendingNotification = async (
  releaseData: {
    id: number;
    title: string;
    catalog_no: string;
    release_date: string;
    track_count: number;
  },
  artistName: string,
  teamEmails: string[],
  brandId: number
): Promise<boolean> => {
  try {
    if (teamEmails.length === 0) {
      console.log('No team members found for release pending notification');
      return false;
    }

    // Fetch brand information
    const brand = await Brand.findByPk(brandId);
    if (!brand) {
      console.error('Brand not found for release pending notification');
      return false;
    }

    // Get brand frontend URL for release link
    const frontendUrl = await getBrandFrontendUrl(brandId);
    const releaseUrl = `${frontendUrl}/music/releases/edit/${releaseData.id}`;
    const tasksUrl = `${frontendUrl}/music/releases/edit/${releaseData.id}?tab=planning`;

    // Load email template
    const templatePath = path.join(__dirname, '../assets/templates/release_pending_notification.html');
    let template = fs.readFileSync(templatePath, 'utf8');

    // Format release date
    const formattedDate = new Date(releaseData.release_date).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    });

    // Replace placeholders
    template = template
      .replace(/%BRAND_NAME%/g, brand.brand_name || 'Dashboard')
      .replace(/%BRAND_COLOR%/g, brand.brand_color || '#1595e7')
      .replace(/%LOGO%/g, brand.logo_url || '')
      .replace(/%ARTIST_NAME%/g, artistName)
      .replace(/%RELEASE_TITLE%/g, releaseData.title)
      .replace(/%CATALOG_NO%/g, releaseData.catalog_no)
      .replace(/%RELEASE_DATE%/g, formattedDate)
      .replace(/%TRACK_COUNT%/g, releaseData.track_count.toString())
      .replace(/%RELEASE_URL%/g, releaseUrl)
      .replace(/%TASKS_URL%/g, tasksUrl);

    const subject = `🚀 Your release "${releaseData.title}" is on its way!`;

    return await sendEmail(teamEmails, subject, template, brand.id);
  } catch (error) {
    console.error('Error sending release pending notification:', error);
    return false;
  }
};

// Send artist registration notification to brand admins
export const sendArtistRegistrationNotification = async (
  artistName: string,
  submitterEmail: string,
  brandId: number,
  artistId: number
): Promise<boolean> => {
  try {
    const adminEmails = await getBrandAdministrators(brandId);

    if (adminEmails.length === 0) {
      console.log('No administrators found for brand, skipping artist registration notification');
      return false;
    }

    const brand = await Brand.findByPk(brandId);
    if (!brand) {
      console.error('Brand not found for artist registration notification');
      return false;
    }

    const baseUrl = await getBrandFrontendUrl(brandId);
    const artistUrl = `${baseUrl}/artist?select=${artistId}`;

    const templatePath = path.join(__dirname, '../assets/templates/artist_registration_notification.html');
    let template = fs.readFileSync(templatePath, 'utf8');

    template = template
      .replace(/%BRAND_NAME%/g, brand.brand_name || 'Dashboard')
      .replace(/%BRAND_COLOR%/g, brand.brand_color || '#1595e7')
      .replace(/%LOGO%/g, brand.logo_url || '')
      .replace(/%ARTIST_NAME%/g, artistName)
      .replace(/%SUBMITTER_EMAIL%/g, submitterEmail)
      .replace(/%DASHBOARD_URL%/g, artistUrl);

    const subject = `New Artist Registration: ${artistName}`;

    return await sendEmail(adminEmails, subject, template, brand.id);
  } catch (error) {
    console.error('Error sending artist registration notification:', error);
    return false;
  }
};

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Sent from spindly.app's sign-in page. "Sign in" uses the one-time link; the address is the permanent login page. */
export const sendDashboardLinksEmail = async (
  email: string,
  dashboards: Array<{ brandName: string; loginUrl: string; signInUrl: string }>
): Promise<boolean> => {
  const spindlyBrandId = parseInt(process.env.SPINDLY_BRAND_ID || '0', 10);
  if (!spindlyBrandId) {
    console.error('SPINDLY_BRAND_ID not configured — dashboard links email cannot be sent');
    return false;
  }

  const font = "font-family: 'DM Sans', Arial, Helvetica, sans-serif;";
  const rows = dashboards.map(({ brandName, loginUrl, signInUrl }) => {
    const url = escapeHtml(loginUrl);
    return `
    <tr>
      <td style="padding-bottom: 12px;">
        <table width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation" style="background-color: #0C1F1D; border: 1px solid #2B3B39; border-radius: 12px; border-collapse: separate;" bgcolor="#0C1F1D">
          <tr>
            <td style="padding: 18px 12px 18px 18px;">
              <div style="${font} font-size: 16px; line-height: 22px; font-weight: 700; color: #ffffff; word-break: break-word;">${escapeHtml(brandName)}</div>
              <a href="${url}" style="${font} font-size: 13px; line-height: 20px; color: #4DBDB6; text-decoration: none; word-break: break-all;">${escapeHtml(new URL(loginUrl).host)}</a>
            </td>
            <td width="100" align="right" style="padding: 18px 18px 18px 0;">
              <table border="0" cellpadding="0" cellspacing="0" role="presentation">
                <tr>
                  <td align="center" style="background-color: #017A72; border-radius: 8px;" bgcolor="#017A72">
                    <a href="${escapeHtml(signInUrl)}" style="display: inline-block; padding: 10px 16px; ${font} font-size: 14px; line-height: 20px; font-weight: 700; color: #ffffff; text-decoration: none; white-space: nowrap;">Sign in</a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
        </table>
      </td>
    </tr>`;
  }).join('');

  // The logo must load from a public address, so there is no localhost default here
  const siteUrl = (process.env.SPINDLY_APP_URL || 'https://spindly.app').replace(/\/$/, '');

  return sendBrandedEmail(email, 'dashboard_links_email', { DASHBOARD_ROWS: rows, SITE_URL: siteUrl }, spindlyBrandId);
};

export const sendWristbandOrderStatusEmail = async (
  order: any,
  status: 'placed' | 'confirmed' | 'rejected' | 'shipped' | 'paid',
  ctaUrl: string,
  trackingUrl?: string | null,
  rejectionReason?: string | null
): Promise<void> => {
  try {
    let recipients: string[];
    let brandId: number;
    let pricePerTen: number;
    let eventRow: string;

    if (order.is_public) {
      if (!order.customer_email) return;
      recipients = [order.customer_email];
      brandId = parseInt(process.env.TICKETING_PARENT_BRAND_ID ?? '0');
      pricePerTen = 45;
      eventRow = '';
    } else {
      const event = order.event;
      const orgBrand = await Brand.findByPk(event.brand_id, { attributes: ['id', 'parent_brand'] });
      if (!orgBrand) return;
      brandId = orgBrand.parent_brand ?? orgBrand.id;
      recipients = await getBrandAdministrators(event.brand_id);
      pricePerTen = 35;
      eventRow = `<tr>
        <td class="detail-label" style="font-size: 14px; color: #666666; padding: 8px 0; width: 40%;">Event</td>
        <td class="detail-value" style="font-size: 15px; color: #333333; padding: 8px 0; font-weight: 600;">${escapeHtml(event.title)}</td>
      </tr>`;
    }

    if (!recipients.length || !brandId) return;

    const brand = await Brand.findByPk(brandId);
    if (!brand) return;

    const brandLogoHtml = brand.logo_url
      ? `<img src="${escapeHtml(brand.logo_url)}" alt="${escapeHtml(brand.brand_name)}" width="105" style="width: auto; height: auto; max-width: 105px; max-height: 42px;" />`
      : `<div style="font-size: 24px; font-weight: bold; color: #ffffff;">${escapeHtml(brand.brand_name)}</div>`;

    const items = (order.items ?? []) as any[];
    const itemsRows = items
      .filter((i: any) => i.quantity > 0)
      .map((i: any) => {
        const price = ((i.quantity / 10) * pricePerTen).toFixed(2);
        return `<tr style="border-top: 1px solid #e5e5e5;">
          <td style="font-size: 14px; color: #333333; padding: 8px 12px;">${escapeHtml(i.color?.label ?? '—')}</td>
          <td style="font-size: 14px; color: #333333; padding: 8px 12px; text-align: right;">${escapeHtml(i.quantity)}</td>
          <td style="font-size: 14px; color: #333333; padding: 8px 12px; text-align: right;">₱${escapeHtml(price)}</td>
        </tr>`;
      })
      .join('');
    const totalQty = items.reduce((s: number, i: any) => s + i.quantity, 0);
    const shippingFee = order.shipping_fee != null ? parseFloat(String(order.shipping_fee)) : 0;
    const discount = order.discount != null ? parseFloat(String(order.discount)) : 0;
    const shippingRow = shippingFee > 0
      ? `<tr style="border-top: 1px solid #e5e5e5;">
          <td style="font-size: 14px; color: #666666; padding: 8px 12px;">Shipping fee</td>
          <td style="font-size: 14px; color: #666666; padding: 8px 12px; text-align: right;">—</td>
          <td style="font-size: 14px; color: #666666; padding: 8px 12px; text-align: right;">₱${shippingFee.toFixed(2)}</td>
        </tr>` : '';
    const discountRow = discount > 0
      ? `<tr style="border-top: 1px solid #e5e5e5;">
          <td style="font-size: 14px; color: #666666; padding: 8px 12px;">Discount</td>
          <td style="font-size: 14px; color: #666666; padding: 8px 12px; text-align: right;">—</td>
          <td style="font-size: 14px; color: #16a34a; padding: 8px 12px; text-align: right;">−₱${discount.toFixed(2)}</td>
        </tr>` : '';
    const totalPrice = Math.max(0, (totalQty / 10) * pricePerTen + shippingFee - discount).toFixed(2);

    const statusMap: Record<string, { label: string; color: string; message: string; ctaLabel: string }> = {
      placed:    { label: 'Order Placed',     color: '#2563eb', message: `We've received your wristband order. Our team will review it and confirm shortly.`,                                                                                                                        ctaLabel: 'View Order'    },
      confirmed: { label: 'Order Accepted',   color: '#16a34a', message: order.is_public ? `Your wristband order has been accepted! You can now proceed to pay for it.` : `Your wristband order for <strong>${escapeHtml(order.event?.title)}</strong> has been accepted. You can now proceed to pay for it.`, ctaLabel: 'Pay for Order' },
      rejected:  { label: 'Order Rejected',   color: '#dc2626', message: order.is_public ? `Your wristband order has been rejected. Please review your order, make any necessary changes, and re-submit.` : `Your wristband order for <strong>${escapeHtml(order.event?.title)}</strong> has been rejected. Please review the order, make any necessary changes, and re-submit.`,                ctaLabel: 'Review Order'  },
      shipped:   { label: 'Order Shipped',    color: '#2563eb', message: (order.is_public ? `Your wristband order has been shipped and is on its way to you.` : `Your wristband order for <strong>${escapeHtml(order.event?.title)}</strong> has been shipped and is on its way to you.`) + (trackingUrl ? ` <a href="${escapeHtml(trackingUrl)}" style="color:#2563eb">Track your shipment</a>` : ''), ctaLabel: 'View Order'    },
      paid:      { label: 'Payment Received', color: '#16a34a', message: `We've received your payment for this order. Your wristbands will be shipped soon!`,                                                                                                                       ctaLabel: 'View Order'    },
    };
    const s = statusMap[status];

    const rejectionReasonBlock = (status === 'rejected' && rejectionReason)
      ? `<table width="100%" border="0" cellspacing="0" cellpadding="0" style="margin-bottom: 20px;">
          <tr>
            <td style="background-color: #fef2f2; border: 1px solid #fecaca; border-left: 4px solid #dc2626; border-radius: 6px; padding: 14px 16px;">
              <div style="font-size: 11px; font-weight: 700; color: #dc2626; text-transform: uppercase; letter-spacing: 0.08em; margin-bottom: 6px;">Reason for rejection</div>
              <div style="font-size: 14px; color: #7f1d1d; line-height: 1.5;">${escapeHtml(rejectionReason)}</div>
            </td>
          </tr>
        </table>`
      : '';

    await sendBrandedEmail(recipients, 'wristband_order_status', {
      BRAND_NAME: brand.brand_name,
      BRAND_LOGO_HTML: brandLogoHtml,
      BRAND_COLOR: brand.brand_color || '#333333',
      STATUS_LABEL: s.label,
      STATUS_COLOR: s.color,
      STATUS_MESSAGE: s.message,
      ORDER_ID: escapeHtml(order.id),
      EVENT_ROW: eventRow,
      ITEMS_ROWS: itemsRows + shippingRow + discountRow,
      TOTAL_QTY: String(totalQty),
      TOTAL_PRICE: totalPrice,
      CTA_URL: ctaUrl,
      CTA_LABEL: s.ctaLabel,
      REJECTION_REASON_BLOCK: rejectionReasonBlock,
    }, brand.id);
  } catch (err) {
    console.error('sendWristbandOrderStatusEmail error:', err);
  }
};

export const sendAddOnPaymentNotification = async (
  payment: any,
  event: any,
  initiatorUser: any,
  orders: any[]
): Promise<void> => {
  try {
    const orgBrand = await Brand.findByPk(event.brand_id);
    if (!orgBrand) return;
    const orgBrandName = orgBrand.brand_name ?? 'Organizer';

    // Use the organizer's parent brand for the link, branding, and admin recipients,
    // falling back to the organizer itself if it has no parent.
    const ownerBrandId = orgBrand.parent_brand ?? event.brand_id;
    const ownerBrand = await Brand.findByPk(ownerBrandId);
    if (!ownerBrand) return;
    const frontendUrl = await import('./brandUtils').then(m => m.getBrandFrontendUrl(ownerBrandId)).catch(() => '');

    const PRICE_PER_10 = 35;
    const orderRows = orders
      .map((o: any) => {
        const items = (o.items ?? []) as any[];
        const totalQty = items.reduce((s: number, i: any) => s + i.quantity, 0);
        const shippingFeeO = o.shipping_fee != null ? parseFloat(String(o.shipping_fee)) : 0;
        const discountO = o.discount != null ? parseFloat(String(o.discount)) : 0;
        const totalPrice = Math.max(0, (totalQty / 10) * PRICE_PER_10 + shippingFeeO - discountO).toFixed(2);
        const manageUrl = frontendUrl ? `${frontendUrl}/campaigns/events/wristband-order-review?order_id=${escapeHtml(o.id)}` : '';
        return `<tr style="border-top:1px solid #e5e5e5;">
          <td style="padding:8px 12px;font-size:14px;color:#333">#${escapeHtml(o.id)}</td>
          <td style="padding:8px 12px;font-size:14px;color:#333">${escapeHtml(o.status)}</td>
          <td style="padding:8px 12px;font-size:14px;color:#333;text-align:right">${totalQty}</td>
          <td style="padding:8px 12px;font-size:14px;color:#333;text-align:right">₱${escapeHtml(totalPrice)}</td>
          <td style="padding:8px 12px;font-size:14px;text-align:center">${manageUrl ? `<a href="${manageUrl}" style="color:#2563eb;text-decoration:underline">Manage</a>` : '—'}</td>
        </tr>`;
      })
      .join('');

    const methodLabel = payment.method === 'balance' ? 'Label Balance' : 'Paymongo';
    const initiatorName = initiatorUser ? `${initiatorUser.first_name ?? ''} ${initiatorUser.last_name ?? ''}`.trim() : 'Unknown';

    const adminRefHtml = payment.reference_number ? `<p style="margin:4px 0"><strong>Reference:</strong> ${escapeHtml(payment.reference_number)}</p>` : '';
    const adminNotesHtml = payment.notes ? `<p style="margin:4px 0"><strong>Notes:</strong> ${escapeHtml(payment.notes)}</p>` : '';

    const adminHtml = `
      <div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:24px">
        <h2 style="margin:0 0 16px">Add-On Payment Received</h2>
        <p><strong>Organizer:</strong> ${escapeHtml(orgBrandName)}</p>
        <p><strong>Event:</strong> ${escapeHtml(event.title ?? event.id)}</p>
        <p><strong>Amount:</strong> ₱${escapeHtml(parseFloat(payment.amount).toFixed(2))}</p>
        <p><strong>Method:</strong> ${escapeHtml(methodLabel)}</p>
        <p><strong>Paid by:</strong> ${escapeHtml(initiatorName)}</p>
        ${adminRefHtml}${adminNotesHtml}
        <h3 style="margin:24px 0 8px">Wristband Orders for This Event</h3>
        ${orders.length > 0 ? `
        <table style="border-collapse:collapse;width:100%">
          <thead><tr style="background:#f5f5f5">
            <th style="padding:8px 12px;text-align:left;font-size:13px">Order ID</th>
            <th style="padding:8px 12px;text-align:left;font-size:13px">Status</th>
            <th style="padding:8px 12px;text-align:right;font-size:13px">Qty</th>
            <th style="padding:8px 12px;text-align:right;font-size:13px">Price</th>
            <th style="padding:8px 12px;text-align:center;font-size:13px">Link</th>
          </tr></thead>
          <tbody>${orderRows}</tbody>
        </table>` : '<p>No wristband orders found for this event.</p>'}
      </div>
    `;

    const adminEmails = await getBrandAdministrators(ownerBrandId);
    if (adminEmails.length) {
      await sendEmail(adminEmails, `Add-On Payment Received — ${event.title ?? `Event #${event.id}`}`, adminHtml, ownerBrandId);
    }

    // Branded receipt to initiator
    if (initiatorUser?.email_address) {
      const receiptBrand = ownerBrand;

      const brandLogoHtml = receiptBrand.logo_url
        ? `<img src="${escapeHtml(receiptBrand.logo_url)}" alt="${escapeHtml(receiptBrand.brand_name)}" width="105" style="width: auto; height: auto; max-width: 105px; max-height: 42px;" />`
        : `<div style="font-size: 24px; font-weight: bold; color: #ffffff;">${escapeHtml(receiptBrand.brand_name)}</div>`;

      const referenceRow = payment.reference_number
        ? `<tr>
            <td class="detail-label" style="font-size: 14px; color: #666666; padding: 8px 0; width: 40%;">Reference</td>
            <td class="detail-value" style="font-size: 15px; color: #333333; padding: 8px 0;">${escapeHtml(payment.reference_number)}</td>
           </tr>`
        : '';
      const notesRow = payment.notes
        ? `<tr>
            <td class="detail-label" style="font-size: 14px; color: #666666; padding: 8px 0; width: 40%;">Notes</td>
            <td class="detail-value" style="font-size: 15px; color: #333333; padding: 8px 0;">${escapeHtml(payment.notes)}</td>
           </tr>`
        : '';

      await sendBrandedEmail(
        [initiatorUser.email_address],
        'addon_payment_receipt',
        {
          BRAND_NAME: receiptBrand.brand_name,
          BRAND_LOGO_HTML: brandLogoHtml,
          BRAND_COLOR: receiptBrand.brand_color || '#333333',
          INITIATOR_NAME: escapeHtml(initiatorName),
          EVENT_TITLE: escapeHtml(event.title ?? `Event #${event.id}`),
          AMOUNT: escapeHtml(parseFloat(payment.amount).toFixed(2)),
          METHOD: escapeHtml(methodLabel),
          REFERENCE_ROW: referenceRow,
          NOTES_ROW: notesRow,
        },
        ownerBrandId
      );
    }
  } catch (err) {
    console.error('sendAddOnPaymentNotification error:', err);
  }
};

// Process base64 images and convert them to inline attachments for email
const processInlineImages = (htmlContent: string): { html: string, attachments: any[] } => {
  const base64ImageRegex = /<img[^>]+src="data:image\/([^;]+);base64,([^"]+)"[^>]*>/gi;
  let processedHtml = htmlContent;
  const attachments: any[] = [];
  let match;
  let imageIndex = 0;

  while ((match = base64ImageRegex.exec(htmlContent)) !== null) {
    try {
      const [fullMatch, imageType, base64Data] = match;
      
      // Validate image type
      const allowedTypes = ['jpeg', 'jpg', 'png', 'gif'];
      if (!allowedTypes.includes(imageType.toLowerCase())) {
        console.warn(`Unsupported image type for email: ${imageType}, skipping image`);
        continue;
      }
      
      // Convert base64 to buffer
      const imageBuffer = Buffer.from(base64Data, 'base64');
      
      // Check image size limit (5MB for email attachments)
      const MAX_IMAGE_SIZE = 5 * 1024 * 1024;
      if (imageBuffer.length > MAX_IMAGE_SIZE) {
        console.warn(`Image too large for email: ${(imageBuffer.length / 1024 / 1024).toFixed(2)}MB (max: ${MAX_IMAGE_SIZE / 1024 / 1024}MB), skipping image`);
        continue;
      }
      
      // Generate unique content ID for inline attachment
      const cid = `image${imageIndex++}@email`;
      
      // Add attachment
      attachments.push({
        filename: `image${imageIndex}.${imageType}`,
        content: imageBuffer,
        contentType: `image/${imageType}`,
        cid: cid,
        disposition: 'inline'
      });
      
      // Replace base64 src with cid reference
      const newImgTag = fullMatch.replace(/src="data:image\/[^;]+;base64,[^"]+"/, `src="cid:${cid}"`);
      processedHtml = processedHtml.replace(fullMatch, newImgTag);
      
      console.log(`Processed inline image for email: ${imageType} (${(imageBuffer.length / 1024).toFixed(2)}KB)`);
      
    } catch (error) {
      console.error('Failed to process inline image:', error);
    }
  }
  
  return { html: processedHtml, attachments };
};

// Send email with attachments
export const sendEmailWithAttachment = async (
  recipients: string[],
  subject: string,
  htmlBody: string,
  brandId: number,
  attachments: Array<{
    filename: string;
    content: string | Buffer;
    contentType?: string;
  }>
): Promise<boolean> => {
  let success = false;

  try {
    // Fetch brand information to use brand name as "From" name
    const brand = await Brand.findByPk(brandId);
    const fromName = brand?.brand_name || 'Dashboard';
    const fromEmail = process.env.FROM_EMAIL;

    // Quote the display name if it contains special characters like parentheses
    const quotedFromName = /[()<>@,;:\\".\[\]]/.test(fromName) ? `"${fromName}"` : fromName;

    const mailOptions = {
      from: `${quotedFromName} <${fromEmail}>`,
      to: recipients.join(', '),
      subject,
      html: htmlBody,
      text: htmlToText(htmlBody),
      attachments
    };

    const result = await transporter.sendMail(mailOptions);
    console.log('Email with attachments sent successfully:', result.messageId);
    success = true;
  } catch (error) {
    console.error('Email sending with attachments failed:', error);
    success = false;
  }

  // Log the email attempt
  await logEmailAttempt(recipients, subject, htmlBody, success, brandId);

  return success;
};

// Convert HTML to clean text for email previews
const htmlToText = (html: string): string => {
  let text = html;
  
  // Remove script and style elements completely
  text = text.replace(/<(script|style)[^>]*>[\s\S]*?<\/(script|style)>/gi, '');
  
  // Replace common block elements with line breaks
  text = text.replace(/<(div|p|br|h[1-6]|li|tr)[^>]*>/gi, '\n');
  text = text.replace(/<\/(div|p|h[1-6]|li|tr)>/gi, '\n');
  
  // Replace list items with bullet points
  text = text.replace(/<li[^>]*>/gi, '\n• ');
  
  // Replace table cells with spaces
  text = text.replace(/<(td|th)[^>]*>/gi, ' ');
  
  // Remove all remaining HTML tags
  text = text.replace(/<[^>]*>/g, '');
  
  // Decode HTML entities
  text = text.replace(/&amp;/g, '&');
  text = text.replace(/&lt;/g, '<');
  text = text.replace(/&gt;/g, '>');
  text = text.replace(/&quot;/g, '"');
  text = text.replace(/&#39;/g, "'");
  text = text.replace(/&nbsp;/g, ' ');
  
  // Clean up whitespace
  text = text.replace(/\n\s*\n/g, '\n\n'); // Replace multiple newlines with double newline
  text = text.replace(/[ \t]+/g, ' '); // Replace multiple spaces/tabs with single space
  text = text.replace(/^\s+|\s+$/gm, ''); // Trim lines
  text = text.trim(); // Trim overall
  
  return text;
};


// Send email with inline image support for test emails
export const sendEmailWithInlineImages = async (
  recipients: string[],
  subject: string,
  htmlBody: string,
  brandId: number,
  textBody?: string,
  eventContext?: { eventTitle: string; messageContent: string; isTestEmail: boolean }
): Promise<{ successCount: number; failedCount: number }> => {
  let successCount = 0;
  let failedCount = 0;

  try {
    // Process inline images
    const { html: processedHtml, attachments } = processInlineImages(htmlBody);

    // Fetch brand information to use brand name as "From" name
    const brand = await Brand.findByPk(brandId);
    const fromName = brand?.brand_name || 'Dashboard';
    const fromEmail = process.env.FROM_EMAIL;

    // Quote the display name if it contains special characters like parentheses
    const quotedFromName = /[()<>@,;:\\".\[\]]/.test(fromName) ? `"${fromName}"` : fromName;

    // Generate appropriate text version
    let finalTextBody = textBody;
    if (!finalTextBody) {
      // For event emails, use the original message content; for others, use the processed HTML
      const htmlToConvert = eventContext ? eventContext.messageContent : processedHtml;
      finalTextBody = htmlToText(htmlToConvert);
    }

    // Send to each recipient individually
    for (const email of recipients) {
      try {
        const mailOptions = {
          from: `${quotedFromName} <${fromEmail}>`,
          to: email,
          subject,
          html: processedHtml,
          text: finalTextBody,
          attachments: attachments
        };

        const result = await transporter.sendMail(mailOptions);
        console.log('Email with inline images sent successfully:', result.messageId);
        successCount++;
      } catch (error) {
        console.error(`Email sending with inline images failed for ${email}:`, error);
        failedCount++;
      }
    }
  } catch (error) {
    console.error('Email sending with inline images failed:', error);
    failedCount = recipients.length;
  }

  // Log once with all recipients grouped
  await logEmailAttempt(recipients, subject, htmlBody, failedCount === 0, brandId);

  return { successCount, failedCount };
};

export const sendSubscriptionActivatedEmail = async (
  brandId: number,
  planName: string,
  billingCycle: 'monthly' | 'annual',
  price: number,
  invoiceId?: number,
): Promise<boolean> => {
  try {
    const ctx = await buildSubscriptionEmailContext(brandId);
    if (!ctx) return false;

    const priceLabel = billingCycle === 'monthly'
      ? `₱${price.toLocaleString()}/month`
      : `₱${price.toLocaleString()}/year`;

    let attachments: Array<{ filename: string; content: Buffer; contentType: string }> | undefined;
    if (invoiceId) {
      const pdfBuffer = await buildInvoicePdfBuffer(invoiceId, brandId);
      if (pdfBuffer) {
        attachments = [{ filename: `invoice-${invoiceId}.pdf`, content: pdfBuffer, contentType: 'application/pdf' }];
      }
    }

    return await sendBrandedEmail(ctx.adminEmails, 'subscription_activated_email', {
      BRAND_NAME: escapeHtml(ctx.senderBrand.brand_name),
      BRAND_LOGO_HTML: ctx.brandLogoHtml,
      BRAND_COLOR: ctx.senderBrand.brand_color || '#333333',
      OWN_BRAND_NAME: escapeHtml(ctx.ownBrand.brand_name),
      PLAN_NAME: escapeHtml(planName),
      BILLING_CYCLE: billingCycle === 'monthly' ? 'Monthly' : 'Annual',
      AMOUNT: escapeHtml(priceLabel),
      DASHBOARD_URL: ctx.dashboardUrl,
    }, ctx.senderBrand.id, attachments);
  } catch (error) {
    console.error('sendSubscriptionActivatedEmail error:', error);
    return false;
  }
};

export const sendSubscriptionRenewalEmail = async (
  brandId: number,
  planName: string,
  billingCycle: 'monthly' | 'annual',
  price: number,
  nextRenewalDate: Date | null,
  invoiceId?: number,
): Promise<boolean> => {
  try {
    const ctx = await buildSubscriptionEmailContext(brandId);
    if (!ctx) return false;

    const priceLabel = billingCycle === 'monthly'
      ? `₱${price.toLocaleString()}/month`
      : `₱${price.toLocaleString()}/year`;
    const nextRenewalLabel = nextRenewalDate
      ? nextRenewalDate.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })
      : 'N/A';

    let attachments: Array<{ filename: string; content: Buffer; contentType: string }> | undefined;
    if (invoiceId) {
      const pdfBuffer = await buildInvoicePdfBuffer(invoiceId, brandId);
      if (pdfBuffer) {
        attachments = [{ filename: `invoice-${invoiceId}.pdf`, content: pdfBuffer, contentType: 'application/pdf' }];
      }
    }

    return await sendBrandedEmail(ctx.adminEmails, 'subscription_renewal_email', {
      BRAND_NAME: escapeHtml(ctx.senderBrand.brand_name),
      BRAND_LOGO_HTML: ctx.brandLogoHtml,
      BRAND_COLOR: ctx.senderBrand.brand_color || '#333333',
      OWN_BRAND_NAME: escapeHtml(ctx.ownBrand.brand_name),
      PLAN_NAME: escapeHtml(planName),
      BILLING_CYCLE: billingCycle === 'monthly' ? 'Monthly' : 'Annual',
      AMOUNT: escapeHtml(priceLabel),
      NEXT_RENEWAL_DATE: escapeHtml(nextRenewalLabel),
      DASHBOARD_URL: ctx.dashboardUrl,
    }, ctx.senderBrand.id, attachments);
  } catch (error) {
    console.error('sendSubscriptionRenewalEmail error:', error);
    return false;
  }
};

// Helper shared by past-due and downgraded emails to build sender brand context
const buildSubscriptionEmailContext = async (brandId: number) => {
  const brand = await Brand.findByPk(brandId, {
    include: [{ model: Brand, as: 'parentBrand' }],
  });
  if (!brand) return null;

  const senderBrand: Brand = (brand as any).parentBrand ?? brand;
  const adminEmails = await getBrandAdministrators(brandId);
  if (!adminEmails.length) return null;

  const dashboardUrl = await getBrandFrontendUrl(brandId);
  const brandLogoHtml = senderBrand.logo_url
    ? `<img src="${escapeHtml(senderBrand.logo_url)}" alt="${escapeHtml(senderBrand.brand_name)}" width="105" style="width: auto; height: auto; max-width: 105px; max-height: 42px;" />`
    : `<div style="font-size: 24px; font-weight: bold; color: #ffffff;">${escapeHtml(senderBrand.brand_name)}</div>`;

  return { senderBrand, ownBrand: brand, adminEmails, dashboardUrl, brandLogoHtml };
};

export const sendSubscriptionRestoredEmail = async (
  brandId: number,
  planName: string,
  billingCycle: 'monthly' | 'annual',
  price: number,
  effectiveDate: Date,
): Promise<boolean> => {
  try {
    const ctx = await buildSubscriptionEmailContext(brandId);
    if (!ctx) return false;

    const priceLabel = billingCycle === 'monthly'
      ? `₱${price.toLocaleString()}/month`
      : `₱${price.toLocaleString()}/year`;
    const effectiveDateLabel = effectiveDate.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });

    return await sendBrandedEmail(ctx.adminEmails, 'subscription_restored_email', {
      BRAND_NAME: escapeHtml(ctx.senderBrand.brand_name),
      BRAND_LOGO_HTML: ctx.brandLogoHtml,
      BRAND_COLOR: ctx.senderBrand.brand_color || '#333333',
      OWN_BRAND_NAME: escapeHtml(ctx.ownBrand.brand_name),
      PLAN_NAME: escapeHtml(planName),
      BILLING_CYCLE: billingCycle === 'monthly' ? 'Monthly' : 'Annual',
      AMOUNT: escapeHtml(priceLabel),
      EFFECTIVE_DATE: escapeHtml(effectiveDateLabel),
      DASHBOARD_URL: ctx.dashboardUrl,
    }, ctx.senderBrand.id);
  } catch (error) {
    console.error('sendSubscriptionRestoredEmail error:', error);
    return false;
  }
};

export const sendSubscriptionPastDueEmail = async (
  brandId: number,
  planName: string,
): Promise<boolean> => {
  try {
    const ctx = await buildSubscriptionEmailContext(brandId);
    if (!ctx) return false;

    return await sendBrandedEmail(ctx.adminEmails, 'subscription_past_due_email', {
      BRAND_NAME: escapeHtml(ctx.senderBrand.brand_name),
      BRAND_LOGO_HTML: ctx.brandLogoHtml,
      BRAND_COLOR: ctx.senderBrand.brand_color || '#333333',
      OWN_BRAND_NAME: escapeHtml(ctx.ownBrand.brand_name),
      PLAN_NAME: escapeHtml(planName),
      DASHBOARD_URL: ctx.dashboardUrl,
    }, ctx.senderBrand.id);
  } catch (error) {
    console.error('sendSubscriptionPastDueEmail error:', error);
    return false;
  }
};

export const sendSubscriptionDowngradedEmail = async (
  brandId: number,
  planName: string,
  reason: 'suspended' | 'cancelled',
): Promise<boolean> => {
  try {
    const ctx = await buildSubscriptionEmailContext(brandId);
    if (!ctx) return false;

    const reasonLabel = reason === 'suspended' ? 'suspended due to failed payments' : 'cancelled';

    return await sendBrandedEmail(ctx.adminEmails, 'subscription_downgraded_email', {
      BRAND_NAME: escapeHtml(ctx.senderBrand.brand_name),
      BRAND_LOGO_HTML: ctx.brandLogoHtml,
      BRAND_COLOR: ctx.senderBrand.brand_color || '#333333',
      OWN_BRAND_NAME: escapeHtml(ctx.ownBrand.brand_name),
      PLAN_NAME: escapeHtml(planName),
      REASON: reasonLabel,
      DASHBOARD_URL: ctx.dashboardUrl,
    }, ctx.senderBrand.id);
  } catch (error) {
    console.error('sendSubscriptionDowngradedEmail error:', error);
    return false;
  }
};

export const sendSubscriptionDowngradeScheduledEmail = async (
  brandId: number,
  currentPlanName: string,
  newPlanName: string,
  effectiveDate: Date,
  newAmount: number,
  billingCycle: 'monthly' | 'annual',
): Promise<boolean> => {
  try {
    const ctx = await buildSubscriptionEmailContext(brandId);
    if (!ctx) return false;

    const effectiveDateLabel = effectiveDate.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
    const newAmountLabel = newAmount === 0
      ? 'Free'
      : `₱${newAmount.toLocaleString()}/${billingCycle === 'monthly' ? 'month' : 'year'}`;

    return await sendBrandedEmail(ctx.adminEmails, 'subscription_downgrade_scheduled_email', {
      BRAND_NAME: escapeHtml(ctx.senderBrand.brand_name),
      BRAND_LOGO_HTML: ctx.brandLogoHtml,
      BRAND_COLOR: ctx.senderBrand.brand_color || '#333333',
      OWN_BRAND_NAME: escapeHtml(ctx.ownBrand.brand_name),
      CURRENT_PLAN_NAME: escapeHtml(currentPlanName),
      NEW_PLAN_NAME: escapeHtml(newPlanName),
      EFFECTIVE_DATE: effectiveDateLabel,
      NEW_AMOUNT: escapeHtml(newAmountLabel),
      DASHBOARD_URL: ctx.dashboardUrl,
    }, ctx.senderBrand.id);
  } catch (error) {
    console.error('sendSubscriptionDowngradeScheduledEmail error:', error);
    return false;
  }
};

export const sendSubscriptionPlanActivatedEmail = async (
  brandId: number,
  previousPlanName: string,
  newPlanName: string,
): Promise<boolean> => {
  try {
    const ctx = await buildSubscriptionEmailContext(brandId);
    if (!ctx) return false;

    return await sendBrandedEmail(ctx.adminEmails, 'subscription_plan_activated_email', {
      BRAND_NAME: escapeHtml(ctx.senderBrand.brand_name),
      BRAND_LOGO_HTML: ctx.brandLogoHtml,
      BRAND_COLOR: ctx.senderBrand.brand_color || '#333333',
      OWN_BRAND_NAME: escapeHtml(ctx.ownBrand.brand_name),
      PREVIOUS_PLAN_NAME: escapeHtml(previousPlanName),
      NEW_PLAN_NAME: escapeHtml(newPlanName),
      DASHBOARD_URL: ctx.dashboardUrl,
    }, ctx.senderBrand.id);
  } catch (error) {
    console.error('sendSubscriptionPlanActivatedEmail error:', error);
    return false;
  }
};

export const sendSubscriptionPlanAssignedEmail = async (
  brandId: number,
  previousPlanName: string,
  newPlanName: string,
  paypalCancelled: boolean = false,
): Promise<boolean> => {
  try {
    const ctx = await buildSubscriptionEmailContext(brandId);
    if (!ctx) return false;

    const paypalNote = paypalCancelled
      ? `<div style="font-size: 14px; color: #333333; background-color: #fff8e1; border-left: 3px solid #f59e0b; padding: 12px 16px; line-height: 1.6; margin-top: 12px;">Your previous PayPal subscription has been cancelled and no further charges will be made.</div>`
      : '';

    return await sendBrandedEmail(ctx.adminEmails, 'subscription_plan_assigned_email', {
      BRAND_NAME: escapeHtml(ctx.senderBrand.brand_name),
      BRAND_LOGO_HTML: ctx.brandLogoHtml,
      BRAND_COLOR: ctx.senderBrand.brand_color || '#333333',
      OWN_BRAND_NAME: escapeHtml(ctx.ownBrand.brand_name),
      PREVIOUS_PLAN_NAME: escapeHtml(previousPlanName),
      NEW_PLAN_NAME: escapeHtml(newPlanName),
      DASHBOARD_URL: ctx.dashboardUrl,
      PAYPAL_CANCELLED_NOTE: paypalNote,
    }, ctx.senderBrand.id);
  } catch (error) {
    console.error('sendSubscriptionPlanAssignedEmail error:', error);
    return false;
  }
};

export const sendSubscriptionCancelledEmail = async (
  brandId: number,
  planName: string,
  effectiveDate: Date,
): Promise<boolean> => {
  try {
    const ctx = await buildSubscriptionEmailContext(brandId);
    if (!ctx) return false;

    const effectiveDateLabel = effectiveDate.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });

    return await sendBrandedEmail(ctx.adminEmails, 'subscription_cancelled_email', {
      BRAND_NAME: escapeHtml(ctx.senderBrand.brand_name),
      BRAND_LOGO_HTML: ctx.brandLogoHtml,
      BRAND_COLOR: ctx.senderBrand.brand_color || '#333333',
      OWN_BRAND_NAME: escapeHtml(ctx.ownBrand.brand_name),
      PLAN_NAME: escapeHtml(planName),
      EFFECTIVE_DATE: effectiveDateLabel,
      DASHBOARD_URL: ctx.dashboardUrl,
    }, ctx.senderBrand.id);
  } catch (error) {
    console.error('sendSubscriptionCancelledEmail error:', error);
    return false;
  }
};

// ─── Ticket admin notification ────────────────────────────────────────────────

export interface TicketAdminNotificationParams {
  event: any;         // must have .brand, .brand_id, .id, .title loaded
  ticket: {
    id: number;
    name: string;
    email_address: string;
    ticket_code: string;
    number_of_entries: number;
  };
  ticketTypeName: string;
  totalPayment: number;
  platformFee: number;
}

export async function sendTicketAdminNotification(params: TicketAdminNotificationParams): Promise<boolean> {
  const { event, ticket, ticketTypeName, totalPayment, platformFee } = params;

  try {
    const brand = event.brand;
    const netAmount = totalPayment - platformFee;
    const isFree = totalPayment === 0;
    const notificationTitle = isFree ? `New registration: ${event.title}` : `New ticket sold: ${event.title}`;
    const notificationBody = `${ticket.name} — ${ticketTypeName} x${ticket.number_of_entries}`;
    const ownerEventPath = `/campaigns/events/tickets?event=${event.id}`;

    const brandLogoHtml = brand?.logo_url
      ? `<img src="${brand.logo_url}" alt="${brand.brand_name}" width="105" style="width: auto; height: auto; max-width: 105px; max-height: 42px;" />`
      : `<div style="font-size: 24px; font-weight: bold; color: #ffffff;">${brand?.brand_name || 'Dashboard'}</div>`;

    // Free registrations have no payment to report
    const paymentSectionHtml = isFree ? '' : `
      <table width="100%" border="0" cellspacing="0" cellpadding="0">
        <tr>
          <td style="border-bottom: 1px solid #e5e5e5; padding: 15px 0;"></td>
        </tr>
      </table>
      <table width="100%" border="0" cellspacing="0" cellpadding="0" style="margin-top: 15px;">
        <tr>
          <td class="detail-label" style="font-size: 14px; color: #666666; padding: 8px 0;">Payment</td>
          <td class="detail-value" style="font-size: 15px; color: #333333; font-weight: 600; padding: 8px 0;">₱${totalPayment.toFixed(2)}</td>
        </tr>
        <tr>
          <td class="detail-label" style="font-size: 14px; color: #666666; padding: 8px 0;">Platform Fee</td>
          <td class="detail-value" style="font-size: 15px; color: #999999; padding: 8px 0;">-₱${platformFee.toFixed(2)}</td>
        </tr>
        <tr>
          <td class="detail-label" style="font-size: 14px; color: #666666; padding: 8px 0;">Amount You Receive</td>
          <td class="detail-value" style="font-size: 15px; color: #333333; font-weight: 600; padding: 8px 0;">₱${netAmount.toFixed(2)}</td>
        </tr>
      </table>`;

    // ── Owning brand ──────────────────────────────────────────────────────────

    const domains = await Domain.findAll({ where: { brand_id: event.brand_id } });
    const domainName = domains.length > 0 ? domains[0].domain_name : null;
    const ownerDashboardUrl = domainName ? `https://${domainName}${ownerEventPath}` : null;

    const ownerAdminUsers = await User.findAll({
      where: { brand_id: event.brand_id, is_admin: true },
      attributes: ['id', 'email_address'],
    });
    const ownerAdminEmails = ownerAdminUsers.map((u: any) => u.email_address).filter(Boolean) as string[];
    const ownerAdminIds = ownerAdminUsers.map((u: any) => u.id as number);

    const teamAccessRecords = await EventAccess.findAll({ where: { event_id: event.id, status: 'Accepted' } });
    const teamEmails = teamAccessRecords.map((m: any) => m.invite_email).filter(Boolean) as string[];
    const teamMemberUserIds = teamAccessRecords.map((m: any) => m.user_id).filter((id: any) => id != null) as number[];

    const ownerRecipientEmails = [...new Set([...ownerAdminEmails, ...teamEmails])];

    // ── Collab brands ─────────────────────────────────────────────────────────

    const ticketingParentId = parseInt(process.env.TICKETING_PARENT_BRAND_ID || '0');
    const collabBrands = await EventBrandCollaboration.findAll({ where: { event_id: event.id, status: 'Accepted' } });

    const collabNotifications: { brandId: number; userIds: number[]; emails: string[]; dashboardUrl: string; brand: any }[] = [];

    for (const collab of collabBrands) {
      const collabAdmins = await User.findAll({
        where: { brand_id: collab.brand_id, is_admin: true },
        attributes: ['id', 'email_address'],
      });

      const collabBrand = await Brand.findByPk(collab.brand_id, { attributes: ['id', 'parent_brand', 'brand_name', 'logo_url', 'brand_color'] });
      const isTicketingBrand = ticketingParentId > 0 && (collabBrand as any)?.parent_brand === ticketingParentId;

      let collabDashboardUrl: string;
      if (isTicketingBrand) {
        const ticketingBase = (process.env.TICKETING_FRONTEND_URL || '').replace(/\/$/, '');
        collabDashboardUrl = ticketingBase ? `${ticketingBase}/app/events/${event.id}?tab=sales` : '';
      } else {
        try {
          collabDashboardUrl = `${await getBrandFrontendUrl(collab.brand_id)}${ownerEventPath}`;
        } catch {
          collabDashboardUrl = '';
        }
      }

      collabNotifications.push({
        brandId: collab.brand_id,
        userIds: collabAdmins.map((a: any) => a.id as number),
        emails: collabAdmins.map((a: any) => a.email_address).filter(Boolean),
        dashboardUrl: collabDashboardUrl,
        brand: collabBrand,
      });
    }

    // ── Early-exit if no recipients at all ───────────────────────────────────

    const hasAnyRecipients = ownerRecipientEmails.length > 0 || collabNotifications.some(c => c.emails.length > 0);
    if (!hasAnyRecipients) return false;

    // ── Build base template data (DASHBOARD_URL overridden per collab brand) ─

    const baseTemplateData = {
      BRAND_NAME: brand?.brand_name || 'Dashboard',
      BRAND_LOGO_HTML: brandLogoHtml,
      BRAND_COLOR: brand?.brand_color || '#333333',
      EVENT_TITLE: event.title,
      TICKET_ID: ticket.id.toString(),
      CUSTOMER_NAME: ticket.name,
      CUSTOMER_EMAIL: ticket.email_address,
      TICKET_CODE: ticket.ticket_code,
      TICKET_TYPE: ticketTypeName,
      NUMBER_OF_ENTRIES: ticket.number_of_entries.toString(),
      PAYMENT_SECTION: paymentSectionHtml,
      DASHBOARD_URL: ownerDashboardUrl || '',
      IS_FREE: isFree ? 'true' : '',
      HEADING: isFree ? 'New Registration' : 'New Ticket Order',
      ORDER_NOUN: isFree ? 'registration' : 'order',
      DETAILS_SUBJECT: isFree ? 'ticket' : 'ticket and payment',
    };

    // ── Send emails ───────────────────────────────────────────────────────────

    if (ownerRecipientEmails.length > 0 && ownerDashboardUrl) {
      await sendBrandedEmail(ownerRecipientEmails, 'ticket_admin_notification', baseTemplateData, event.brand_id);
    }

    for (const collab of collabNotifications) {
      if (collab.emails.length > 0 && collab.dashboardUrl) {
        const cb = collab.brand;
        const collabBrandLogoHtml = cb?.logo_url
          ? `<img src="${cb.logo_url}" alt="${cb.brand_name}" width="105" style="width: auto; height: auto; max-width: 105px; max-height: 42px;" />`
          : `<div style="font-size: 24px; font-weight: bold; color: #ffffff;">${cb?.brand_name || 'Dashboard'}</div>`;
        await sendBrandedEmail(
          collab.emails,
          'ticket_admin_notification',
          {
            ...baseTemplateData,
            BRAND_NAME: cb?.brand_name || baseTemplateData.BRAND_NAME,
            BRAND_LOGO_HTML: collabBrandLogoHtml,
            BRAND_COLOR: cb?.brand_color || baseTemplateData.BRAND_COLOR,
            DASHBOARD_URL: collab.dashboardUrl,
          },
          collab.brandId
        );
      }
    }

    // ── In-app notifications ──────────────────────────────────────────────────

    if (ownerAdminIds.length > 0) {
      await createNotificationsForUsers(ownerAdminIds, event.brand_id, 'ticket_purchased', notificationTitle, notificationBody, ownerEventPath);
    }

    for (const { brandId, userIds } of collabNotifications) {
      if (userIds.length > 0) {
        await createNotificationsForUsers(userIds, brandId, 'ticket_purchased', notificationTitle, notificationBody, ownerEventPath);
      }
    }

    if (teamMemberUserIds.length > 0) {
      await createNotificationsForUsers(teamMemberUserIds, event.brand_id, 'ticket_purchased', notificationTitle, notificationBody, ownerEventPath);
    }

    return true;
  } catch (error) {
    console.error('Failed to send ticket admin notification:', error);
    return false;
  }
}

// ─── Public Wristband Order Emails ────────────────────────────────────────

async function getPublicWristbandBrand(): Promise<any | null> {
  const parentBrandId = process.env.TICKETING_PARENT_BRAND_ID
    ? parseInt(process.env.TICKETING_PARENT_BRAND_ID)
    : null;
  if (!parentBrandId) return null;
  return await Brand.findByPk(parentBrandId);
}

function buildPublicWristbandBrandingVars(brand: any): Record<string, string> {
  const brandLogoHtml = brand.logo_url
    ? `<img src="${escapeHtml(brand.logo_url)}" alt="${escapeHtml(brand.brand_name)}" width="105" style="width: auto; height: auto; max-width: 105px; max-height: 42px;" />`
    : `<div style="font-size: 24px; font-weight: bold; color: #ffffff;">${escapeHtml(brand.brand_name)}</div>`;
  return {
    BRAND_NAME: brand.brand_name,
    BRAND_LOGO_HTML: brandLogoHtml,
    BRAND_COLOR: brand.brand_color || '#333333',
  };
}

// Sent to the buyer when they first create an order (step 1 of wizard).
export const sendPublicWristbandOrderCreatedEmail = async (order: any): Promise<void> => {
  try {
    const brand = await getPublicWristbandBrand();
    if (!brand) return;

    const frontendUrl = process.env.TICKETING_FRONTEND_URL!;
    const manageUrl = `${frontendUrl}/wristband-order/${order.public_token}`;

    await sendBrandedEmail(order.customer_email, 'wristband_order_created', {
      ...buildPublicWristbandBrandingVars(brand),
      CUSTOMER_NAME: escapeHtml(order.customer_name),
      ORDER_ID: escapeHtml(order.id),
      MANAGE_URL: manageUrl,
    }, brand.id);
  } catch (err) {
    console.error('sendPublicWristbandOrderCreatedEmail error:', err);
  }
};

// Sent to platform admins when a buyer places a public order.
// Unified admin notification sent when any wristband order is placed and needs review.
// ownerBrandId: the platform/parent brand whose admins receive the email.
// pricePerTen: price per 10 wristbands (35 for organizer orders, 45 for public orders).
export const sendWristbandOrderPlacedAdminEmail = async (
  order: any,
  ownerBrandId: number,
  pricePerTen: number = 35,
): Promise<void> => {
  try {
    const admins = await User.findAll({ where: { brand_id: ownerBrandId, is_admin: true }, attributes: ['email_address'] });
    const recipients = admins.map((u: any) => u.email_address).filter(Boolean);
    if (!recipients.length) {
      console.warn(`sendWristbandOrderPlacedAdminEmail: no admin recipients found for brand_id=${ownerBrandId}`);
      return;
    }

    const frontendUrl = await import('./brandUtils').then(m => m.getBrandFrontendUrl(ownerBrandId)).catch(() => '');
    const manageUrl = frontendUrl ? `${frontendUrl}/campaigns/events/wristband-order-review?order_id=${order.id}` : '';

    const items = (order.items ?? []) as any[];
    const itemRows = items
      .filter((i: any) => i.quantity > 0)
      .map((i: any) => {
        const price = ((i.quantity / 10) * pricePerTen).toFixed(2);
        return `<tr><td style="padding:4px 8px">${escapeHtml(i.color?.label ?? i.wristband_color_id)}</td><td style="padding:4px 8px;text-align:right">${escapeHtml(i.quantity)}</td><td style="padding:4px 8px;text-align:right">₱${escapeHtml(price)}</td></tr>`;
      })
      .join('');
    const totalQty = items.reduce((s: number, i: any) => s + i.quantity, 0);
    const shippingFee = order.shipping_fee != null ? parseFloat(String(order.shipping_fee)) : 0;
    const discount = order.discount != null ? parseFloat(String(order.discount)) : 0;
    const totalPrice = Math.max(0, (totalQty / 10) * pricePerTen + shippingFee - discount).toFixed(2);

    // Delivery — for public orders it's in order.event.wristbandSettings; for organizer orders
    // fetch directly from EventWristbandSettings using the event_id.
    let deliveryHtml = '';
    let settings: any = order.event?.wristbandSettings ?? null;
    if (!settings && order.event_id) {
      const { EventWristbandSettings } = await import('../models');
      settings = await (EventWristbandSettings as any).findOne({ where: { event_id: order.event_id } });
    }
    if (settings?.delivery_name || settings?.delivery_street) {
      const parts = [
        settings.delivery_name, settings.delivery_street,
        [settings.delivery_city, settings.delivery_country, settings.delivery_zip].filter(Boolean).join(', '),
        settings.delivery_phone,
      ].filter(Boolean).map(escapeHtml);
      deliveryHtml = `<p style="margin:16px 0 4px"><strong>Delivery Address:</strong></p><p style="margin:0;white-space:pre-line">${parts.join('\n')}</p>`;
    }

    const customerLine = order.customer_name
      ? `<p><strong>Customer:</strong> ${escapeHtml(order.customer_name)} &lt;${escapeHtml(order.customer_email)}&gt;</p>`
      : '';

    const html = `
      <div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:24px">
        <h2 style="margin:0 0 16px">New Wristband Order — Review Required</h2>
        <p><strong>Order ID:</strong> #${escapeHtml(order.id)}</p>
        ${customerLine}
        <table style="border-collapse:collapse;width:100%;margin:12px 0">
          <thead><tr style="background:#f5f5f5">
            <th style="padding:4px 8px;text-align:left">Color</th>
            <th style="padding:4px 8px;text-align:right">Qty</th>
            <th style="padding:4px 8px;text-align:right">Price</th>
          </tr></thead>
          <tbody>${itemRows}</tbody>
          <tfoot><tr style="font-weight:bold;border-top:1px solid #ddd">
            <td style="padding:4px 8px">Total</td>
            <td style="padding:4px 8px;text-align:right">${totalQty} pcs</td>
            <td style="padding:4px 8px;text-align:right">₱${totalPrice}</td>
          </tr></tfoot>
        </table>
        ${deliveryHtml}
        ${manageUrl ? `<div style="margin-top:24px"><a href="${manageUrl}" style="display:inline-block;padding:10px 20px;background:#2563eb;color:#fff;text-decoration:none;border-radius:6px;font-weight:bold">Review Order</a></div>` : ''}
      </div>
    `;

    console.log(`sendWristbandOrderPlacedAdminEmail: sending to ${recipients.join(', ')} for order #${order.id} (brand_id=${ownerBrandId})`);
    await sendEmail(recipients, `Wristband Order #${order.id} — Review Required`, html, ownerBrandId);
  } catch (err) {
    console.error('sendWristbandOrderPlacedAdminEmail error:', err);
  }
};

// Sent to platform admins when a public wristband order payment is confirmed.
export const sendWristbandOrderPaidAdminEmail = async (
  order: any,
  ownerBrandId: number,
  amountPaid: number,
  pricePerTen: number = 45,
): Promise<void> => {
  try {
    const admins = await User.findAll({ where: { brand_id: ownerBrandId, is_admin: true }, attributes: ['email_address'] });
    const recipients = admins.map((u: any) => u.email_address).filter(Boolean);
    if (!recipients.length) {
      console.warn(`sendWristbandOrderPaidAdminEmail: no admin recipients found for brand_id=${ownerBrandId}`);
      return;
    }

    const frontendUrl = await import('./brandUtils').then(m => m.getBrandFrontendUrl(ownerBrandId)).catch(() => '');
    const manageUrl = frontendUrl ? `${frontendUrl}/campaigns/events/wristband-order-review?order_id=${order.id}` : '';

    const items = (order.items ?? []) as any[];
    const itemRows = items
      .filter((i: any) => i.quantity > 0)
      .map((i: any) => {
        const price = ((i.quantity / 10) * pricePerTen).toFixed(2);
        return `<tr><td style="padding:4px 8px">${escapeHtml(i.color?.label ?? i.wristband_color_id)}</td><td style="padding:4px 8px;text-align:right">${escapeHtml(i.quantity)}</td><td style="padding:4px 8px;text-align:right">₱${escapeHtml(price)}</td></tr>`;
      })
      .join('');
    const totalQty = items.reduce((s: number, i: any) => s + i.quantity, 0);

    const customerLine = order.customer_name
      ? `<p><strong>Customer:</strong> ${escapeHtml(order.customer_name)} &lt;${escapeHtml(order.customer_email)}&gt;</p>`
      : '';

    const html = `
      <div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:24px">
        <h2 style="margin:0 0 16px">Wristband Order Paid ✓</h2>
        <p><strong>Order ID:</strong> #${escapeHtml(order.id)}</p>
        ${customerLine}
        <p><strong>Amount Paid:</strong> ₱${escapeHtml(amountPaid.toFixed(2))}</p>
        <table style="border-collapse:collapse;width:100%;margin:12px 0">
          <thead><tr style="background:#f5f5f5">
            <th style="padding:4px 8px;text-align:left">Color</th>
            <th style="padding:4px 8px;text-align:right">Qty</th>
            <th style="padding:4px 8px;text-align:right">Price</th>
          </tr></thead>
          <tbody>${itemRows}</tbody>
          <tfoot><tr style="font-weight:bold;border-top:1px solid #ddd">
            <td style="padding:4px 8px">Total</td>
            <td style="padding:4px 8px;text-align:right">${totalQty} pcs</td>
          </tr></tfoot>
        </table>
        ${manageUrl ? `<div style="margin-top:24px"><a href="${manageUrl}" style="display:inline-block;padding:10px 20px;background:#16a34a;color:#fff;text-decoration:none;border-radius:6px;font-weight:bold">View Order</a></div>` : ''}
      </div>
    `;

    await sendEmail(recipients, `Wristband Order #${order.id} — Payment Received`, html, ownerBrandId);
  } catch (err) {
    console.error('sendWristbandOrderPaidAdminEmail error:', err);
  }
};

// Sent to buyer when they explicitly save a draft order (reminder with manage link).
export const sendPublicWristbandOrderSavedReminderEmail = async (order: any): Promise<void> => {
  try {
    const brand = await getPublicWristbandBrand();
    if (!brand) return;

    const frontendUrl = process.env.TICKETING_FRONTEND_URL!;
    const manageUrl = `${frontendUrl}/wristband-order/${order.public_token}`;

    await sendBrandedEmail(order.customer_email, 'wristband_order_saved', {
      ...buildPublicWristbandBrandingVars(brand),
      CUSTOMER_NAME: escapeHtml(order.customer_name),
      ORDER_ID: escapeHtml(order.id),
      MANAGE_URL: manageUrl,
    }, brand.id);
  } catch (err) {
    console.error('sendPublicWristbandOrderSavedReminderEmail error:', err);
  }
};


// ─── Inventory Out-of-Stock Notification ─────────────────────────────────────

export const sendOutOfStockNotification = async (params: {
  brandId: number;
  productId: number;
  productName: string;
  locationName: string;
  variantLabel?: string;
}): Promise<void> => {
  try {
    const { brandId, productId, productName, locationName, variantLabel } = params;

    const recipients = await getBrandAdministrators(brandId);
    if (recipients.length === 0) return;

    const brand = await Brand.findByPk(brandId, { attributes: ['brand_name', 'logo_url', 'brand_color'] });
    const brandName = (brand as any)?.brand_name || 'Dashboard';
    const brandColor = (brand as any)?.brand_color || '#333333';
    const brandLogoHtml = (brand as any)?.logo_url
      ? `<img src="${(brand as any).logo_url}" alt="${brandName}" width="105" style="width: auto; height: auto; max-width: 105px; max-height: 42px;" />`
      : `<div style="font-size: 24px; font-weight: bold; color: #ffffff;">${brandName}</div>`;

    let dashboardUrl = '';
    try {
      const base = await getBrandFrontendUrl(brandId);
      dashboardUrl = `${base}/merch/products/${productId}?tab=inventory`;
    } catch {
      // best-effort
    }

    const variantRow = variantLabel
      ? `<tr>
          <td class="detail-label" style="font-size: 14px; color: #666666; padding: 8px 0; width: 40%;">Variant</td>
          <td class="detail-value" style="font-size: 15px; color: #333333; padding: 8px 0;">${variantLabel}</td>
        </tr>`
      : '';

    const occurredAt = new Date().toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });

    await sendBrandedEmail(recipients, 'inventory_out_of_stock_email', {
      BRAND_NAME: brandName,
      BRAND_LOGO_HTML: brandLogoHtml,
      BRAND_COLOR: brandColor,
      PRODUCT_NAME: productName,
      LOCATION_NAME: locationName,
      VARIANT_ROW: variantRow,
      OCCURRED_AT: occurredAt,
      DASHBOARD_URL: dashboardUrl,
    }, brandId);
  } catch (error) {
    console.error('sendOutOfStockNotification error:', error);
  }
};


// ─── Webhook Error Notification ───────────────────────────────────────────────

export const sendWebhookErrorNotification = async (params: {
  brandId: number;
  source: string;
  error: unknown;
  topic?: string;
  payload?: unknown;
}): Promise<void> => {
  try {
    const { brandId, source, error, topic, payload } = params;

    const superadminEmail = process.env.ADMIN_EMAIL;
    if (!superadminEmail) return;
    const recipients = [superadminEmail];

    const brand = await Brand.findByPk(brandId, { attributes: ['brand_name', 'logo_url', 'brand_color'] });
    const brandName = (brand as any)?.brand_name || 'Dashboard';
    const brandColor = (brand as any)?.brand_color || '#333333';
    const brandLogoHtml = (brand as any)?.logo_url
      ? `<img src="${(brand as any).logo_url}" alt="${brandName}" width="105" style="width: auto; height: auto; max-width: 105px; max-height: 42px;" />`
      : `<div style="font-size: 24px; font-weight: bold; color: #ffffff;">${brandName}</div>`;

    let dashboardUrl = '';
    try {
      dashboardUrl = await getBrandFrontendUrl(brandId);
    } catch {
      // best-effort
    }

    const errorMessage = error instanceof Error
      ? `${error.name}: ${error.message}${error.stack ? `\n\n${error.stack}` : ''}`
      : String(error);

    const topicRow = topic
      ? `<tr>
          <td class="detail-label" style="font-size: 14px; color: #666666; padding: 8px 0; width: 30%; vertical-align: top;">Topic</td>
          <td class="detail-value" style="font-size: 15px; color: #333333; padding: 8px 0;">${topic}</td>
        </tr>`
      : '';

    let payloadSection = '';
    if (payload !== undefined && payload !== null) {
      let payloadStr: string;
      try {
        payloadStr = JSON.stringify(payload, null, 2);
        // Truncate very large payloads
        if (payloadStr.length > 4000) {
          payloadStr = payloadStr.slice(0, 4000) + '\n... (truncated)';
        }
      } catch {
        payloadStr = String(payload);
      }
      payloadSection = `<table width="100%" border="0" cellspacing="0" cellpadding="0" style="margin-top: 20px;">
        <tr>
          <td style="font-size: 14px; color: #666666; padding-bottom: 8px; font-weight: 600;">Request Payload</td>
        </tr>
        <tr>
          <td style="background-color: #f8f9fa; border: 1px solid #dee2e6; border-radius: 6px; padding: 14px; font-size: 12px; color: #333333; font-family: 'Courier New', Courier, monospace; word-break: break-word; white-space: pre-wrap; line-height: 1.5;">${payloadStr.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</td>
        </tr>
      </table>`;
    }

    const occurredAt = new Date().toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });

    await sendBrandedEmail(recipients, 'webhook_error_email', {
      BRAND_NAME: brandName,
      BRAND_LOGO_HTML: brandLogoHtml,
      BRAND_COLOR: brandColor,
      SOURCE: source,
      ERROR_MESSAGE: errorMessage.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
      TOPIC_ROW: topicRow,
      PAYLOAD_SECTION: payloadSection,
      OCCURRED_AT: occurredAt,
      DASHBOARD_URL: dashboardUrl,
    }, brandId);
  } catch (err) {
    console.error('sendWebhookErrorNotification error:', err);
  }
};
