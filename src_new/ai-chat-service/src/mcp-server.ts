/**
 * MCP server that lets Claude look up facts for a press release. The Claude CLI starts it (see
 * generate.ts) with API_BASE_URL and AUTH_TOKEN, the login token of the admin who asked.
 *
 * It has one tool, which only sends GET requests to the endpoints in LOOKUPS. The API's responses
 * also contain royalties, payments, lyrics of unreleased songs and brand credentials, so each lookup
 * picks the fields that are fine to publish. Never return a response as it is.
 */

const API_BASE_URL = process.env.API_BASE_URL || 'http://localhost:3000/api';
const AUTH_TOKEN = process.env.AUTH_TOKEN || '';
const MAX_LENGTH = 15000;

type Data = any;

const pick = (source: Data, fields: string[]): Data =>
  Object.fromEntries(fields.filter(f => source?.[f] != null && source[f] !== '').map(f => [f, source[f]]));

const names = (people: Data[]): string[] =>
  [...new Set((people || []).map(p => p.songwriter?.name || p.artist?.name || p.name).filter(Boolean))] as string[];

const newestFirst = (field: string) => (a: Data, b: Data) => String(b[field] || '').localeCompare(String(a[field] || ''));

const EVENT_FIELDS = ['id', 'title', 'date_and_time', 'venue', 'venue_address', 'venue_city', 'event_type', 'description', 'status', 'buy_shortlink', 'external_ticket_link'];

const LOOKUPS: { usage: string; pattern: RegExp; select: (body: Data) => Data }[] = [
  {
    usage: 'artists/<id>: bio, band members, website and social handles',
    pattern: /^artists\/\d+$/,
    select: ({ artist }) => pick(artist, ['id', 'name', 'bio', 'band_members', 'website_page_url', 'instagram_handle', 'facebook_handle', 'twitter_handle', 'tiktok_handle', 'youtube_channel']),
  },
  {
    usage: 'artists/<id>/releases: the artist\'s released music, newest first',
    pattern: /^artists\/\d+\/releases$/,
    select: ({ releases }) => (releases || [])
      .filter((r: Data) => r.status === 'Live')
      .sort(newestFirst('release_date'))
      .slice(0, 30)
      .map((r: Data) => pick(r, ['id', 'title', 'release_date', 'description'])),
  },
  {
    usage: 'releases/<id>: description, liner notes, links, and tracks with writers, featured artists and mood',
    pattern: /^releases\/\d+$/,
    select: ({ release }) => ({
      ...pick(release, ['id', 'title', 'release_date', 'status', 'description', 'liner_notes', 'spotify_link', 'apple_music_link', 'youtube_link']),
      artists: (release?.artists || []).map((a: Data) => pick(a, ['id', 'name'])),
      songs: (release?.songs || []).map((s: Data) => ({
        ...pick(s, ['track_number', 'title', 'ai_summary']),
        lyrics_by: names(s.authors),
        music_by: names(s.composers),
        collaborators: names(s.collaborators),
      })),
    }),
  },
  {
    usage: 'events/<id>: venue, dates, tags, description, ticket types and links',
    pattern: /^events\/\d+$/,
    select: ({ event }) => ({
      ...pick(event, EVENT_FIELDS),
      days: (event?.days || []).map((d: Data) => pick(d, ['date_and_time', 'label'])),
      tags: names(event?.tags),
      ticket_types: (event?.ticketTypes || []).filter((t: Data) => !t.disabled).map((t: Data) => pick(t, ['name', 'price'])),
    }),
  },
  {
    usage: 'press-campaigns/search/artists?search=<name>: find an artist\'s ID',
    pattern: /^press-campaigns\/search\/artists\?search=[^&#]+$/,
    select: ({ artists }) => (artists || []).map((a: Data) => pick(a, ['id', 'name'])),
  },
  {
    usage: 'press-campaigns/search/events?search=<title>: find published events by title',
    pattern: /^press-campaigns\/search\/events\?search=[^&#]+$/,
    select: ({ events }) => (events || [])
      .filter((e: Data) => e.status === 'published')
      .map((e: Data) => pick(e, ['id', 'title', 'date_and_time', 'venue'])),
  },
  {
    usage: 'press-campaigns: the label\'s recent press releases that already went out, for its usual style',
    pattern: /^press-campaigns$/,
    select: ({ campaigns }) => (campaigns || [])
      .filter((c: Data) => c.status !== 'Draft' && c.writeup)
      .slice(0, 3)
      .map((c: Data) => ({ ...pick(c, ['title']), writeup: String(c.writeup).substring(0, 3000) })),
  },
];

const TOOL = {
  name: 'get',
  description: `Look up public facts from the dashboard (read-only). Available paths:\n${LOOKUPS.map(l => `- ${l.usage}`).join('\n')}`,
  inputSchema: {
    type: 'object',
    properties: { path: { type: 'string', description: 'One of the paths above, for example "artists/12"' } },
    required: ['path'],
  },
};

async function lookUp(path: string): Promise<{ text: string; isError?: boolean }> {
  const lookup = LOOKUPS.find(l => l.pattern.test(path));
  if (!lookup) return { text: `Not available. Use one of these paths:\n${LOOKUPS.map(l => l.usage).join('\n')}`, isError: true };

  try {
    const response = await fetch(`${API_BASE_URL}/${path}`, {
      headers: { Authorization: `Bearer ${AUTH_TOKEN}` },
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) return { text: `Not found or not accessible (HTTP ${response.status})`, isError: true };
    return { text: JSON.stringify(lookup.select(await response.json())).substring(0, MAX_LENGTH) };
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
        ? await lookUp(String(msg.params.arguments?.path || '').trim().replace(/^\/+/, ''))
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
