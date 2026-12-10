import { spawn, ChildProcess } from 'child_process';
import { EventEmitter } from 'events';

interface ClaudeMessage {
  type: string;
  subtype?: string;
  content?: string;
  tool_name?: string;
  tool_input?: any;
  tool_use_id?: string;
  result?: string;
  is_error?: boolean;
  session_id?: string;
}

export class ClaudeSession extends EventEmitter {
  private process: ChildProcess | null = null;
  private sessionId: string;
  private systemPrompt: string;
  private apiBaseUrl: string;
  private authToken: string;
  private buffer: string = '';
  private isProcessing: boolean = false;

  constructor(sessionId: string, systemPrompt: string, apiBaseUrl: string, authToken: string) {
    super();
    this.sessionId = sessionId;
    this.systemPrompt = systemPrompt;
    this.apiBaseUrl = apiBaseUrl;
    this.authToken = authToken;
  }

  async sendMessage(message: string): Promise<void> {
    if (this.isProcessing) {
      this.emit('error', 'Still processing previous message');
      return;
    }

    this.isProcessing = true;
    this.buffer = '';

    // Each message spawns a new claude process with conversation context managed via --resume
    const args = [
      '-p', message,
      '--output-format', 'stream-json',
      '--model', 'sonnet',
      '--max-turns', '5',
      '--allowedTools', 'mcp__dashboard-api__api_request,mcp__dashboard-api__search_pages',
    ];

    // Resume existing conversation if we have a session
    if (this.process !== null) {
      args.push('--resume', '--continue');
    }

    // Add system prompt on first message
    args.push('--system-prompt', this.systemPrompt);

    // Add MCP server config for the dashboard API
    const mcpConfig = JSON.stringify({
      'dashboard-api': {
        command: 'node',
        args: [require('path').join(__dirname, 'mcp-server.js')],
        env: {
          API_BASE_URL: this.apiBaseUrl,
          AUTH_TOKEN: this.authToken
        }
      }
    });
    args.push('--mcp-config', mcpConfig);

    try {
      this.process = spawn('claude', args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: true
      });

      this.process.stdout?.on('data', (data: Buffer) => {
        this.buffer += data.toString();
        this.processBuffer();
      });

      this.process.stderr?.on('data', (data: Buffer) => {
        const errText = data.toString().trim();
        if (errText) {
          console.error(`[Session ${this.sessionId}] stderr:`, errText);
        }
      });

      this.process.on('close', (code) => {
        this.isProcessing = false;
        // Process any remaining buffer
        this.processBuffer();
        this.emit('done', { code });
      });

      this.process.on('error', (err) => {
        this.isProcessing = false;
        this.emit('error', err.message);
      });
    } catch (err: any) {
      this.isProcessing = false;
      this.emit('error', err.message);
    }
  }

  private processBuffer(): void {
    const lines = this.buffer.split('\n');
    // Keep the last potentially incomplete line in the buffer
    this.buffer = lines.pop() || '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;

      try {
        const msg: ClaudeMessage = JSON.parse(trimmed);
        this.handleMessage(msg);
      } catch {
        // Not valid JSON, skip
      }
    }
  }

  private handleMessage(msg: ClaudeMessage): void {
    switch (msg.type) {
      case 'assistant':
        if (msg.subtype === 'text') {
          this.emit('text', msg.content || '');
        }
        break;
      case 'result':
        this.emit('result', {
          content: msg.content || msg.result || '',
          sessionId: msg.session_id
        });
        break;
      case 'error':
        this.emit('error', msg.content || 'Unknown error');
        break;
    }
  }

  destroy(): void {
    if (this.process) {
      this.process.kill();
      this.process = null;
    }
    this.removeAllListeners();
  }
}
