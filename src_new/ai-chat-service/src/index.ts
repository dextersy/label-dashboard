import dotenv from 'dotenv';
dotenv.config();

import express from 'express';
import { closeAll, getConversation, forget, makeRoom, removeOldSessions, ChatEvent } from './conversations';
import { generateText } from './generate';
import { describeContext, findPage, UserContext } from './system-prompt';

const app = express();
const PORT = parseInt(process.env.PORT || '4000', 10);
// Only the dashboard API uses this service, and it runs on the same server. The API decides who may use the
// chat and press releases; here, any valid login is accepted. So never make this reachable from outside.
const HOST = '127.0.0.1';
const API_BASE_URL = process.env.API_BASE_URL || 'http://127.0.0.1:3000/api';

app.use(express.json({ limit: '1mb' }));

const MAX_MESSAGE_LENGTH = 4000;
// All chats and press releases share one Claude login, so nobody should use it all up
const MAX_MESSAGES_PER_HOUR = 60;

// ─── Fetch user context ───

const tokenOf = (req: express.Request): string => (req.headers.authorization || '').replace('Bearer ', '');

async function fetchUserContext(token: string): Promise<UserContext | null> {
  if (!token) return null;
  try {
    const response = await fetch(`${API_BASE_URL}/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(5000),
    });
    const { user, brandName } = await response.json() as any;
    if (!user) return null;
    return {
      id: user.id,
      brandId: user.brand_id,
      name: `${user.first_name || ''} ${user.last_name || ''}`.trim() || user.username,
      isAdmin: user.is_admin || false,
      isSuperadmin: user.is_superadmin || false,
      hasEventAccess: (user.event_access || []).length > 0,
      hasPressAccess: (user.press_campaign_access || []).length > 0,
      hasFundraiserAccess: (user.fundraiser_access || []).length > 0,
      hasMerchAccess: user.has_product_access || false,
      brandName: brandName || 'Label Dashboard',
    };
  } catch (err: any) {
    console.error(`Could not check the login with the dashboard API at ${API_BASE_URL}: ${err.message}`);
    return null;
  }
}

// ─── POST /chat ───

const recentMessages = new Map<number, number[]>(); // user ID -> times

function isOverHourlyLimit(userId: number): boolean {
  const hourAgo = Date.now() - 60 * 60 * 1000;
  const times = (recentMessages.get(userId) || []).filter(t => t > hourAgo);
  const over = times.length >= MAX_MESSAGES_PER_HOUR;
  if (!over) times.push(Date.now());
  recentMessages.set(userId, times);
  return over;
}

app.post('/chat', async (req, res) => {
  const { message, sessionId, context } = req.body;
  const token = tokenOf(req);

  const user = await fetchUserContext(token);
  if (!user) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
  if (typeof message !== 'string' || !message.trim()) {
    return res.status(400).json({ error: 'No message provided' });
  }
  if (message.length > MAX_MESSAGE_LENGTH) {
    return res.status(400).json({ error: 'That message is too long. Please shorten it.' });
  }

  const conversation = getConversation(sessionId, user, token, API_BASE_URL);
  if (conversation.busy) {
    return res.status(409).json({ error: 'Please wait for the previous reply.' });
  }

  // Simple requests for a page don't need Claude
  const page = findPage(message, user);
  if (!page) {
    if (isOverHourlyLimit(user.id)) {
      return res.status(429).json({ error: 'You have sent a lot of messages. Please try again in a while.' });
    }
    if (!conversation.open && !makeRoom()) {
      return res.status(503).json({ error: 'The assistant is busy. Please try again in a minute.' });
    }
  }

  // The reply is sent as server-sent events
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Session-Id', conversation.id);
  res.flushHeaders();
  const write = (event: ChatEvent | { type: 'done' }) => {
    if (!res.writableEnded && !res.destroyed) res.write(`data: ${JSON.stringify(event)}\n\n`);
  };

  // Web servers in between close a connection that is quiet for too long. The dashboard ignores these.
  const keepAlive = setInterval(() => res.write(': waiting\n\n'), 15 * 1000);
  res.on('close', () => clearInterval(keepAlive));

  const startedAt = Date.now();
  if (page) {
    write({ type: 'text', content: 'Here you go:' });
    write({ type: 'navigate', path: page.path });
    conversation.note = `(Before this, the user asked "${message.trim()}" and was given a link to ${page.path}.)`;
  } else {
    // "close" also comes after a normal end, when there is nothing left to cancel
    res.on('close', () => { if (!res.writableEnded) conversation.cancel(); });
    await conversation.send(`<dashboard>\n${describeContext(context, user)}\n</dashboard>\n\n${message}`, token, write);
  }
  // Not the message, because it can contain private information, or the user, because the API's chat log doesn't say who asked
  console.log(`[Chat] ${page ? 'Linked' : 'Replied'} in ${Date.now() - startedAt}ms`);
  write({ type: 'done' });
  res.end();
});

// ─── POST /chat/reset ───

app.post('/chat/reset', async (req, res) => {
  const user = await fetchUserContext(tokenOf(req));
  if (!user) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
  forget(req.body.sessionId, user.id);
  res.json({ success: true });
});

// ─── POST /generate ───
// One-off text generation for the dashboard API (press releases). The API decides who may use it, on the
// route that calls this, and does the rate limiting. This only checks that the login token it passes on
// is valid, and Claude's lookups use that token, so they see no more than that user can.

const MAX_CONCURRENT_GENERATIONS = 1; // each one is a separate Claude CLI process
let activeGenerations = 0;

app.post('/generate', async (req, res) => {
  const token = tokenOf(req);
  const user = await fetchUserContext(token);
  if (!user) {
    return res.status(401).json({ error: 'Could not verify the login token' });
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
    const text = await generateText(prompt, API_BASE_URL, token);
    console.log(`[Generate] Done in ${Date.now() - startedAt}ms (${text.length} characters)`);
    res.json({ text });
  } catch (err: any) {
    console.error('[Generate] Failed:', err.message);
    res.status(502).json({ error: `Generation failed: ${err.message}` });
  } finally {
    activeGenerations--;
  }
});

// ─── Health check ───

app.get('/health', (req, res) => {
  res.json({ status: 'ok', service: 'ai-chat-service' });
});

removeOldSessions();
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => { closeAll(); process.exit(0); });
}

app.listen(PORT, HOST, () => {
  console.log(`AI Chat Service running on ${HOST}:${PORT}`);
  console.log(`API Base URL: ${API_BASE_URL}`);
});
