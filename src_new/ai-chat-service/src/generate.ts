import { spawn } from 'child_process';
import os from 'os';

const TIMEOUT_MS = 90 * 1000;

const SYSTEM_PROMPT =
  'You write copy for a music label dashboard. Reply with only the requested text: ' +
  'no preamble, no commentary, no follow-up questions and no code fences.';

/**
 * Runs the Claude CLI once and returns its text reply.
 *
 * The prompt contains user-entered text (bios, liner notes, instructions), so Claude gets
 * no tools, no MCP servers and no local settings, and the prompt goes in through stdin
 * rather than a shell command.
 */
export function generateText(prompt: string): Promise<string> {
  const args = [
    '-p',
    '--output-format', 'json',
    '--model', process.env.GENERATE_MODEL || 'sonnet',
    '--tools', '',
    '--strict-mcp-config',
    '--setting-sources', '',
    '--no-session-persistence',
    '--system-prompt', SYSTEM_PROMPT,
  ];

  const env = { ...process.env };
  delete env.CLAUDECODE;
  delete env.CLAUDE_CODE_SSE_PORT;
  delete env.CLAUDE_CODE_ENTRYPOINT;
  delete env.AI_SERVICE_SECRET;
  // An empty key in .env means "use the claude login"
  if (!env.ANTHROPIC_API_KEY) delete env.ANTHROPIC_API_KEY;

  return new Promise((resolve, reject) => {
    // Runs in the temp folder so no project CLAUDE.md is picked up
    const proc = spawn(process.env.CLAUDE_PATH || 'claude', args, { cwd: os.tmpdir(), env });
    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      proc.kill('SIGKILL');
    }, TIMEOUT_MS);

    proc.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    proc.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    // Claude can exit before reading the prompt (e.g. not logged in); "close" reports that
    proc.stdin.on('error', () => {});

    proc.on('error', err => {
      clearTimeout(timer);
      reject(new Error(`Could not start the Claude CLI: ${err.message}`));
    });

    proc.on('close', code => {
      clearTimeout(timer);
      if (timedOut) return reject(new Error(`Claude CLI timed out after ${TIMEOUT_MS / 1000}s`));

      let output: any;
      try {
        output = JSON.parse(stdout);
      } catch {
        return reject(new Error(`Claude CLI exited with code ${code}: ${(stderr || stdout).substring(0, 500)}`));
      }
      // Failures such as a missing login are also reported in "result", so check is_error first
      if (code !== 0 || output.is_error || typeof output.result !== 'string' || !output.result.trim()) {
        return reject(new Error(`Claude CLI failed (code ${code}): ${String(output.result || output.subtype).substring(0, 500)}`));
      }
      resolve(output.result.trim().replace(/^```\w*\s*\n/, '').replace(/\n```$/, '').trim());
    });

    proc.stdin.end(prompt);
  });
}
