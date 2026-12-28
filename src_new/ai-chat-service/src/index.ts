import dotenv from 'dotenv';
dotenv.config();

import express from 'express';
import cors from 'cors';
import { v4 as uuidv4, validate as isUuid } from 'uuid';
import path from 'path';
import fs from 'fs';
import os from 'os';
import http from 'http';
import { timingSafeEqual } from 'crypto';
import { buildSystemPrompt, CHAT_WORKSPACE } from './system-prompt';
import { generateText } from './generate';

const app = express();
const PORT = parseInt(process.env.PORT || '4000', 10);
// Local only by default: /chat gives Claude a Bash tool
const HOST = process.env.HOST || '127.0.0.1';
const API_BASE_URL = process.env.API_BASE_URL || 'http://localhost:3000/api';

app.use(cors({
  exposedHeaders: ['X-Session-Id']
}));
app.use(express.json({ limit: '1mb' }));

// Temporary toggle: AI chat is only for admins of this brand. The dashboard hides the button
// with the same check in ai-chat.service.ts.
const AI_CHAT_BRAND_ID = 1;

// ─── Session storage ───
// Each session stores the Claude CLI session ID for --resume.
// Context is retained across messages via Claude's built-in session resume.
interface Session {
  claudeSessionId: string | null;
  userId: number;  // Track which user owns this session
  lastActivity: number;
}

const sessions = new Map<string, Session>();

// Clean up stale sessions every 30 minutes
setInterval(() => {
  const thirtyMinutesAgo = Date.now() - 30 * 60 * 1000;
  for (const [id, session] of sessions) {
    if (session.lastActivity < thirtyMinutesAgo) {
      sessions.delete(id);
    }
  }
}, 30 * 60 * 1000);

// ─── Fetch user context ───

async function fetchUserContext(token: string): Promise<{ id: number; brandId: number; name: string; isAdmin: boolean; isSuperadmin: boolean; hasEventAccess: boolean; brandName: string } | null> {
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
              id: parsed.user.id,
              brandId: parsed.user.brand_id,
              name: `${parsed.user.first_name || ''} ${parsed.user.last_name || ''}`.trim() || parsed.user.username,
              isAdmin: parsed.user.is_admin || false,
              isSuperadmin: parsed.user.is_superadmin || false,
              hasEventAccess: (parsed.user.event_access || []).length > 0,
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

// ─── POST /chat ───
// Each message spawns `claude -p` with --resume to retain conversation context.
// Uses node-pty so Claude CLI thinks it has a real terminal (required for
// --output-format stream-json to work properly).
// No MCP — Claude uses Bash + curl to call the dashboard API directly.

app.post('/chat', async (req, res) => {
  const { message, sessionId: frontendSessionId } = req.body;
  const authHeader = req.headers.authorization;

  console.log(`[Chat] Received message: "${message?.substring(0, 50)}..."`);

  if (!authHeader) {
    return res.status(401).json({ error: 'No authorization token provided' });
  }
  if (!message) {
    return res.status(400).json({ error: 'No message provided' });
  }

  // The session ID becomes part of a shell command and file names below
  if (frontendSessionId && !isUuid(frontendSessionId)) {
    return res.status(400).json({ error: 'Invalid session ID' });
  }

  const token = authHeader.replace('Bearer ', '');

  const userContext = await fetchUserContext(token);
  if (!userContext) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
  if (!userContext.isAdmin || userContext.brandId !== AI_CHAT_BRAND_ID) {
    return res.status(403).json({ error: 'AI chat is not available for your account' });
  }
  console.log(`[Chat] User: ${userContext.name}, Admin: ${userContext.isAdmin}`);

  // Get or create session — invalidate if the user changed (security: prevent token leaking)
  const sessionKey = frontendSessionId || uuidv4();
  const existing = sessions.get(sessionKey);
  if (existing && existing.userId !== userContext.id) {
    console.log(`[Chat] User changed on session ${sessionKey.substring(0, 8)} — resetting`);
    sessions.delete(sessionKey);
  }
  if (!sessions.has(sessionKey)) {
    sessions.set(sessionKey, { claudeSessionId: null, userId: userContext.id, lastActivity: Date.now() });
  }
  const session = sessions.get(sessionKey)!;
  session.lastActivity = Date.now();
  console.log(`[Chat] Session: ${sessionKey.substring(0, 8)}, resume: ${session.claudeSessionId ? 'yes' : 'no'}`);

  // Set up SSE
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Session-Id', sessionKey);
  res.flushHeaders();

  // Build system prompt
  const systemPrompt = buildSystemPrompt(API_BASE_URL, token, userContext);

  // Write system prompt and message to temp files to avoid shell escaping
  const promptPath = path.join(os.tmpdir(), `ai-chat-prompt-${sessionKey}.txt`);
  const msgPath = path.join(os.tmpdir(), `ai-chat-msg-${sessionKey}.txt`);
  fs.writeFileSync(promptPath, systemPrompt);
  fs.writeFileSync(msgPath, message);
  const promptPathUnix = promptPath.replace(/\\/g, '/');
  const msgPathUnix = msgPath.replace(/\\/g, '/');

  // Build the claude command
  let cmd = `unset CLAUDECODE CLAUDE_CODE_SSE_PORT CLAUDE_CODE_ENTRYPOINT; claude -p "$(cat '${msgPathUnix}')" --output-format stream-json --verbose --model haiku --max-turns 3 --allowedTools 'Bash' --system-prompt "$(cat '${promptPathUnix}')"`;

  // Resume existing conversation for context retention
  if (session.claudeSessionId) {
    cmd += ` --resume '${session.claudeSessionId}'`;
    console.log(`[Chat] Resuming session`);
  }

  // Clean env
  const cleanEnv: Record<string, string> = {};
  for (const [key, val] of Object.entries(process.env)) {
    if (val !== undefined && key !== 'CLAUDECODE' && key !== 'CLAUDE_CODE_SSE_PORT' && key !== 'CLAUDE_CODE_ENTRYPOINT') {
      cleanEnv[key] = val;
    }
  }
  cleanEnv['DASHBOARD_TOKEN'] = token;

  const shell = process.platform === 'win32'
    ? 'C:\\Program Files\\Git\\usr\\bin\\bash.exe'
    : '/bin/sh';

  console.log(`[Chat] Spawning claude -p...`);

  let proc: any;
  try {
    // Loaded here because it is an optional native module that only chat needs
    const pty = require('node-pty');
    proc = pty.spawn(shell, ['-c', cmd], {
      name: 'xterm-256color',
      cols: 32000,
      rows: 50,
      cwd: CHAT_WORKSPACE,
      env: cleanEnv
    });
  } catch (err: any) {
    console.error(`[Chat] Failed to spawn:`, err.message);
    res.write(`data: ${JSON.stringify({ type: 'error', content: 'Failed to start AI process' })}\n\n`);
    res.end();
    return;
  }

  console.log(`[Chat] Claude spawned (PID: ${proc.pid})`);

  let outputBuffer = '';

  proc.onData((raw: string) => {
    // Strip ANSI escape codes
    const cleaned = raw
      .replace(/\x1B\[[0-9;?]*[a-zA-Z]/g, '')
      .replace(/\x1B\][^\x07\x1B]*[\x07]/g, '')
      .replace(/\x1B\(B/g, '')
      .replace(/\r/g, '');

    outputBuffer += cleaned;
    const lines = outputBuffer.split('\n');
    outputBuffer = lines.pop() || '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;

      try {
        const msg = JSON.parse(trimmed);

        if (msg.type === 'assistant' && msg.message?.content) {
          for (const block of msg.message.content) {
            if (block.type === 'text' && block.text) {
              res.write(`data: ${JSON.stringify({ type: 'text', content: block.text })}\n\n`);
            } else if (block.type === 'tool_use') {
              console.log(`[Chat] Tool call: ${block.name} ${JSON.stringify(block.input).substring(0, 300)}`);
            }
          }
        } else if (msg.type === 'result') {
          if (msg.session_id) {
            session.claudeSessionId = msg.session_id;
            console.log(`[Chat] Session ID captured for resume`);
          }
          if (msg.result) {
            res.write(`data: ${JSON.stringify({ type: 'result', content: msg.result })}\n\n`);
          }
        } else if (msg.type === 'error') {
          console.error(`[Chat] Claude error:`, msg.error?.message || msg);
          res.write(`data: ${JSON.stringify({ type: 'error', content: msg.error?.message || 'Unknown error' })}\n\n`);
        } else {
          // Log non-content messages for debugging
          if (msg.type === 'system' && msg.subtype === 'init') {
            const mcpStatuses = (msg.mcp_servers || []).map((s: any) => `${s.name}:${s.status}`);
            console.log(`[Chat] MCP servers: ${mcpStatuses.join(', ')}`);
          }
          if (msg.type === 'user' && msg.tool_use_result) {
            // Log tool call results (API responses, errors)
            const result = typeof msg.tool_use_result === 'string'
              ? msg.tool_use_result.substring(0, 300)
              : JSON.stringify(msg.tool_use_result).substring(0, 300);
            console.log(`[Chat] Tool result: ${result}`);
          } else if (msg.type === 'assistant' && msg.message?.content) {
            // Log tool use requests (what Claude is calling)
            for (const block of msg.message.content) {
              if (block.type === 'tool_use') {
                console.log(`[Chat] Tool call: ${block.name} ${JSON.stringify(block.input).substring(0, 200)}`);
              }
            }
          }
          console.log(`[Chat] Stream: ${msg.type}/${msg.subtype || ''}`);
        }
      } catch {
        // Not JSON — ignore (PTY control sequences, etc.)
      }
    }
  });

  proc.onExit(({ exitCode }: { exitCode: number }) => {
    console.log(`[Chat] Claude exited (code: ${exitCode})`);
    // Clean up temp files
    try { fs.unlinkSync(promptPath); } catch {}
    try { fs.unlinkSync(msgPath); } catch {}

    res.write(`data: ${JSON.stringify({ type: 'done' })}\n\n`);
    res.end();
  });

  // Handle client disconnect
  req.on('close', () => {
    console.log(`[Chat] Client disconnected`);
    try { proc.kill(); } catch {}
  });
});

// ─── POST /chat/reset ───

app.post('/chat/reset', (req, res) => {
  const { sessionId } = req.body;
  if (sessionId && sessions.has(sessionId)) {
    sessions.delete(sessionId);
  }
  res.json({ success: true });
});

// ─── POST /generate ───
// One-off text generation for the dashboard API (press releases). The caller proves itself
// with AI_SERVICE_SECRET, and does its own user checks and rate limiting.

const MAX_CONCURRENT_GENERATIONS = 3; // each one is a separate Claude CLI process
let activeGenerations = 0;

function hasValidSecret(req: express.Request): boolean {
  const expected = Buffer.from(process.env.AI_SERVICE_SECRET || '');
  const given = Buffer.from(req.get('X-AI-Service-Secret') || '');
  return expected.length > 0 && expected.length === given.length && timingSafeEqual(expected, given);
}

app.post('/generate', async (req, res) => {
  if (!hasValidSecret(req)) {
    return res.status(401).json({ error: 'Invalid service secret' });
  }
  const { prompt } = req.body;
  if (typeof prompt !== 'string' || !prompt.trim()) {
    return res.status(400).json({ error: 'No prompt provided' });
  }
  if (activeGenerations >= MAX_CONCURRENT_GENERATIONS) {
    return res.status(503).json({ error: 'Too many generations in progress' });
  }

  activeGenerations++;
  const startedAt = Date.now();
  try {
    const text = await generateText(prompt);
    console.log(`[Generate] Done in ${Date.now() - startedAt}ms (${text.length} characters)`);
    res.json({ text });
  } catch (err: any) {
    console.error('[Generate] Failed:', err.message);
    res.status(502).json({ error: 'Generation failed' });
  } finally {
    activeGenerations--;
  }
});

// ─── Health check ───

app.get('/health', (req, res) => {
  res.json({ status: 'ok', service: 'ai-chat-service', activeSessions: sessions.size });
});

app.listen(PORT, HOST, () => {
  console.log(`AI Chat Service running on ${HOST}:${PORT}`);
  if (!process.env.AI_SERVICE_SECRET) {
    console.warn('AI_SERVICE_SECRET is not set, so /generate (press releases) refuses every request');
  }
  console.log(`API Base URL: ${API_BASE_URL}`);
});
