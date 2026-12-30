import { Request, Response } from 'express';
import { Domain, Brand } from '../models';
import { auditLogger } from '../utils/auditLogger';
import { promises as dns } from 'dns';
import { spawn } from 'child_process';
import path from 'path';

/**
 * Domain Controller
 *
 * Handles domain-related operations for system users.
 * All endpoints return domain data across all brands.
 *
 * Security: All methods assume authentication has been verified by middleware
 */

/**
 * Check a domain's DNS. 'unknown' means the lookup itself failed (timeout, DNS server
 * error), which says nothing about where the domain points.
 */
async function checkDomainDNS(domain: string, frontendIP: string): Promise<'ok' | 'wrong' | 'unknown'> {
  try {
    const addresses = await dns.resolve4(domain);
    return addresses.includes(frontendIP) ? 'ok' : 'wrong';
  } catch (error: any) {
    console.log(`[DNS] Failed to resolve ${domain}: ${error.message}`);
    // These two mean that the domain has no A record
    return error.code === 'ENOTFOUND' || error.code === 'ENODATA' ? 'wrong' : 'unknown';
  }
}

/**
 * Get domains that should have SSL certificates (cross-brand)
 *
 * This endpoint:
 * 1. Fetches ALL domains with status 'Connected' or 'No SSL' across ALL brands
 * 2. Verifies each domain's DNS points to the frontend server
 * 3. Updates domains that don't point to frontend to 'Unverified' status (not in a preview),
 *    unless most of them fail at once: then it answers 409 and changes nothing
 * 4. Returns only domains that point to the frontend server
 * 5. Returns frontend server IP for SSL script operations
 *
 * Status meanings:
 * - 'Connected': Domain has SSL and is fully connected
 * - 'No SSL': Domain is verified but doesn't have SSL yet (should be added)
 * - 'Unverified': Domain DNS doesn't point to frontend (automatically set)
 */
const fetchSSLDomains = async (req: Request, res: Response, preview: boolean) => {
  try {
    console.log('[API] Fetching all domains that should have SSL...');

    // Get frontend IP from environment
    const frontendIP = process.env.FRONTEND_IP;
    if (!frontendIP) {
      throw new Error('FRONTEND_IP environment variable not configured');
    }

    console.log(`[API] Frontend IP: ${frontendIP}`);

    // Query domains with status 'Connected' or 'No SSL' for active brands only.
    // Deactivated brands' domains are excluded — removeDomainFromSSL is called during
    // deactivateBrand, so they're already gone from the renewal script. This filter
    // just ensures the Lambda never accidentally re-adds them on future sync runs.
    const domains = await Domain.findAll({
      where: {
        status: ['Connected', 'No SSL']
      },
      attributes: ['domain_name', 'status', 'brand_id'],
      include: [{
        model: Brand,
        as: 'brand',
        attributes: [],
        where: { is_active: true },
        required: true
      }],
      order: [['domain_name', 'ASC']]
    });

    console.log(`[API] Found ${domains.length} domains in database with SSL-eligible status`);

    // Check every domain before changing any of them
    const verifiedDomains: string[] = [];
    const domainsToUnverify: Domain[] = [];

    for (const domain of domains) {
      const result = await checkDomainDNS(domain.domain_name, frontendIP);
      console.log(`[DNS] ${domain.domain_name}: ${result}`);

      // A failed lookup leaves the domain as it is
      if (result === 'wrong') {
        domainsToUnverify.push(domain);
      } else {
        verifiedDomains.push(domain.domain_name);
      }
    }
    const unverifiedDomains = domainsToUnverify.map(d => d.domain_name);

    // Most domains failing at once points to a wrong FRONTEND_IP or a DNS problem
    if (unverifiedDomains.length >= 2 && unverifiedDomains.length > domains.length / 2) {
      const error = `${unverifiedDomains.length} of ${domains.length} domains do not point to ${frontendIP}. Nothing was changed. Check FRONTEND_IP and DNS.`;
      console.error(`[API] ${error}`);
      auditLogger.logSystemAccess(req, 'ERROR_SSL_DOMAINS', { error });
      return res.status(409).json({ error, unverified_domains: unverifiedDomains });
    }

    for (const domain of preview ? [] : domainsToUnverify) {
      try {
        await Domain.update(
          { status: 'Unverified' },
          {
            where: {
              domain_name: domain.domain_name,
              brand_id: domain.brand_id
            }
          }
        );
        console.log(`[DB] Updated ${domain.domain_name} status to 'Unverified'`);
      } catch (updateError: any) {
        console.error(`[DB] Failed to update ${domain.domain_name}:`, updateError.message);
      }
    }

    console.log(`[API] Verified: ${verifiedDomains.length}, Unverified: ${unverifiedDomains.length}`);

    // Log data access
    auditLogger.logDataAccess(req, 'ssl-domains', 'READ', verifiedDomains.length, {
      totalQueried: domains.length,
      verified: verifiedDomains.length,
      unverified: unverifiedDomains.length,
      frontendIP
    });

    res.json({
      frontend_ip: frontendIP,
      total: verifiedDomains.length,
      domains: verifiedDomains,
      unverified_domains: unverifiedDomains,
      summary: {
        total_in_database: domains.length,
        verified: verifiedDomains.length,
        unverified: unverifiedDomains.length
      }
    });

  } catch (error: any) {
    console.error('[API] Error fetching SSL domains:', error);
    auditLogger.logSystemAccess(req, 'ERROR_SSL_DOMAINS', { error: error.message });
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const getSSLDomains = (req: Request, res: Response) => fetchSSLDomains(req, res, false);

/** Same as getSSLDomains, but changes nothing. Used by the job's dry run. */
export const previewSSLDomains = (req: Request, res: Response) => fetchSSLDomains(req, res, true);

/**
 * Execute SSH command on frontend server
 */
interface SSHCommandResult {
  success: boolean;
  output: string;
  error?: string;
}

async function executeSSHCommand(command: string, timeout: number = 120000): Promise<SSHCommandResult> {
  return new Promise((resolve) => {
    const frontendIP = process.env.FRONTEND_IP;
    const sshUser = process.env.SSH_USER || 'bitnami';
    const sshKeyPath = process.env.SSH_KEY_PATH;

    if (!frontendIP || !sshKeyPath) {
      resolve({
        success: false,
        output: '',
        error: 'FRONTEND_IP or SSH_KEY_PATH not configured'
      });
      return;
    }

    // Expand tilde in SSH key path
    const expandedKeyPath = sshKeyPath.startsWith('~/')
      ? path.join(process.env.HOME || '', sshKeyPath.slice(2))
      : sshKeyPath;

    const sshCommand = [
      '-i', expandedKeyPath,
      '-o', 'StrictHostKeyChecking=no',
      '-o', 'UserKnownHostsFile=/dev/null',
      '-o', 'ConnectTimeout=30',
      `${sshUser}@${frontendIP}`,
      command
    ];

    console.log(`[SSH] Executing: ssh ${sshCommand.slice(0, -1).join(' ')} [command]`);

    const sshProcess = spawn('ssh', sshCommand, {
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: timeout
    });

    let stdout = '';
    let stderr = '';

    sshProcess.stdout.on('data', (data) => {
      stdout += data.toString();
    });

    sshProcess.stderr.on('data', (data) => {
      stderr += data.toString();
    });

    sshProcess.on('close', (code) => {
      if (code === 0) {
        resolve({ success: true, output: stdout });
      } else {
        resolve({ success: false, output: stdout, error: stderr });
      }
    });

    sshProcess.on('error', (error) => {
      resolve({ success: false, output: '', error: error.message });
    });

    sshProcess.on('timeout', () => {
      sshProcess.kill('SIGKILL');
      resolve({ success: false, output: '', error: 'SSH command timed out' });
    });
  });
}

/**
 * Get domains from SSL certificate
 *
 * Reads the SSL wrapper script and extracts domains
 */
export const getSSLCertDomains = async (req: Request, res: Response) => {
  try {
    console.log('[API] Reading SSL certificate domains from frontend server...');

    const sslWrapperPath = process.env.SSL_WRAPPER_PATH || '/home/bitnami/ssl-renew-wrapper.sh';

    const result = await executeSSHCommand(
      // Fails if the file is missing or lists no domains. An empty answer would look
      // like "no domains have SSL" and get all of them marked Unverified.
      `grep -oP '(?<=--domains=)[^\\s]+' ${sslWrapperPath}`
    );

    if (!result.success) {
      console.error('[API] Failed to read SSL wrapper script:', result.error);
      return res.status(500).json({
        error: `No domains could be read from ${sslWrapperPath} on the frontend server`,
        details: result.error
      });
    }

    const domains = result.output
      .trim()
      .split('\n')
      .map(d => d.trim())
      .filter(d => d.length > 0)
      .sort();

    console.log(`[API] Found ${domains.length} domains in SSL certificate`);

    // Log data access
    auditLogger.logDataAccess(req, 'ssl-cert-domains', 'READ', domains.length);

    res.json({
      total: domains.length,
      domains: domains
    });

  } catch (error: any) {
    console.error('[API] Error reading SSL certificate domains:', error);
    auditLogger.logSystemAccess(req, 'ERROR_SSL_CERT_DOMAINS', { error: error.message });
    res.status(500).json({ error: 'Internal server error' });
  }
};

/**
 * Remove domain from SSL certificate
 *
 * Removes a domain from the SSL renewal script without triggering renewal
 */
export const removeSSLDomain = async (req: Request, res: Response) => {
  try {
    const { domain } = req.body;

    if (!domain || typeof domain !== 'string') {
      return res.status(400).json({ error: 'Domain name is required' });
    }

    console.log(`[API] Removing domain from SSL: ${domain}`);

    const removeScriptPath = process.env.REMOVE_SSL_SCRIPT_PATH || '/home/bitnami/remove-ssl-domain.sh';

    const result = await executeSSHCommand(
      `${removeScriptPath} --no-renew ${domain}`,
      300000 // 5 minute timeout for SSL operations
    );

    if (result.success) {
      console.log(`[API] ✓ Successfully removed ${domain} from SSL`);

      // Log data access
      auditLogger.logDataAccess(req, 'ssl-domain-remove', 'DELETE', 1, { domain });

      res.json({
        success: true,
        message: `Domain ${domain} removed from SSL certificate`,
        domain: domain
      });
    } else {
      console.error(`[API] ✗ Failed to remove ${domain}:`, result.error);

      auditLogger.logSystemAccess(req, 'ERROR_SSL_DOMAIN_REMOVE', {
        requestBody: { domain },
        error: result.error
      });

      res.status(500).json({
        success: false,
        error: 'Failed to remove domain from SSL certificate',
        details: result.error
      });
    }

  } catch (error: any) {
    console.error('[API] Error removing SSL domain:', error);
    auditLogger.logSystemAccess(req, 'ERROR_SSL_DOMAIN_REMOVE', { error: error.message });
    res.status(500).json({ error: 'Internal server error' });
  }
};

/**
 * Set domain status to Unverified
 *
 * Updates a domain's status to 'Unverified' when it's not found in SSL certificate
 * This allows users to manually verify the domain again through the dashboard
 */
export const setDomainUnverified = async (req: Request, res: Response) => {
  try {
    const { domain } = req.body;

    if (!domain || typeof domain !== 'string') {
      return res.status(400).json({ error: 'Domain name is required' });
    }

    console.log(`[API] Setting domain to Unverified: ${domain}`);

    // Update domain status to 'Unverified' across all brands
    const [updatedCount] = await Domain.update(
      { status: 'Unverified' },
      {
        where: {
          domain_name: domain
        }
      }
    );

    if (updatedCount === 0) {
      console.log(`[API] ⚠ Domain not found in database: ${domain}`);
      return res.status(404).json({
        success: false,
        error: 'Domain not found in database',
        domain: domain
      });
    }

    console.log(`[API] ✓ Successfully set ${domain} to Unverified (${updatedCount} record(s) updated)`);

    // Log data access
    auditLogger.logDataAccess(req, 'domain-status-update', 'UPDATE', updatedCount, {
      domain,
      newStatus: 'Unverified'
    });

    res.json({
      success: true,
      message: `Domain ${domain} status set to Unverified`,
      domain: domain,
      updated_count: updatedCount
    });

  } catch (error: any) {
    console.error('[API] Error setting domain to Unverified:', error);
    auditLogger.logSystemAccess(req, 'ERROR_DOMAIN_STATUS_UPDATE', { error: error.message });
    res.status(500).json({ error: 'Internal server error' });
  }
};
