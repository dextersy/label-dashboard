import { ChildProcessWithoutNullStreams, spawn, spawnSync } from 'child_process';
import path from 'path';

// In development the service runs from TypeScript, so the MCP server needs ts-node too
const MCP_SERVER_ARGS = __filename.endsWith('.ts')
  ? ['-r', require.resolve('ts-node/register/transpile-only'), path.join(__dirname, 'mcp-server.ts')]
  : [path.join(__dirname, 'mcp-server.js')];

/**
 * The only thing Claude can do is look up what lookups.ts allows. It gets no built-in tools (such as
 * Bash) or local settings, because its input contains user-entered text. Keep it that way.
 *
 * These options don't cover files mentioned in the prompt itself. See claudeEnv() and withoutFileMentions().
 */
export function lookupArgs(lookupSet: 'press' | 'chat'): string[] {
  // The token is passed by variable name, because other users on the server can see command lines
  const mcpConfig = JSON.stringify({
    mcpServers: {
      dashboard: {
        command: process.execPath,
        args: MCP_SERVER_ARGS,
        env: {
          API_BASE_URL: '${DASHBOARD_API_URL}',
          AUTH_TOKEN: '${DASHBOARD_TOKEN}',
          LOOKUP_SET: lookupSet,
          // ts-node looks for this in the current folder, which is a temp folder here
          TS_NODE_PROJECT: path.join(__dirname, '..', 'tsconfig.json'),
        },
      },
    },
  });
  return [
    '--tools', '',
    '--strict-mcp-config',
    '--mcp-config', mcpConfig,
    '--allowedTools', 'mcp__dashboard__get',
    '--setting-sources', '',
  ];
}

export function claudeEnv(apiBaseUrl: string, token: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, DASHBOARD_API_URL: apiBaseUrl, DASHBOARD_TOKEN: token };
  delete env.CLAUDECODE;
  delete env.CLAUDE_CODE_SSE_PORT;
  delete env.CLAUDE_CODE_ENTRYPOINT;
  // An empty key in .env means "use the claude login"
  if (!env.ANTHROPIC_API_KEY) delete env.ANTHROPIC_API_KEY;
  // Otherwise the CLI adds the contents of any file mentioned as "@/some/path" to the prompt, even without tools
  env.CLAUDE_CODE_DISABLE_ATTACHMENTS = '1';
  env.CLAUDE_CODE_DISABLE_FILE_MENTIONS = '1';
  return env;
}

/**
 * Separates the "@" from paths, so the CLI doesn't see a file mention. A second layer for claudeEnv(), in case
 * the server's CLI version ignores those settings. Emails and @handles stay as they are.
 */
export function withoutFileMentions(prompt: string): string {
  return prompt.replace(/@(?=["'~.]|\S*[/\\])/g, '@ ');
}

/**
 * Starts the Claude CLI. Use a temp folder as cwd, so that no project CLAUDE.md is picked up.
 *
 * Windows can't start an npm-installed `claude` directly (it is a script, not an .exe), so go through
 * Git Bash. The command is passed in a variable because bash.exe would mangle its quotes.
 */
export function spawnClaude(args: string[], env: NodeJS.ProcessEnv, cwd: string): ChildProcessWithoutNullStreams {
  const claude = process.env.CLAUDE_PATH || 'claude';
  if (process.platform !== 'win32') return spawn(claude, args, { cwd, env });

  const quoted = [claude, ...args].map(arg => `'${arg.replace(/'/g, `'\\''`)}'`).join(' ');
  return spawn('C:\\Program Files\\Git\\usr\\bin\\bash.exe', ['-c', 'eval "$CLAUDE_COMMAND"'], {
    cwd,
    env: { ...env, CLAUDE_COMMAND: quoted, MSYS_NO_PATHCONV: '1' },
    windowsHide: true,
  });
}

export function killClaude(proc: ChildProcessWithoutNullStreams): void {
  // Killing Git Bash alone would leave Claude running
  if (process.platform === 'win32' && proc.pid) spawnSync('taskkill', ['/pid', String(proc.pid), '/T', '/F']);
  else proc.kill('SIGKILL');
}
