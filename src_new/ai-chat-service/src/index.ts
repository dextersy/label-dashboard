import express from 'express';
import cors from 'cors';
import { v4 as uuidv4 } from 'uuid';
import { spawn, ChildProcess } from 'child_process';
import path from 'path';
import http from 'http';
import { buildSystemPrompt } from './system-prompt';

const app = express();
const PORT = 4000;
const API_BASE_URL = process.env.API_BASE_URL || 'http://localhost:3000/api';

app.use(cors());
app.use(express.json());

// Store conversation session IDs (Claude CLI --resume sessions)
// Map: frontendSessionId -> { claudeSessionId, lastActivity }
const sessions = new Map<string, { claudeSessionId: string | null; lastActivity: number }>();

// Clean up stale sessions every 30 minutes
setInterval(() => {
  const thirtyMinutesAgo = Date.now() - 30 * 60 * 1000;
  for (const [id, session] of sessions) {
    if (session.lastActivity < thirtyMinutesAgo) {
      sessions.delete(id);
    }
  }
}, 30 * 60 * 1000);

// Fetch user context from the main API using their token
async function fetchUserContext(token: string): Promise<{ name: string; isAdmin: boolean; brandName: string } | null> {
  return new Promise((resolve) => {
    const url = new URL(`${API_BASE_URL}/auth/me`);
    const client = url.protocol === 'https:' ? require('https') : http;

    const req = client.get(url.toString(), {
      headers: { 'Authorization': `Bearer ${token}` },
      timeout: 5000
    }, (res: any) => {
      let data = '';
      res.on('data', (chunk: Buffer) => { data += chunk.toString(); });
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          if (parsed.user) {
            resolve({
              name: `${parsed.user.first_name || ''} ${parsed.user.last_name || ''}`.trim() || parsed.user.username,
              isAdmin: parsed.user.is_admin || false,
              brandName: parsed.brandName || 'Label Dashboard'
            });
          } else {
            resolve(null);
          }
        } catch {
          resolve(null);
        }
      });
    });

    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
  });
}

// POST /chat - Send a message and get a streamed response
app.post('/chat', async (req, res) => {
  const { message, sessionId: frontendSessionId } = req.body;
  const authHeader = req.headers.authorization;

  if (!authHeader) {
    return res.status(401).json({ error: 'No authorization token provided' });
  }

  if (!message) {
    return res.status(400).json({ error: 'No message provided' });
  }

  const token = authHeader.replace('Bearer ', '');

  // Validate token by fetching user context
  const userContext = await fetchUserContext(token);
  if (!userContext) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }

  // Get or create session
  let sessionKey = frontendSessionId || uuidv4();
  if (!sessions.has(sessionKey)) {
    sessions.set(sessionKey, { claudeSessionId: null, lastActivity: Date.now() });
  }
  const session = sessions.get(sessionKey)!;
  session.lastActivity = Date.now();

  // Set up SSE
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Session-Id', sessionKey);

  // Build Claude CLI args
  const systemPrompt = buildSystemPrompt(API_BASE_URL, userContext);

  const mcpServerPath = path.join(__dirname, 'mcp-server.js');
  const mcpConfig = {
    mcpServers: {
      'dashboard-api': {
        command: 'node',
        args: [mcpServerPath],
        env: {
          API_BASE_URL: API_BASE_URL,
          AUTH_TOKEN: token
        }
      }
    }
  };

  // Write MCP config to a temp file
  const fs = require('fs');
  const os = require('os');
  const configPath = path.join(os.tmpdir(), `mcp-${sessionKey}.json`);
  fs.writeFileSync(configPath, JSON.stringify(mcpConfig));

  const args = [
    '-p', message,
    '--output-format', 'stream-json',
    '--model', 'sonnet',
    '--max-turns', '5',
    '--system-prompt', systemPrompt,
    '--mcp-config', configPath,
  ];

  // Resume existing conversation
  if (session.claudeSessionId) {
    args.push('--resume', session.claudeSessionId);
  }

  let claudeProcess: ChildProcess;
  try {
    claudeProcess = spawn('claude', args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: true,
      env: { ...process.env }
    });
  } catch (err: any) {
    res.write(`data: ${JSON.stringify({ type: 'error', content: 'Failed to start AI process' })}\n\n`);
    res.end();
    return;
  }

  let stdoutBuffer = '';

  claudeProcess.stdout?.on('data', (data: Buffer) => {
    stdoutBuffer += data.toString();
    const lines = stdoutBuffer.split('\n');
    stdoutBuffer = lines.pop() || '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;

      try {
        const msg = JSON.parse(trimmed);

        if (msg.type === 'assistant' && msg.subtype === 'text') {
          res.write(`data: ${JSON.stringify({ type: 'text', content: msg.content })}\n\n`);
        } else if (msg.type === 'result') {
          // Capture session ID for resume
          if (msg.session_id) {
            session.claudeSessionId = msg.session_id;
          }
          // Send final result
          if (msg.result) {
            res.write(`data: ${JSON.stringify({ type: 'result', content: msg.result })}\n\n`);
          }
        } else if (msg.type === 'error') {
          res.write(`data: ${JSON.stringify({ type: 'error', content: msg.error?.message || 'Unknown error' })}\n\n`);
        }
      } catch {
        // Not valid JSON line, skip
      }
    }
  });

  claudeProcess.stderr?.on('data', (data: Buffer) => {
    const text = data.toString().trim();
    if (text) {
      console.error(`[Claude stderr] ${text}`);
    }
  });

  claudeProcess.on('close', () => {
    // Clean up temp config
    try { fs.unlinkSync(configPath); } catch {}

    res.write(`data: ${JSON.stringify({ type: 'done' })}\n\n`);
    res.end();
  });

  claudeProcess.on('error', (err) => {
    res.write(`data: ${JSON.stringify({ type: 'error', content: err.message })}\n\n`);
    res.end();
  });

  // Handle client disconnect
  req.on('close', () => {
    claudeProcess.kill();
  });
});

// POST /chat/reset - Reset a session (start fresh)
app.post('/chat/reset', (req, res) => {
  const { sessionId } = req.body;
  if (sessionId && sessions.has(sessionId)) {
    sessions.delete(sessionId);
  }
  res.json({ success: true });
});

// Health check
app.get('/health', (req, res) => {
  res.json({ status: 'ok', service: 'ai-chat-service' });
});

app.listen(PORT, () => {
  console.log(`AI Chat Service running on port ${PORT}`);
  console.log(`API Base URL: ${API_BASE_URL}`);
});
