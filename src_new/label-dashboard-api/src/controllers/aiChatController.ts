import { Request, Response, NextFunction } from 'express';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { getAiServiceUrl } from '../utils/aiService';

interface AuthRequest extends Request {
  user?: any;
}

// Temporary toggle: AI chat is only for admins of this brand. The dashboard hides the button
// with the same check in ai-chat.service.ts.
const AI_CHAT_BRAND_ID = 1;

export const requireAiChatAccess = (req: AuthRequest, res: Response, next: NextFunction) => {
  if (!req.user?.is_admin || req.user.brand_id !== AI_CHAT_BRAND_ID) {
    return res.status(403).json({ error: 'AI chat is not available for your account' });
  }
  next();
};

/** Passes a request on to ai-chat-service, which only this server can reach, and its reply back as it arrives. */
const forwardTo = (path: string) => async (req: AuthRequest, res: Response) => {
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
    await pipeline(Readable.fromWeb(reply.body as any), res);
  } catch (error: any) {
    if (abort.signal.aborted) return;
    console.error(`AI chat request to ${getAiServiceUrl()} failed:`, error.cause?.message || error.message);
    // After the reply has started, pipeline() has closed the connection and the dashboard shows an error
    if (!res.headersSent) res.status(502).json({ error: 'The assistant is not available right now. Please try again later.' });
  }
};

export const sendChatMessage = forwardTo('/chat');
export const resetChat = forwardTo('/chat/reset');
