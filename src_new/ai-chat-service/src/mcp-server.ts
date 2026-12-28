#!/usr/bin/env node

/**
 * MCP Server that proxies requests to the label dashboard API.
 * Launched by Claude CLI as an MCP tool server.
 * Receives API_BASE_URL and AUTH_TOKEN via environment variables.
 */

import http from 'http';
import https from 'https';
import { URL } from 'url';

const API_BASE_URL = process.env.API_BASE_URL || 'http://localhost:3000/api';
const AUTH_TOKEN = process.env.AUTH_TOKEN || '';

// MCP protocol over stdio
const stdin = process.stdin;
const stdout = process.stdout;

let buffer = '';

stdin.setEncoding('utf-8');
stdin.on('data', (chunk: string) => {
  buffer += chunk;
  processBuffer();
});

function processBuffer(): void {
  while (true) {
    const headerEnd = buffer.indexOf('\r\n\r\n');
    if (headerEnd === -1) return;

    const header = buffer.substring(0, headerEnd);
    const contentLengthMatch = header.match(/Content-Length:\s*(\d+)/i);
    if (!contentLengthMatch) {
      buffer = buffer.substring(headerEnd + 4);
      continue;
    }

    const contentLength = parseInt(contentLengthMatch[1], 10);
    const bodyStart = headerEnd + 4;
    if (buffer.length < bodyStart + contentLength) return;

    const body = buffer.substring(bodyStart, bodyStart + contentLength);
    buffer = buffer.substring(bodyStart + contentLength);

    try {
      const message = JSON.parse(body);
      handleMessage(message);
    } catch (err) {
      console.error('Failed to parse MCP message:', err);
    }
  }
}

function sendMessage(msg: any): void {
  const body = JSON.stringify(msg);
  const header = `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n`;
  stdout.write(header + body);
}

function handleMessage(msg: any): void {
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
            name: 'api_request',
            description: 'Make a GET request to the label dashboard API. Use this to fetch data like artists, releases, events, earnings, etc. The path is relative to /api/ (e.g. "dashboard", "artists", "events", "financial/earnings", "financial/summary").',
            inputSchema: {
              type: 'object',
              properties: {
                path: {
                  type: 'string',
                  description: 'API path relative to /api/ (e.g. "dashboard", "artists", "artists/123", "events", "financial/summary", "financial/earnings")'
                },
                query: {
                  type: 'string',
                  description: 'Optional query string (e.g. "page=1&limit=10")'
                }
              },
              required: ['path']
            }
          },
          {
            name: 'search_pages',
            description: 'Search for a dashboard page by keyword. Returns matching page paths the user can navigate to.',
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

    if (toolName === 'api_request') {
      handleApiRequest(msg.id, args.path, args.query);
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

async function handleApiRequest(id: number, path: string, query?: string): Promise<void> {
  try {
    let url = `${API_BASE_URL}/${path}`;
    if (query) url += `?${query}`;

    const response = await fetchUrl(url);
    // Truncate very large responses
    const text = response.length > 8000 ? response.substring(0, 8000) + '\n... (truncated)' : response;

    sendMessage({
      jsonrpc: '2.0',
      id,
      result: { content: [{ type: 'text', text }] }
    });
  } catch (err: any) {
    sendMessage({
      jsonrpc: '2.0',
      id,
      result: { content: [{ type: 'text', text: `API Error: ${err.message}` }], isError: true }
    });
  }
}

function handleSearchPages(id: number, keyword: string): void {
  const pages = [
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
    { path: '/campaigns/events', name: 'Events', keywords: ['events', 'shows', 'concerts', 'gigs'] },
    { path: '/campaigns/fundraisers', name: 'Fundraisers', keywords: ['fundraisers', 'fundraising', 'donations'] },
    { path: '/merch/dashboard', name: 'Merch Dashboard', keywords: ['merch', 'merchandise'] },
    { path: '/merch/products', name: 'Products', keywords: ['products', 'items', 'store'] },
    { path: '/merch/sales', name: 'Merch Sales', keywords: ['merch sales', 'sales'] },
    { path: '/profile', name: 'User Profile', keywords: ['profile', 'settings', 'account'] },
    { path: '/admin/users', name: 'User Management', keywords: ['users', 'admin', 'manage users'] },
    { path: '/labels/setup', name: 'Label Settings', keywords: ['settings', 'label', 'configuration', 'setup'] },
    { path: '/labels/dashboard', name: 'Label Dashboard', keywords: ['label', 'overview'] },
    { path: '/labels/sublabels', name: 'Sublabels', keywords: ['sublabels', 'sub-labels', 'child labels'] },
    { path: '/labels/discography', name: 'Discography', keywords: ['discography', 'catalog', 'all releases'] },
    { path: '/labels/reports/music-earnings', name: 'Earnings Report', keywords: ['report', 'earnings report'] },
    { path: '/labels/reports/artist-balances', name: 'Artist Balances Report', keywords: ['balances', 'artist balances'] },
    { path: '/labels/reports/payments-royalties', name: 'Payouts & Royalties Report', keywords: ['payout report', 'royalty report'] },
    { path: '/admin/integrations', name: 'Integrations', keywords: ['integrations', 'connect', 'sync'] },
    { path: '/admin/subscription', name: 'Subscription', keywords: ['subscription', 'billing', 'plan'] },
    { path: '/merch/categories', name: 'Product Categories', keywords: ['categories'] },
    { path: '/merch/locations', name: 'Merch Locations', keywords: ['locations', 'inventory locations'] },
  ];

  const kw = keyword.toLowerCase();
  const matches = pages.filter(p =>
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

function fetchUrl(url: string): Promise<string> {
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
      res.on('data', (chunk: Buffer) => { data += chunk.toString(); });
      res.on('end', () => {
        if (res.statusCode && res.statusCode >= 400) {
          reject(new Error(`HTTP ${res.statusCode}: ${data.substring(0, 500)}`));
        } else {
          resolve(data);
        }
      });
    });

    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Request timed out'));
    });
  });
}
