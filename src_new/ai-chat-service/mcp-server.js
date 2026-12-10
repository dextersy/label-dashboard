#!/usr/bin/env node

/**
 * MCP Server that proxies GET requests to the label dashboard API.
 * Launched by Claude CLI as an MCP tool server.
 * Receives API_BASE_URL and AUTH_TOKEN via environment variables.
 *
 * SECURITY: Only GET requests are allowed — this is read-only by design.
 */

const http = require('http');
const https = require('https');
const { URL } = require('url');

const API_BASE_URL = process.env.API_BASE_URL || 'http://localhost:3000/api';
const AUTH_TOKEN = process.env.AUTH_TOKEN || '';

// ─── Page directory (for search_pages tool) ───

const PAGES = [
  { path: '/dashboard', name: 'Dashboard', keywords: ['dashboard', 'home', 'overview'] },
  { path: '/artist/profile', name: 'Artist Profile', keywords: ['artist', 'profile', 'bio'] },
  { path: '/artist/gallery', name: 'Media Gallery', keywords: ['gallery', 'photos', 'media', 'images'] },
  { path: '/artist/epk', name: 'Electronic Press Kit', keywords: ['epk', 'press kit', 'press'] },
  { path: '/team', name: 'Team Management', keywords: ['team', 'members', 'collaborators'] },
  { path: '/music/releases', name: 'Music Releases', keywords: ['music', 'releases', 'albums', 'singles', 'tracks'] },
  { path: '/financial/summary', name: 'Financial Summary', keywords: ['financial', 'summary', 'money', 'balance'] },
  { path: '/financial/earnings', name: 'Earnings', keywords: ['earnings', 'income', 'revenue', 'sales'] },
  { path: '/financial/royalties', name: 'Royalties', keywords: ['royalties', 'royalty'] },
  { path: '/financial/payments', name: 'Payouts & Advances', keywords: ['payments', 'payouts', 'advances', 'pay'] },
  { path: '/financial/documents', name: 'Financial Documents', keywords: ['documents', 'contracts', 'files'] },
  { path: '/campaigns/dashboard', name: 'Campaigns Dashboard', keywords: ['campaigns', 'marketing'] },
  { path: '/campaigns/events', name: 'Events', keywords: ['events', 'shows', 'concerts', 'gigs', 'tickets'] },
  { path: '/campaigns/fundraisers', name: 'Fundraisers', keywords: ['fundraisers', 'fundraising', 'donations'] },
  { path: '/merch/dashboard', name: 'Merch Dashboard', keywords: ['merch', 'merchandise'] },
  { path: '/merch/products', name: 'Products', keywords: ['products', 'items', 'store'] },
  { path: '/merch/sales', name: 'Merch Sales', keywords: ['merch sales', 'product sales'] },
  { path: '/profile', name: 'User Profile', keywords: ['profile', 'settings', 'account'] },
  // Admin-only pages (API will reject if not admin)
  { path: '/admin/users', name: 'User Management', keywords: ['users', 'admin', 'manage users'] },
  { path: '/labels/setup', name: 'Label Settings', keywords: ['settings', 'label', 'configuration', 'setup'] },
  { path: '/labels/dashboard', name: 'Label Dashboard', keywords: ['label', 'overview'] },
  { path: '/labels/sublabels', name: 'Sublabels', keywords: ['sublabels', 'sub-labels', 'child labels'] },
  { path: '/labels/discography', name: 'Discography', keywords: ['discography', 'catalog', 'all releases'] },
  { path: '/labels/earnings', name: 'Label Financials', keywords: ['label financials', 'label earnings'] },
  { path: '/labels/reports/music-earnings', name: 'Earnings Report', keywords: ['report', 'earnings report'] },
  { path: '/labels/reports/artist-balances', name: 'Artist Balances Report', keywords: ['balances', 'artist balances'] },
  { path: '/labels/reports/payments-royalties', name: 'Payouts & Royalties Report', keywords: ['payout report', 'royalty report'] },
  { path: '/admin/integrations', name: 'Integrations', keywords: ['integrations', 'connect', 'sync'] },
  { path: '/admin/subscription', name: 'Subscription', keywords: ['subscription', 'billing', 'plan'] },
  { path: '/merch/categories', name: 'Product Categories', keywords: ['categories'] },
  { path: '/merch/locations', name: 'Merch Locations', keywords: ['locations', 'inventory locations'] },
];

// ─── MCP protocol over stdio ───

let buffer = '';

process.stdin.setEncoding('utf-8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  processBuffer();
});

function processBuffer() {
  while (true) {
    const headerEnd = buffer.indexOf('\r\n\r\n');
    if (headerEnd === -1) return;

    const header = buffer.substring(0, headerEnd);
    const match = header.match(/Content-Length:\s*(\d+)/i);
    if (!match) {
      buffer = buffer.substring(headerEnd + 4);
      continue;
    }

    const contentLength = parseInt(match[1], 10);
    const bodyStart = headerEnd + 4;
    if (buffer.length < bodyStart + contentLength) return;

    const body = buffer.substring(bodyStart, bodyStart + contentLength);
    buffer = buffer.substring(bodyStart + contentLength);

    try {
      handleMessage(JSON.parse(body));
    } catch (err) {
      process.stderr.write(`MCP parse error: ${err}\n`);
    }
  }
}

function sendMessage(msg) {
  const body = JSON.stringify(msg);
  const header = `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n`;
  process.stdout.write(header + body);
}

function handleMessage(msg) {
  if (msg.method === 'initialize') {
    sendMessage({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'dashboard-api', version: '1.0.0' }
      }
    });
  } else if (msg.method === 'notifications/initialized') {
    // No response needed
  } else if (msg.method === 'tools/list') {
    sendMessage({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        tools: [
          {
            name: 'api_get',
            description: `Make a read-only GET request to the label dashboard API. Use this to look up data for the user.

Available endpoints (all relative to /api/):
- dashboard/ — dashboard overview (earnings, recent activity)
- dashboard/latest-releases — latest releases
- dashboard/top-earning-releases — top earning releases
- dashboard/balance-summary — balance summary
- dashboard/event-sales — event sales chart (admin)
- dashboard/events — events dashboard (admin)
- artists/ — list artists
- artists/:id — artist details
- artists/:id/releases — artist's releases
- artists/:id/team — artist's team members
- artists/:id/documents — artist's documents
- releases/ — list all releases
- events/ — list events
- events/:id — event details
- events/:id/tickets — event tickets
- events/:id/ticket-types — event ticket types
- events/:id/referrers — event referrers
- financial/earnings — earnings list
- financial/royalties — royalties list
- financial/payments — payments list
- financial/summary — financial summary
- financial/wallet/balance — wallet balance (admin)
- products/ — list products
- products/:id — product details
- notifications/ — user notifications
- profile/ — user profile
- brands/ — brand info
- users/ — list users (admin)`,
            inputSchema: {
              type: 'object',
              properties: {
                path: {
                  type: 'string',
                  description: 'API path relative to /api/ (e.g. "dashboard", "artists", "events", "financial/summary")'
                },
                query: {
                  type: 'string',
                  description: 'Optional query string without leading ? (e.g. "page=1&limit=10", "artist_id=5")'
                }
              },
              required: ['path']
            }
          },
          {
            name: 'search_pages',
            description: 'Search for a dashboard page by keyword. Returns matching page paths the user can navigate to. Use this when the user wants to go somewhere or find a feature.',
            inputSchema: {
              type: 'object',
              properties: {
                keyword: {
                  type: 'string',
                  description: 'Keyword to search for (e.g. "earnings", "events", "merch", "team")'
                }
              },
              required: ['keyword']
            }
          }
        ]
      }
    });
  } else if (msg.method === 'tools/call') {
    const toolName = msg.params?.name;
    const args = msg.params?.arguments || {};

    if (toolName === 'api_get') {
      handleApiGet(msg.id, args.path, args.query);
    } else if (toolName === 'search_pages') {
      handleSearchPages(msg.id, args.keyword);
    } else {
      sendMessage({
        jsonrpc: '2.0',
        id: msg.id,
        result: { content: [{ type: 'text', text: `Unknown tool: ${toolName}` }], isError: true }
      });
    }
  }
}

// ─── Tool handlers ───

function handleApiGet(id, apiPath, query) {
  // Sanitize: strip leading slash, prevent path traversal
  const cleanPath = (apiPath || '').replace(/^\/+/, '').replace(/\.\./g, '');
  let url = `${API_BASE_URL}/${cleanPath}`;
  if (query) url += `?${query}`;

  process.stderr.write(`[MCP] GET ${url}\n`);

  fetchUrl(url)
    .then((data) => {
      // Truncate very large responses to avoid blowing up context
      const text = data.length > 8000 ? data.substring(0, 8000) + '\n... (truncated, ask user to check the full page)' : data;
      sendMessage({
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text }] }
      });
    })
    .catch((err) => {
      sendMessage({
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: `API Error: ${err.message}` }], isError: true }
      });
    });
}

function handleSearchPages(id, keyword) {
  const kw = (keyword || '').toLowerCase();
  const matches = PAGES.filter(p =>
    p.keywords.some(k => k.includes(kw) || kw.includes(k)) ||
    p.name.toLowerCase().includes(kw)
  );

  const result = matches.length > 0
    ? matches.map(m => `${m.name}: ${m.path}`).join('\n')
    : 'No matching pages found.';

  sendMessage({
    jsonrpc: '2.0',
    id,
    result: { content: [{ type: 'text', text: result }] }
  });
}

// ─── HTTP helper (GET only) ───

function fetchUrl(url) {
  return new Promise((resolve, reject) => {
    const parsedUrl = new URL(url);
    const client = parsedUrl.protocol === 'https:' ? https : http;

    const req = client.get(url, {
      headers: {
        'Authorization': `Bearer ${AUTH_TOKEN}`,
        'Content-Type': 'application/json'
      },
      timeout: 15000
    }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk.toString(); });
      res.on('end', () => {
        if (res.statusCode >= 400) {
          reject(new Error(`HTTP ${res.statusCode}: ${data.substring(0, 500)}`));
        } else {
          resolve(data);
        }
      });
    });

    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('Request timed out')); });
  });
}
