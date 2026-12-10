import dotenv from 'dotenv';
dotenv.config();

import express from 'express';
import cors from 'cors';
import { v4 as uuidv4 } from 'uuid';
import { spawn, ChildProcess } from 'child_process';
import path from 'path';
import fs from 'fs';
import os from 'os';
import http from 'http';
import { buildSystemPrompt } from './system-prompt';

const app = express();
const PORT = parseInt(process.env.PORT || '4000', 10);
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

  console.log(`[Chat] Received message: "${message?.substring(0, 50)}..."`);

  if (!authHeader) {
    console.log('[Chat] No auth token');
    return res.status(401).json({ error: 'No authorization token provided' });
  }

  if (!message) {
    return res.status(400).json({ error: 'No message provided' });
  }

  const token = authHeader.replace('Bearer ', '');

  // Validate token by fetching user context
  console.log('[Chat] Validating token...');
  const userContext = await fetchUserContext(token);
  if (!userContext) {
    console.log('[Chat] Token validation failed');
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
  console.log(`[Chat] User: ${userContext.name}, Admin: ${userContext.isAdmin}`);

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
  res.flushHeaders();

  // Build system prompt
  const systemPrompt = buildSystemPrompt(API_BASE_URL, userContext);

  // Write MCP config to temp file — gives Claude access to dashboard API tools
  const mcpServerPath = path.resolve(__dirname, '..', 'mcp-server.js');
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
  const mcpConfigPath = path.join(os.tmpdir(), `ai-chat-mcp-${sessionKey}.json`);
  fs.writeFileSync(mcpConfigPath, JSON.stringify(mcpConfig));
  console.log(`[Chat] MCP server path: ${mcpServerPath}`);
  console.log(`[Chat] MCP config written to: ${mcpConfigPath}`);

  // Write everything to a temp shell script to avoid Windows shell escaping issues
  // with multi-line system prompts and special characters
  const scriptPath = path.join(os.tmpdir(), `ai-chat-run-${sessionKey}.sh`);
  const escapedMessage = message.replace(/'/g, "'\\''");
  const escapedSystemPrompt = systemPrompt.replace(/'/g, "'\\''");

  // Convert Windows paths to forward slashes for shell script
  const mcpConfigPathUnix = mcpConfigPath.replace(/\\/g, '/');

  let scriptContent = `#!/bin/sh\nunset CLAUDECODE\nclaude -p '${escapedMessage}' --output-format stream-json --model sonnet --max-turns 5 --system-prompt '${escapedSystemPrompt}' --mcp-config '${mcpConfigPathUnix}' --allowedTools 'mcp__dashboard-api__api_get,mcp__dashboard-api__search_pages'`;

  // Resume existing conversation
  if (session.claudeSessionId) {
    scriptContent += ` --resume '${session.claudeSessionId}'`;
  }

  fs.writeFileSync(scriptPath, scriptContent);

  console.log(`[Chat] Spawning claude via script: ${scriptPath}`);

  let claudeProcess: ChildProcess;
  try {
    // Remove CLAUDECODE env var to prevent "nested session" error
    const cleanEnv = { ...process.env };
    delete cleanEnv.CLAUDECODE;

    claudeProcess = spawn('sh', [scriptPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: cleanEnv,
      windowsHide: true
    });
  } catch (err: any) {
    console.error(`[Chat] Failed to spawn claude:`, err.message);
    res.write(`data: ${JSON.stringify({ type: 'error', content: 'Failed to start AI process' })}\n\n`);
    res.end();
    return;
  }

  console.log(`[Chat] Claude process spawned (PID: ${claudeProcess.pid})`);

  let stdoutBuffer = '';
  let gotAnyOutput = false;

  claudeProcess.stdout?.on('data', (data: Buffer) => {
    const raw = data.toString();
    if (!gotAnyOutput) {
      console.log(`[Chat] First stdout chunk received (${raw.length} bytes)`);
      gotAnyOutput = true;
    }

    stdoutBuffer += raw;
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
            console.log(`[Chat] Session ID captured: ${msg.session_id}`);
          }
          // Send final result
          if (msg.result) {
            res.write(`data: ${JSON.stringify({ type: 'result', content: msg.result })}\n\n`);
          }
        } else if (msg.type === 'error') {
          console.error(`[Chat] Claude error:`, msg);
          res.write(`data: ${JSON.stringify({ type: 'error', content: msg.error?.message || 'Unknown error' })}\n\n`);
        } else {
          // Log other message types for debugging
          console.log(`[Chat] Other msg type: ${msg.type}/${msg.subtype || ''}`);
        }
      } catch {
        // Not valid JSON line — log it for debugging
        if (trimmed.length > 0) {
          console.log(`[Chat] Non-JSON stdout: ${trimmed.substring(0, 200)}`);
        }
      }
    }
  });

  claudeProcess.stderr?.on('data', (data: Buffer) => {
    const text = data.toString().trim();
    if (text) {
      console.error(`[Chat] Claude stderr: ${text}`);
    }
  });

  claudeProcess.on('close', (code) => {
    console.log(`[Chat] Claude process exited (code: ${code})`);
    // Clean up temp files
    try { fs.unlinkSync(mcpConfigPath); } catch {}
    try { fs.unlinkSync(scriptPath); } catch {}

    res.write(`data: ${JSON.stringify({ type: 'done' })}\n\n`);
    res.end();
  });

  claudeProcess.on('error', (err) => {
    console.error(`[Chat] Claude process error:`, err.message);
    res.write(`data: ${JSON.stringify({ type: 'error', content: err.message })}\n\n`);
    res.end();
  });

  // Handle client disconnect
  req.on('close', () => {
    console.log(`[Chat] Client disconnected`);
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
