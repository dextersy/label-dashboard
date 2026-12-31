import { createHmac } from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { getAiServiceUrl } from '../utils/aiService';
import { AiChatLog, Brand } from '../models';
import { logChat, MAX_PAIRS, NOTICE_VERSION } from '../utils/aiChatLog';

interface AuthRequest extends Request {
  user?: any;
}

// Temporary toggle: AI chat is only for admins of these brands. The dashboard hides the button
// with the same check in ai-chat.service.ts.
const AI_CHAT_BRAND_IDS = [1, 25];

export const requireAiChatAccess = (req: AuthRequest, res: Response, next: NextFunction) => {
  if (!req.user?.is_admin || !AI_CHAT_BRAND_IDS.includes(req.user.brand_id)) {
    return res.status(403).json({ error: 'AI chat is not available for your account' });
  }
  next();
};

/**
 * Passes a request on to ai-chat-service, which only this server can reach, and its reply back as it arrives.
 * With onReply, the complete reply is also passed to that.
 */
const forwardTo = (path: string, onReply?: (req: AuthRequest, reply: string) => void) => async (req: AuthRequest, res: Response) => {
  // Stop Claude when the user leaves or starts over
  const abort = new AbortController();
  res.on('close', () => abort.abort());

  try {
    const { message, sessionId, context } = req.body || {};
    const reply = await fetch(`${getAiServiceUrl()}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: req.headers.authorization || '' },
      body: JSON.stringify({ message, sessionId, context }),
      signal: abort.signal,
    });

    res.status(reply.status);
    for (const header of ['Content-Type', 'Cache-Control', 'X-Session-Id']) {
      const value = reply.headers.get(header);
      if (value) res.setHeader(header, value);
    }
    res.flushHeaders();
    const chunks: Buffer[] = [];
    await pipeline(Readable.fromWeb(reply.body as any), async function* (source) {
      for await (const chunk of source) {
        if (onReply && reply.ok) chunks.push(Buffer.from(chunk));
        yield chunk;
      }
    }, res);
    if (onReply && reply.ok) onReply(req, Buffer.concat(chunks).toString('utf8'));
  } catch (error: any) {
    if (abort.signal.aborted) return;
    console.error(`AI chat request to ${getAiServiceUrl()} failed:`, error.cause?.message || error.message);
    // After the reply has started, pipeline() has closed the connection and the dashboard shows an error
    if (!res.headersSent) res.status(502).json({ error: 'The assistant is not available right now. Please try again later.' });
  }
};

// Only for users who accepted the current notice about it, so not for a dashboard tab that still has an older one
export const sendChatMessage = forwardTo('/chat', (req, reply) => {
  if (req.body.noticeVersion === NOTICE_VERSION) logChat(req.body.message, reply, req.user);
});
export const resetChat = forwardTo('/chat/reset');

/**
 * GET /ai-chat/support-login. What the dashboard needs to log the user in to the Tawk.to support chat.
 * The hash proves to Tawk who the user is, and the key it is made with must never reach the browser.
 */
export const getSupportLogin = async (req: AuthRequest, res: Response) => {
  try {
    const key = process.env.TAWK_API_KEY;
    // Not an error status, because the dashboard shows 503 as a lost connection
    if (!key) return res.json({ login: null });

    const { id, first_name, last_name, username, email_address, brand_id } = req.user;
    const brand = await Brand.findByPk(brand_id, { attributes: ['id', 'brand_name'] });
    const userId = `dashboard-${id}`;
    const name = `${first_name || ''} ${last_name || ''}`.trim() || username || email_address;
    // Tawk signs the login by user ID, but the visitor's name and email by email address
    const sign = (value: string) => createHmac('sha256', key.trim()).update(value).digest('hex');
    res.json({
      login: {
        userId,
        hash: sign(userId),
        name,
        email: email_address,
      },
      visitor: { name, email: email_address, hash: sign(email_address) },
      label: brand?.brand_name || '',
    });
  } catch (error) {
    console.error('Get support login error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// GET /ai-chat/log (superadmin). Only the log of the brand they are logged in to.
export const getChatLog = async (req: AuthRequest, res: Response) => {
  try {
    const entries = await AiChatLog.findAll({
      attributes: ['id', 'logged_on', 'question', 'answer'],
      where: { brand_id: req.user.brand_id },
      order: [['logged_on', 'DESC'], ['id', 'ASC']], // the IDs are random, so this only keeps the order the same
    });
    res.json({ entries, limit: MAX_PAIRS });
  } catch (error) {
    console.error('Get AI chat log error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};
