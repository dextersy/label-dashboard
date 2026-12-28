/**
 * MCP server that lets Claude look up dashboard data. The Claude CLI starts it (see claude-cli.ts) with
 * API_BASE_URL, AUTH_TOKEN (the login token of the user who asked) and LOOKUP_SET ("press" or "chat").
 *
 * It has one tool, which only sends GET requests to the endpoints in lookups.ts.
 */

import { LOOKUPS, parseLookup } from './lookups';

const API_BASE_URL = process.env.API_BASE_URL || 'http://localhost:3000/api';
const AUTH_TOKEN = process.env.AUTH_TOKEN || '';
const FOR_CHAT = process.env.LOOKUP_SET === 'chat';
const LOOKUP_SET = FOR_CHAT ? LOOKUPS.chat : LOOKUPS.press;
const MAX_LENGTH = 15000;

type Data = any;

const USAGE = LOOKUP_SET.map(l => `- ${l.usage}`).join('\n');

const TOOL = {
  name: 'get',
  description: FOR_CHAT
    ? `Look up the user's dashboard data (read-only). Amounts are in PHP. Dates are YYYY-MM-DD. Available paths, where <id> is a number and everything after ? is optional:\n${USAGE}`
    : `Look up public facts from the dashboard (read-only). Available paths:\n${USAGE}`,
  inputSchema: {
    type: 'object',
    properties: { path: { type: 'string', description: 'One of the paths above, for example "artists/12"' } },
    required: ['path'],
  },
};

async function lookUp(path: string): Promise<{ text: string; isError?: boolean }> {
  const found = parseLookup(LOOKUP_SET, path);
  if (!found) return { text: `Not available. Use one of these paths:\n${USAGE}`, isError: true };

  try {
    const response = await fetch(`${API_BASE_URL}/${found.apiPath}`, {
      headers: { Authorization: `Bearer ${AUTH_TOKEN}` },
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) return { text: `Not found or not accessible (HTTP ${response.status})`, isError: true };
    const text = JSON.stringify(found.lookup.select(await response.json(), found.params));
    return { text: text.length > MAX_LENGTH ? `${text.substring(0, MAX_LENGTH)} ... (cut off here, the rest is missing)` : text };
  } catch {
    return { text: 'The lookup failed', isError: true };
  }
}

async function handle(msg: Data): Promise<Data | undefined> {
  switch (msg.method) {
    case 'initialize':
      return {
        protocolVersion: msg.params?.protocolVersion || '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'dashboard', version: '1.0.0' },
      };
    case 'ping':
      return {};
    case 'tools/list':
      return { tools: [TOOL] };
    case 'tools/call': {
      const { text, isError } = msg.params?.name === TOOL.name
        ? await lookUp(String(msg.params.arguments?.path || ''))
        : { text: 'Unknown tool', isError: true };
      return { content: [{ type: 'text', text }], isError: !!isError };
    }
    default:
      return undefined;
  }
}

// MCP over stdio is one JSON message per line
let buffer = '';
process.stdin.setEncoding('utf8').on('data', (chunk: Buffer | string) => {
  buffer += chunk;
  const lines = buffer.split('\n');
  buffer = lines.pop() || '';
  for (const line of lines) {
    if (!line.trim()) continue;
    let msg: Data;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.id === undefined) continue; // a notification needs no reply
    handle(msg).then(result => {
      const reply = result
        ? { jsonrpc: '2.0', id: msg.id, result }
        : { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } };
      process.stdout.write(JSON.stringify(reply) + '\n');
    });
  }
});
