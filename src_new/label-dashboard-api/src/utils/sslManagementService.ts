import { spawn } from 'child_process';
import path from 'path';

/**
 * SSL Management Service
 * 
 * This service handles automatic SSL certificate management by connecting to the frontend server
 * and executing the add-ssl-domain.sh script when new domains are created for sublabels.
 */

interface SSLResult {
  success: boolean;
  message: string;
  output?: string;
  error?: string;
  note?: string; // Additional information about the operation
}

/**
 * Add a domain to the SSL certificate by executing the add-ssl-domain.sh script on the frontend server
 * Includes pre-check to avoid unnecessary operations on existing domains
 * @param domainName - The domain name to add to the SSL certificate
 * @returns Promise<SSLResult> - Result of the SSL operation
 */
export const addDomainToSSL = async (domainName: string): Promise<SSLResult> => {
  // Optional pre-check to see if domain might already exist
  try {
    const alreadyExists = await checkDomainInSSLCertificate(domainName);
    if (alreadyExists) {
      console.log(`[SSL] Domain ${domainName} appears to already exist in certificate, proceeding anyway to ensure it's current`);
    }
  } catch (checkError) {
    console.log(`[SSL] Pre-check failed for ${domainName}, proceeding with add operation`);
  }
  return new Promise((resolve) => {
    const frontendIP = process.env.FRONTEND_IP;
    const sshKeyPath = process.env.SSH_KEY_PATH;
    const sshUser = process.env.SSH_USER;
    const sslScriptPath = process.env.SSL_SCRIPT_PATH || '~/add-ssl-domain.sh';

    // Validate required environment variables
    if (!frontendIP) {
      resolve({
        success: false,
        message: 'FRONTEND_IP environment variable is not configured',
        error: 'Missing environment configuration'
      });
      return;
    }

    if (!sshKeyPath) {
      resolve({
        success: false,
        message: 'SSH_KEY_PATH environment variable is not configured',
        error: 'Missing SSH key configuration'
      });
      return;
    }

    if (!sshUser) {
      resolve({
        success: false,
        message: 'SSH_USER environment variable is not configured',
        error: 'Missing SSH user configuration'
      });
      return;
    }

    console.log(`[SSL] Attempting to add domain ${domainName} to SSL certificate on ${frontendIP}`);

    // Expand tilde in SSH key path
    const expandedKeyPath = sshKeyPath.startsWith('~/')
      ? path.join(process.env.HOME || '', sshKeyPath.slice(2))
      : sshKeyPath;

    // SSH command to execute the add-ssl-domain.sh script
    // The script path uses tilde (~) which SSH will expand to the remote user's home directory
    const sshCommand = [
      '-i', expandedKeyPath,
      '-o', 'StrictHostKeyChecking=no',
      '-o', 'UserKnownHostsFile=/dev/null',
      '-o', 'ConnectTimeout=30',
      `${sshUser}@${frontendIP}`,
      `${sslScriptPath} ${domainName}`
    ];

    console.log(`[SSL] Executing SSH command: ssh ${sshCommand.join(' ')}`);

    const sshProcess = spawn('ssh', sshCommand, {
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 300000 // 5 minute timeout
    });

    let stdout = '';
    let stderr = '';

    // Capture stdout
    sshProcess.stdout.on('data', (data) => {
      const output = data.toString();
      stdout += output;
      console.log(`[SSL] stdout: ${output.trim()}`);
    });

    // Capture stderr
    sshProcess.stderr.on('data', (data) => {
      const output = data.toString();
      stderr += output;
      console.log(`[SSL] stderr: ${output.trim()}`);
    });

    // Handle process completion
    sshProcess.on('close', (code) => {
      console.log(`[SSL] SSH process completed with exit code: ${code}`);
      
      // Check for specific success patterns or duplicate domain scenarios
      const outputLower = stdout.toLowerCase();
      const stderrLower = stderr.toLowerCase();
      
      // Common patterns that indicate the domain is already in the certificate
      const duplicatePatterns = [
        'domain already exists',
        'already present in certificate',
        'certificate already contains',
        'domain is already included',
        'no change needed',
        'certificate already up to date'
      ];
      
      const isDuplicateDomain = duplicatePatterns.some(pattern => 
        outputLower.includes(pattern) || stderrLower.includes(pattern)
      );
      
      if (code === 0) {
        resolve({
          success: true,
          message: `SSL certificate updated successfully for domain ${domainName}`,
          output: stdout
        });
      } else if (isDuplicateDomain) {
        // Treat duplicate domain as success since the desired outcome is achieved
        console.log(`[SSL] Domain ${domainName} already exists in SSL certificate - treating as success`);
        resolve({
          success: true,
          message: `SSL certificate already includes domain ${domainName}`,
          output: stdout,
          note: 'Domain was already present in certificate'
        });
      } else {
        resolve({
          success: false,
          message: `SSL certificate update failed for domain ${domainName}`,
          error: stderr || `Process exited with code ${code}`,
          output: stdout
        });
      }
    });

    // Handle process errors
    sshProcess.on('error', (error) => {
      console.error(`[SSL] SSH process error:`, error);
      resolve({
        success: false,
        message: `SSH connection failed for domain ${domainName}`,
        error: error.message
      });
    });

    // Handle timeout
    sshProcess.on('timeout', () => {
      console.error(`[SSL] SSH process timed out for domain ${domainName}`);
      sshProcess.kill('SIGKILL');
      resolve({
        success: false,
        message: `SSL certificate update timed out for domain ${domainName}`,
        error: 'Operation timed out after 5 minutes'
      });
    });
  });
};

/**
 * Validate domain name format before SSL operations
 * @param domainName - The domain name to validate
 * @returns boolean - True if domain is valid
 */
export const validateDomainForSSL = (domainName: string): boolean => {
  // Basic domain validation regex
  const domainRegex = /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;
  
  // Check format and length
  if (!domainRegex.test(domainName) || domainName.length > 253) {
    return false;
  }

  // Additional validation: must not start or end with hyphen
  const parts = domainName.split('.');
  for (const part of parts) {
    if (part.startsWith('-') || part.endsWith('-')) {
      return false;
    }
  }

  return true;
};

/**
 * Check if domain should be automatically added to SSL certificate
 * All valid domains that point to the correct IP should have SSL certificates
 * @param domainName - The domain name to check
 * @returns boolean - True if domain should be added to SSL
 */
export const shouldAutoAddToSSL = (domainName: string): boolean => {
  // Validate domain format first
  return validateDomainForSSL(domainName);
};

/**
 * Check if domain is a spindly.app subdomain (primary domain for auto-provisioning)
 * @param domainName - The domain name to check
 * @returns boolean - True if domain is a spindly.app subdomain
 */
export const isMeltRecordsSubdomain = (domainName: string): boolean => {
  const baseDomain = process.env.LIGHTSAIL_DOMAIN || 'spindly.app';
  return domainName.endsWith(`.${baseDomain}`) && domainName !== baseDomain;
};

/**
 * Check if a domain might already exist in the SSL certificate
 * This is a pre-check that can help avoid unnecessary SSL operations
 * @param domainName - The domain name to check
 * @returns Promise<boolean> - True if domain might already exist
 */
export const checkDomainInSSLCertificate = async (domainName: string): Promise<boolean> => {
  try {
    const frontendIP = process.env.FRONTEND_IP;
    const sshKeyPath = process.env.SSH_KEY_PATH;
    const sshUser = process.env.SSH_USER;
    
    if (!frontendIP || !sshKeyPath || !sshUser) {
      console.log(`[SSL Check] Missing environment configuration, skipping certificate check for ${domainName}`);
      return false;
    }
    
    // Expand tilde in SSH key path
    const expandedKeyPath = sshKeyPath.startsWith('~/') 
      ? path.join(process.env.HOME || '', sshKeyPath.slice(2))
      : sshKeyPath;
    
    return new Promise((resolve) => {
      const sshCommand = [
        '-i', expandedKeyPath,
        '-o', 'StrictHostKeyChecking=no',
        '-o', 'UserKnownHostsFile=/dev/null',
        '-o', 'ConnectTimeout=10',
        `${sshUser}@${frontendIP}`,
        `openssl x509 -in /etc/letsencrypt/live/*/cert.pem -text -noout | grep -i "${domainName}" || echo "not found"`
      ];
      
      const sshProcess = spawn('ssh', sshCommand, {
        stdio: ['pipe', 'pipe', 'pipe'],
        timeout: 30000 // 30 second timeout for check
      });
      
      let stdout = '';
      
      sshProcess.stdout.on('data', (data) => {
        stdout += data.toString();
      });
      
      sshProcess.on('close', (code) => {
        const found = !stdout.toLowerCase().includes('not found') && stdout.trim().length > 0;
        console.log(`[SSL Check] Domain ${domainName} certificate check: ${found ? 'FOUND' : 'NOT FOUND'}`);
        resolve(found);
      });
      
      sshProcess.on('error', () => {
        console.log(`[SSL Check] Error checking certificate for ${domainName}, assuming not found`);
        resolve(false);
      });
      
      sshProcess.on('timeout', () => {
        console.log(`[SSL Check] Timeout checking certificate for ${domainName}, assuming not found`);
        sshProcess.kill('SIGKILL');
        resolve(false);
      });
    });
  } catch (error) {
    console.log(`[SSL Check] Exception checking certificate for ${domainName}:`, error);
    return false;
  }
};

/**
 * Remove a domain from the SSL certificate by executing the remove-ssl-domain.sh script on the frontend server
 * @param domainName - The domain name to remove from the SSL certificate
 * @param force - Force removal even if it's the last domain (dangerous!)
 * @param noRenew - Skip immediate SSL renewal (just update renewal script)
 * @returns Promise<SSLResult> - Result of the SSL operation
 */
export const removeDomainFromSSL = async (domainName: string, force: boolean = false, noRenew: boolean = true): Promise<SSLResult> => {
  return new Promise((resolve) => {
    const frontendIP = process.env.FRONTEND_IP;
    const sshKeyPath = process.env.SSH_KEY_PATH;
    const sshUser = process.env.SSH_USER;
    const sslRemoveScriptPath = process.env.SSL_REMOVE_SCRIPT_PATH || '~/remove-ssl-domain.sh';

    // Validate required environment variables
    if (!frontendIP) {
      resolve({
        success: false,
        message: 'FRONTEND_IP environment variable is not configured',
        error: 'Missing environment configuration'
      });
      return;
    }

    if (!sshKeyPath) {
      resolve({
        success: false,
        message: 'SSH_KEY_PATH environment variable is not configured',
        error: 'Missing SSH key configuration'
      });
      return;
    }

    if (!sshUser) {
      resolve({
        success: false,
        message: 'SSH_USER environment variable is not configured',
        error: 'Missing SSH user configuration'
      });
      return;
    }

    console.log(`[SSL] Attempting to remove domain ${domainName} from SSL certificate on ${frontendIP}`);

    // Expand tilde in SSH key path
    const expandedKeyPath = sshKeyPath.startsWith('~/')
      ? path.join(process.env.HOME || '', sshKeyPath.slice(2))
      : sshKeyPath;

    // Build SSH command with optional --force and --no-renew flags
    const forceFlag = force ? ' --force' : '';
    const noRenewFlag = noRenew ? ' --no-renew' : '';
    const sshCommand = [
      '-i', expandedKeyPath,
      '-o', 'StrictHostKeyChecking=no',
      '-o', 'UserKnownHostsFile=/dev/null',
      '-o', 'ConnectTimeout=30',
      `${sshUser}@${frontendIP}`,
      `${sslRemoveScriptPath}${noRenewFlag}${forceFlag} ${domainName}`
    ];

    console.log(`[SSL] Executing SSH command: ssh ${sshCommand.join(' ')}`);

    const sshProcess = spawn('ssh', sshCommand, {
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 300000 // 5 minute timeout
    });

    let stdout = '';
    let stderr = '';

    // Capture stdout
    sshProcess.stdout.on('data', (data) => {
      const output = data.toString();
      stdout += output;
      console.log(`[SSL] stdout: ${output.trim()}`);
    });

    // Capture stderr
    sshProcess.stderr.on('data', (data) => {
      const output = data.toString();
      stderr += output;
      console.log(`[SSL] stderr: ${output.trim()}`);
    });

    // Handle process completion
    sshProcess.on('close', (code) => {
      console.log(`[SSL] SSH process completed with exit code: ${code}`);

      // Check for specific patterns that indicate domain wasn't found
      const outputLower = stdout.toLowerCase();
      const stderrLower = stderr.toLowerCase();

      const domainNotFoundPatterns = [
        'does not exist in the ssl',
        'domain not found',
        'not present in certificate'
      ];

      const isDomainNotFound = domainNotFoundPatterns.some(pattern =>
        outputLower.includes(pattern) || stderrLower.includes(pattern)
      );

      if (code === 0) {
        resolve({
          success: true,
          message: `SSL certificate updated successfully - domain ${domainName} removed`,
          output: stdout
        });
      } else if (isDomainNotFound) {
        // Treat "domain not found" as success since the desired outcome is achieved
        console.log(`[SSL] Domain ${domainName} was not in SSL certificate - treating as success`);
        resolve({
          success: true,
          message: `Domain ${domainName} was not in SSL certificate`,
          output: stdout,
          note: 'Domain was already absent from certificate'
        });
      } else {
        resolve({
          success: false,
          message: `Failed to remove domain ${domainName} from SSL certificate`,
          error: stderr || `Process exited with code ${code}`,
          output: stdout
        });
      }
    });

    // Handle process errors
    sshProcess.on('error', (error) => {
      console.error(`[SSL] SSH process error:`, error);
      resolve({
        success: false,
        message: `SSH connection failed while removing domain ${domainName}`,
        error: error.message
      });
    });

    // Handle timeout
    sshProcess.on('timeout', () => {
      console.error(`[SSL] SSH process timed out for domain ${domainName}`);
      sshProcess.kill('SIGKILL');
      resolve({
        success: false,
        message: `SSL certificate update timed out while removing domain ${domainName}`,
        error: 'Operation timed out after 5 minutes'
      });
    });
  });
};

/**
 * Trigger a fresh lego run using the current wrapper script's domains.
 *
 * After removing one or more domains from the SSL renewal wrapper (with --no-renew),
 * call this once to re-issue the certificate with exactly the remaining domains.
 * It reads the wrapper, substitutes `run` for `renew`, strips the pm2 restart tail,
 * and executes the result — mirroring what remove-ssl-domain.sh does internally.
 *
 * @returns Promise<SSLResult>
 */
export const triggerLegoRun = async (): Promise<SSLResult> => {
  return new Promise((resolve) => {
    const frontendIP = process.env.FRONTEND_IP;
    const sshKeyPath = process.env.SSH_KEY_PATH;
    const sshUser = process.env.SSH_USER;
    const sslWrapperPath = process.env.SSL_WRAPPER_PATH || '/home/bitnami/ssl-renew-wrapper.sh';

    if (!frontendIP || !sshKeyPath || !sshUser) {
      resolve({
        success: false,
        message: 'Missing SSH environment configuration',
        error: 'FRONTEND_IP, SSH_KEY_PATH, or SSH_USER not configured'
      });
      return;
    }

    const expandedKeyPath = sshKeyPath.startsWith('~/')
      ? path.join(process.env.HOME || '', sshKeyPath.slice(2))
      : sshKeyPath;

    // Read the lego renew line from the wrapper, convert to a `run` command,
    // strip any trailing pm2 restart (not needed for cert issuance), and execute.
    const remoteCmd =
      `grep -E 'lego.*--domains.*renew' ${sslWrapperPath} | head -n 1 | ` +
      `sed 's/renew[^&]*/run /' | sed 's/[[:space:]]*&&[[:space:]]*pm2[[:space:]].*$//' | bash`;

    const sshCommand = [
      '-i', expandedKeyPath,
      '-o', 'StrictHostKeyChecking=no',
      '-o', 'UserKnownHostsFile=/dev/null',
      '-o', 'ConnectTimeout=30',
      `${sshUser}@${frontendIP}`,
      remoteCmd
    ];

    console.log('[SSL] Triggering lego run to re-issue certificate with remaining domains');

    const sshProcess = spawn('ssh', sshCommand, {
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 300000 // 5 minute timeout
    });

    let stdout = '';
    let stderr = '';

    sshProcess.stdout.on('data', (data) => {
      const output = data.toString();
      stdout += output;
      console.log(`[SSL] stdout: ${output.trim()}`);
    });

    sshProcess.stderr.on('data', (data) => {
      const output = data.toString();
      stderr += output;
      console.log(`[SSL] stderr: ${output.trim()}`);
    });

    sshProcess.on('close', (code) => {
      console.log(`[SSL] lego run completed with exit code: ${code}`);
      if (code === 0) {
        resolve({
          success: true,
          message: 'Certificate re-issued successfully with remaining domains',
          output: stdout
        });
      } else {
        resolve({
          success: false,
          message: 'lego run failed — certificate may not have been re-issued',
          error: stderr || `Process exited with code ${code}`,
          output: stdout
        });
      }
    });

    sshProcess.on('error', (error) => {
      console.error('[SSL] SSH process error during lego run:', error);
      resolve({ success: false, message: 'SSH connection failed during lego run', error: error.message });
    });

    sshProcess.on('timeout', () => {
      console.error('[SSL] lego run timed out');
      sshProcess.kill('SIGKILL');
      resolve({ success: false, message: 'lego run timed out', error: 'Operation timed out after 5 minutes' });
    });
  });
};

/**
 * Log SSL operation result for debugging and monitoring
 * @param domainName - The domain name
 * @param result - The SSL operation result
 */
export const logSSLOperation = (domainName: string, result: SSLResult): void => {
  const timestamp = new Date().toISOString();
  const status = result.success ? 'SUCCESS' : 'FAILED';
  
  console.log(`[SSL] ${timestamp} - ${status} - Domain: ${domainName} - ${result.message}`);
  
  if (result.note) {
    console.log(`[SSL] Note: ${result.note}`);
  }
  
  if (result.error) {
    console.error(`[SSL] Error details: ${result.error}`);
  }
  
  if (result.output) {
    console.log(`[SSL] Output: ${result.output}`);
  }
};