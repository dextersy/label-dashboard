import { ChildProcessWithoutNullStreams } from 'child_process';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { claudeEnv, killClaude, lookupArgs, spawnClaude, withoutFileMentions } from './claude-cli';
import { describeLookups } from './lookups';
import { buildSystemPrompt, canOpenPage, UserContext } from './system-prompt';

/**
 * Chat conversations. Each has its own Claude process, which stays open between messages so that
 * follow-ups skip the startup. A process takes about 130 MB (plus the lookup server), so only two
 * stay open. A closed one is resumed from Claude's own session file.
 */
const MAX_OPEN = 2;
const CLOSE_AFTER_MS = 5 * 60 * 1000;
const FORGET_AFTER_MS = 2 * 60 * 60 * 1000;
const TURN_TIMEOUT_MS = 90 * 1000;
const STILL_WORKING_MS = 8 * 1000;

// Its own folder, so its session files are kept apart from any other use of Claude on this machine
const WORK_DIR = path.join(fs.realpathSync(os.tmpdir()), 'spindly-ai-chat');
const SESSION_DIR = path.join(
  process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects', WORK_DIR.replace(/[^a-zA-Z0-9]/g, '-'),
);

export type ChatEvent =
  | { type: 'text' | 'error' | 'status'; content: string }
  | { type: 'navigate'; path: string }
  | { type: 'support' }; // shows the button that opens the support chat

interface Turn {
  onEvent: (event: ChatEvent) => void;
  finish: () => void;
  text: string;   // everything Claude wrote so far, with its [NAVIGATE:...] and [SUPPORT] tags
  sent: number;   // how much of the text without tags was sent
  lookups: { messageId: string; paths: string[] };   // what Claude is looking up now
}

export const TRY_AGAIN = 'Sorry, something went wrong. Please try again.';
const USAGE_LIMIT = 'The assistant has reached its usage limit for now. Please try again later.';

/** The text without link tags. The start of an unfinished tag is held back, so it never shows on screen. */
export function visibleText(text: string): string {
  const cleaned = text.replace(/[ \t]*\[(?:NAVIGATE:[^\]\n]*|SUPPORT)\]/g, '');
  const start = cleaned.lastIndexOf('[');
  if (start === -1) return cleaned.trimEnd();
  const tail = cleaned.substring(start);
  const unfinished = '[NAVIGATE:'.startsWith(tail) || '[SUPPORT]'.startsWith(tail) || (tail.startsWith('[NAVIGATE:') && !tail.includes('\n'));
  return (unfinished ? cleaned.substring(0, start) : cleaned).trimEnd();
}

export class Conversation {
  readonly id = randomUUID();
  lastUsed = Date.now();
  /** Something Claude missed, added to the next message */
  note = '';
  private proc: ChildProcessWithoutNullStreams | null = null;
  private turn: Turn | null = null;
  private started = false;

  constructor(readonly user: UserContext, private token: string, private apiBaseUrl: string) {}

  get busy(): boolean { return !!this.turn; }
  get open(): boolean { return !!this.proc; }

  /** Sends a message and reports the reply through onEvent. Resolves when the reply is complete. */
  send(message: string, token: string, onEvent: Turn['onEvent']): Promise<void> {
    // The lookups use the token the process started with, so a new login needs a new process
    if (token !== this.token) this.close();
    this.token = token;
    this.lastUsed = Date.now();
    if (this.note) message = `${this.note}\n\n${message}`;
    this.note = '';

    return new Promise(resolve => {
      const timer = setTimeout(() => {
        console.error(`[Chat] No reply within ${TURN_TIMEOUT_MS / 1000}s`);
        this.fail('Sorry, that took too long. Please try again, or ask for something more specific.');
      }, TURN_TIMEOUT_MS);
      // Restarts with every event, so this only shows when nothing has changed for a while
      const waiting = setTimeout(() => onEvent({ type: 'status', content: 'Still working on it' }), STILL_WORKING_MS);
      this.turn = {
        text: '', sent: 0, lookups: { messageId: '', paths: [] },
        onEvent: event => { waiting.refresh(); onEvent(event); },
        finish: () => {
          clearTimeout(timer);
          clearTimeout(waiting);
          this.turn = null;
          this.lastUsed = Date.now();
          resolve();
        },
      };
      if (!this.proc) this.start();
      this.proc!.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: withoutFileMentions(message) } }) + '\n');
    });
  }

  /** Stops the process. The next message resumes the conversation. */
  close(): void {
    const proc = this.proc;
    this.proc = null;
    if (proc) killClaude(proc);
  }

  /** Stops the reply that is being written, e.g. because the user left */
  cancel(): void {
    this.close();
    this.turn?.finish();
  }

  private start(): void {
    fs.mkdirSync(WORK_DIR, { recursive: true });
    // It can only be resumed once Claude has saved it
    const resume = this.started && fs.existsSync(path.join(SESSION_DIR, `${this.id}.jsonl`));
    const proc = spawnClaude([
      '-p',
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--include-partial-messages',
      '--verbose',
      '--model', process.env.CHAT_MODEL || 'haiku',
      ...lookupArgs('chat'),
      '--max-turns', '10',
      '--system-prompt', buildSystemPrompt(this.user),
      ...(resume ? ['--resume', this.id] : ['--session-id', this.id]),
    ], claudeEnv(this.apiBaseUrl, this.token), WORK_DIR);
    this.proc = proc;
    this.started = true;

    let buffer = '';
    let stderr = '';
    proc.stdout.setEncoding('utf8').on('data', chunk => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        if (this.proc !== proc) return;
        try { this.handle(JSON.parse(line)); } catch { /* not a message */ }
      }
    });
    proc.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-1000); });
    proc.stdin.on('error', () => {}); // "close" reports it
    const stopped = (reason: string) => {
      if (this.proc !== proc) return; // closed on purpose
      this.proc = null;
      if (this.turn) {
        console.error(`[Chat] ${reason}: ${stderr.trim()}`);
        this.fail(TRY_AGAIN);
      }
    };
    proc.on('error', err => stopped(`Could not start the Claude CLI (${err.message})`));
    proc.on('close', code => stopped(`Claude CLI exited with code ${code}`));
  }

  private handle(msg: any): void {
    const turn = this.turn;
    if (!turn) return;

    if (msg.type === 'stream_event') {
      const { event } = msg;
      if (event?.type === 'content_block_start' && event.content_block?.type === 'text' && turn.text) turn.text += '\n\n';
      if (event?.type === 'content_block_delta' && event.delta?.type === 'text_delta') {
        turn.text += event.delta.text;
        this.sendText(turn, visibleText(turn.text));
      }
    } else if (msg.type === 'assistant') {
      // Lookups that Claude does at the same time come one by one, with the same message ID
      const lookups = (msg.message?.content || []).filter((c: any) => c.type === 'tool_use');
      if (!lookups.length) return;
      if (turn.lookups.messageId !== msg.message.id) turn.lookups = { messageId: msg.message.id, paths: [] };
      turn.lookups.paths.push(...lookups.map((c: any) => String(c.input?.path || '')));
      turn.onEvent({ type: 'status', content: describeLookups(turn.lookups.paths) });
    } else if (msg.type === 'result') {
      if (msg.is_error || msg.subtype !== 'success') {
        const reason = String(msg.result || msg.errors?.join('; ') || msg.subtype);
        console.error(`[Chat] Claude CLI failed: ${reason.substring(0, 300)}`);
        if (msg.subtype === 'error_max_turns') {
          this.fail('Sorry, that needed too many steps. Please ask for something more specific.');
        } else {
          this.fail(/\blimit\b/i.test(reason) ? USAGE_LIMIT : TRY_AGAIN);
        }
        return;
      }
      if (!turn.text) turn.text = String(msg.result || '');
      this.sendText(turn, turn.text.replace(/[ \t]*\[(?:NAVIGATE:[^\]\n]*|SUPPORT)\]?/g, '').trimEnd());
      const links = [...turn.text.matchAll(/\[NAVIGATE:([^\]\n]*)\]/g)].map(m => m[1].trim());
      const link = links.find(l => canOpenPage(l, this.user));
      if (link) turn.onEvent({ type: 'navigate', path: link });
      else if (links.length) console.warn(`[Chat] Dropped a link to ${links[0].substring(0, 100)}`);
      const support = turn.text.includes('[SUPPORT]');
      if (support) turn.onEvent({ type: 'support' });
      if (!turn.sent && !link && !support) turn.onEvent({ type: 'error', content: TRY_AGAIN });
      turn.finish();
    }
  }

  private sendText(turn: Turn, visible: string): void {
    if (visible.length <= turn.sent) return;
    turn.onEvent({ type: 'text', content: visible.substring(turn.sent) });
    turn.sent = visible.length;
  }

  private fail(message: string): void {
    this.turn?.onEvent({ type: 'error', content: message });
    this.cancel();
  }
}

const conversations = new Map<string, Conversation>();

/** Finds the user's conversation, or starts a new one. Never returns another user's. */
export function getConversation(id: unknown, user: UserContext, token: string, apiBaseUrl: string): Conversation {
  const existing = typeof id === 'string' ? conversations.get(id) : undefined;
  if (existing && existing.user.id === user.id && existing.user.brandId === user.brandId) return existing;
  const conversation = new Conversation(user, token, apiBaseUrl);
  conversations.set(conversation.id, conversation);
  return conversation;
}

/** Closes idle processes to make room. Returns false if all of them are busy. */
export function makeRoom(): boolean {
  const open = [...conversations.values()].filter(c => c.open);
  if (open.length < MAX_OPEN) return true;
  const idle = open.filter(c => !c.busy).sort((a, b) => a.lastUsed - b.lastUsed)[0];
  idle?.close();
  return !!idle;
}

export function forget(id: unknown, userId: number): void {
  const conversation = typeof id === 'string' ? conversations.get(id) : undefined;
  if (!conversation || conversation.user.id !== userId) return;
  conversation.cancel();
  conversations.delete(conversation.id);
  // The file has everything that was said, including figures
  fs.rm(path.join(SESSION_DIR, `${conversation.id}.jsonl`), { force: true }, () => {});
}

export function closeAll(): void {
  for (const conversation of conversations.values()) conversation.cancel();
}

/** Conversations don't survive a restart of the service, so remove what earlier ones left behind */
export function removeOldSessions(): void {
  let files: string[] = [];
  try { files = fs.readdirSync(SESSION_DIR); } catch { return; }
  for (const file of files) {
    if (/^[0-9a-f-]{36}\.jsonl$/.test(file)) fs.rm(path.join(SESSION_DIR, file), { force: true }, () => {});
  }
}

setInterval(() => {
  for (const conversation of conversations.values()) {
    const idleFor = Date.now() - conversation.lastUsed;
    if (conversation.busy) continue;
    if (idleFor > FORGET_AFTER_MS) forget(conversation.id, conversation.user.id);
    else if (idleFor > CLOSE_AFTER_MS) conversation.close();
  }
}, 60 * 1000).unref();
