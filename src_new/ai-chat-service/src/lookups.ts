/**
 * What Claude can look up in the dashboard, through the one tool in mcp-server.ts.
 *
 * The API's responses also contain bank accounts, ticket buyers, lyrics of unreleased songs and brand
 * credentials, so each lookup picks the fields to return. Never return a response as it is.
 */

type Data = any;
type Params = Record<string, string>;

export interface Lookup {
  usage: string;
  /** What the chat shows while it looks this up, after "Checking" */
  label?: string;
  path: RegExp;
  /** Query parameters Claude may use. Dates and flags are checked in parseLookup(). */
  params?: string[];
  /** The API path, when it isn't the same as the path Claude used */
  request?: (params: Params, id: string) => string;
  select: (body: Data, params: Params) => Data;
}

const pick = (source: Data, fields: string[]): Data =>
  Object.fromEntries(fields.filter(f => source?.[f] != null && source[f] !== '').map(f => [f, source[f]]));

const names = (people: Data[]): string[] =>
  [...new Set((people || []).map(p => p.songwriter?.name || p.artist?.name || p.name).filter(Boolean))] as string[];

const newestFirst = (field: string) => (a: Data, b: Data) => String(b[field] || '').localeCompare(String(a[field] || ''));

const EVENT_FIELDS = ['id', 'title', 'date_and_time', 'venue', 'venue_address', 'venue_city', 'event_type', 'description', 'status', 'buy_shortlink', 'external_ticket_link'];

/** For press releases. The text gets published, so only facts that are fine to publish. */
const PRESS_LOOKUPS: Lookup[] = [
  {
    usage: 'artists/<id>: bio, band members, website and social handles',
    path: /^artists\/(\d+)$/,
    select: ({ artist }) => pick(artist, ['id', 'name', 'bio', 'band_members', 'website_page_url', 'instagram_handle', 'facebook_handle', 'twitter_handle', 'tiktok_handle', 'youtube_channel']),
  },
  {
    usage: 'artists/<id>/releases: the artist\'s released music, newest first',
    path: /^artists\/(\d+)\/releases$/,
    select: ({ releases }) => (releases || [])
      .filter((r: Data) => r.status === 'Live')
      .sort(newestFirst('release_date'))
      .slice(0, 30)
      .map((r: Data) => pick(r, ['id', 'title', 'release_date', 'description'])),
  },
  {
    usage: 'releases/<id>: description, liner notes, links, and tracks with writers, featured artists and mood',
    path: /^releases\/(\d+)$/,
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
    path: /^events\/(\d+)$/,
    select: ({ event }) => ({
      ...pick(event, EVENT_FIELDS),
      days: (event?.days || []).map((d: Data) => pick(d, ['date_and_time', 'label'])),
      tags: names(event?.tags),
      ticket_types: (event?.ticketTypes || []).filter((t: Data) => !t.disabled).map((t: Data) => pick(t, ['name', 'price'])),
    }),
  },
  {
    usage: 'press-campaigns/search/artists?search=<name>: find an artist\'s ID',
    path: /^press-campaigns\/search\/artists$/,
    params: ['search'],
    request: ({ search }) => `press-campaigns/search/artists?search=${encodeURIComponent(search || '')}`,
    select: ({ artists }) => (artists || []).map((a: Data) => pick(a, ['id', 'name'])),
  },
  {
    usage: 'press-campaigns/search/events?search=<title>: find published events by title',
    path: /^press-campaigns\/search\/events$/,
    params: ['search'],
    request: ({ search }) => `press-campaigns/search/events?search=${encodeURIComponent(search || '')}`,
    select: ({ events }) => (events || [])
      .filter((e: Data) => e.status === 'published')
      .map((e: Data) => pick(e, ['id', 'title', 'date_and_time', 'venue'])),
  },
  {
    usage: 'press-campaigns: the label\'s recent press releases that already went out, for its usual style',
    path: /^press-campaigns$/,
    select: ({ campaigns }) => (campaigns || [])
      .filter((c: Data) => c.status !== 'Draft' && c.writeup && c.user_role === 'owner')
      .slice(0, 3)
      .map((c: Data) => ({ ...pick(c, ['title']), writeup: String(c.writeup).substring(0, 3000) })),
  },
];

// ─── Chat ───

const MAX_ROWS = 1000;
const money = (value: Data): number => Math.round((Number(value) || 0) * 100) / 100;
const sum = (rows: Data[], amount: (row: Data) => Data = r => r.amount): number => money(rows.reduce((total, r) => total + (Number(amount(r)) || 0), 0));
const day = (value: Data): string => String(value || '').substring(0, 10);
const matches = (search: string | undefined, ...values: Data[]): boolean =>
  !search || values.some(v => String(v || '').toLowerCase().includes(search.toLowerCase()));

/** Event times are stored in UTC, and Claude gets time zones wrong */
const when = (value: Data): string | undefined => value && new Date(value).toLocaleString('en-PH', {
  timeZone: 'Asia/Manila', weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
});

/** Adds up rows here, because Claude makes mistakes with long lists of amounts */
function totals(rows: Data[], groups: Record<string, (row: Data) => string>): Data {
  const result: Data = { total: sum(rows), count: rows.length };
  for (const [name, key] of Object.entries(groups)) {
    const amounts: Record<string, number> = {};
    for (const row of rows) amounts[key(row)] = (amounts[key(row)] || 0) + (Number(row.amount) || 0);
    let entries = Object.entries(amounts);
    if (name === 'by_month') entries = entries.sort(([a], [b]) => b.localeCompare(a)).slice(0, 24);
    else entries = entries.sort(([, a], [, b]) => b - a).slice(0, 20);
    result[name] = Object.fromEntries(entries.map(([k, amount]) => [k, money(amount)]));
  }
  return result;
}

const source = (row: Data): string => row.release?.title || row.product?.name || 'Other';
const month = (row: Data): string => day(row.date_recorded).substring(0, 7);

/** Says so when there were more rows than we asked for, so totals are never presented as complete */
const partial = (body: Data, rows: Data[]): Data => (body.pagination?.total_count > rows.length
  ? { warning: `Only the latest ${rows.length} of ${body.pagination.total_count} entries are included, so the totals are incomplete. Say so, or use a shorter date range.` } : {});

const dateRange = ({ start_date, end_date }: Params): string =>
  `${start_date ? `&start_date=${start_date}` : ''}${end_date ? `&end_date=${end_date}` : ''}`;

// The label reports need both dates
const reportRange = ({ start_date, end_date }: Params): string =>
  `start_date=${start_date || '2000-01-01'}&end_date=${end_date || new Date().toISOString().substring(0, 10)}`;

const taskSummary = (t: Data): Data => ({
  ...pick(t, ['title', 'notes', 'due_date', 'status']),
  ...(t.status !== 'done' && t.due_date && t.due_date < new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' }) ? { overdue: true } : {}),
});

const eventSummary = (e: Data): Data => ({
  ...pick(e, ['id', 'title', 'venue', 'status', 'buy_shortlink']), when: when(e.date_and_time),
});

// The API only knows these with a capital, and ignores others
const statusFilter = (status: string | undefined): string =>
  (status ? `&status=${encodeURIComponent(status[0].toUpperCase() + status.slice(1).toLowerCase())}` : '');

const onlyNewest = (pagination: Data, rows: Data[] = []): Data => (pagination?.total > rows.length
  ? { warning: `Only the newest ${rows.length} of ${pagination.total} were checked. Say so.` } : {});

/** Lists also contain items that were shared with the user through collaboration, see COLLABORATION.md */
const shared = (item: Data): Data => (item.user_role && item.user_role !== 'owner' ? { shared_with_user: true } : {});

const campaignSummary = (c: Data): Data => ({
  ...pick(c, ['id', 'title', 'status']), type: c.campaign_type, draft_created_on: day(c.createdAt),
  release: c.release?.title, event: c.event?.title, has_press_release: !!plainText(c.writeup), ...shared(c),
});

const pitchSummary = (p: Data): Data => ({
  ...pick(p, ['id', 'title', 'status']), draft_created_on: day(p.createdAt),
  created_by: [p.creator?.first_name, p.creator?.last_name].filter(Boolean).join(' '),
});

/** The text of a press release, which is saved as HTML */
const plainText = (html: Data): string => String(html || '')
  .replace(/<(?:br|\/p|\/li|\/h\d|\/blockquote)\b[^>]*>/gi, '\n').replace(/<[^>]*>/g, '')
  .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
  .replace(/\n{3,}/g, '\n\n').trim();

/** For the chat. It answers the user's own questions, so it can include money, but no bank details, buyers, lyrics or PINs. */
const CHAT_LOOKUPS: Lookup[] = [
  {
    usage: 'artists?search=: artists with their IDs',
    label: 'artists',
    path: /^artists$/,
    params: ['search'],
    request: () => 'artists',
    select: ({ artists }, { search }) => list((artists || []).filter((a: Data) => matches(search, a.name)), a => pick(a, ['id', 'name', 'status', 'locked'])),
  },
  {
    usage: 'artists/<id>: profile, bio and social handles',
    label: 'the artist\'s profile',
    path: /^artists\/(\d+)$/,
    select: ({ artist }) => pick(artist, ['id', 'name', 'status', 'bio', 'band_members', 'website_page_url', 'instagram_handle', 'facebook_handle', 'twitter_handle', 'tiktok_handle', 'youtube_channel']),
  },
  {
    usage: 'artists/<id>/releases: an artist\'s releases with total earnings and royalties each',
    label: 'the artist\'s releases',
    path: /^artists\/(\d+)\/releases$/,
    select: ({ releases }) => list(releases || [], r => pick(r, ['id', 'title', 'catalog_no', 'release_date', 'status', 'total_earnings', 'total_royalties', 'recuperable_expense_balance'])),
  },
  {
    usage: 'artists/<id>/balance: total royalties, total paid out, current balance and payout threshold',
    label: 'balance',
    path: /^artists\/(\d+)\/balance$/,
    select: body => pick(body, ['artist_id', 'artist_name', 'total_royalties', 'total_payments', 'current_balance', 'payout_point', 'ready_for_payout']),
  },
  {
    usage: 'artists/<id>/earnings?start_date=&end_date=: totals by type, month and release or product, and the latest entries',
    label: 'earnings',
    path: /^artists\/(\d+)\/earnings$/,
    params: ['start_date', 'end_date'],
    request: (params, id) => `financial/artists/${id}/earnings?limit=${MAX_ROWS}${dateRange(params)}`,
    select: body => {
      const rows = body.earnings || [];
      return {
        artist: body.artist?.name, ...partial(body, rows),
        ...totals(rows, { by_type: r => r.type, by_month: month, by_release_or_product: source }),
        latest: rows.slice(0, 10).map((r: Data) => ({ date: day(r.date_recorded), type: r.type, for: source(r), amount: money(r.amount), description: r.description })),
      };
    },
  },
  {
    usage: 'artists/<id>/royalties?start_date=&end_date=: totals by month and release or product, and the latest entries',
    label: 'royalties',
    path: /^artists\/(\d+)\/royalties$/,
    params: ['start_date', 'end_date'],
    request: (params, id) => `financial/royalties?artist_id=${id}&limit=${MAX_ROWS}${dateRange(params)}`,
    select: body => {
      const rows = body.royalties || [];
      return {
        ...partial(body, rows), ...totals(rows, { by_month: month, by_release_or_product: source }),
        latest: rows.slice(0, 10).map((r: Data) => ({ date: day(r.date_recorded), for: source(r), amount: money(r.amount), description: r.description })),
      };
    },
  },
  {
    usage: 'artists/<id>/payments?start_date=&end_date=: payouts and advances to an artist',
    label: 'payments',
    path: /^artists\/(\d+)\/payments$/,
    params: ['start_date', 'end_date'],
    request: (_params, id) => `financial/payments?artist_id=${id}`,
    select: ({ payments }, { start_date, end_date }) => {
      const rows = (payments || []).filter((p: Data) => (!start_date || day(p.date_paid) >= start_date) && (!end_date || day(p.date_paid) <= end_date));
      return {
        total_paid: sum(rows.filter((p: Data) => p.status === 'succeeded')),
        ...list(rows.sort(newestFirst('date_paid')), p => ({ date: day(p.date_paid), amount: money(p.amount), status: p.status, description: p.description })),
      };
    },
  },
  {
    usage: 'artists/<id>/team: team members and invites',
    label: 'the team',
    path: /^artists\/(\d+)\/team$/,
    select: ({ teamMembers }) => list(teamMembers || [], t => pick(t, ['name', 'status'])),
  },
  {
    usage: 'releases?search=&status=: releases by title, artist or catalog number, newest first. status is Draft, For Submission, Pending, Live or Taken Down',
    label: 'releases',
    path: /^releases$/,
    params: ['search', 'status'],
    request: () => 'releases',
    select: ({ releases }, { search, status }) => list(
      (releases || [])
        .filter((r: Data) => matches(search, r.title, r.catalog_no, ...names(r.artists)) && (!status || String(r.status).toLowerCase() === status.toLowerCase()))
        .sort(newestFirst('release_date')),
      r => ({ ...pick(r, ['id', 'title', 'catalog_no', 'release_date', 'status']), artists: names(r.artists) }),
    ),
  },
  {
    usage: 'releases/<id>: details, artists, tracks and streaming links',
    label: 'release details',
    path: /^releases\/(\d+)$/,
    select: ({ release }) => ({
      ...pick(release, ['id', 'title', 'catalog_no', 'UPC', 'release_date', 'status', 'description', 'spotify_link', 'apple_music_link', 'youtube_link']),
      has_cover_art: !!release?.cover_art,
      artists: names(release?.artists),
      tracks: (release?.songs || []).map((s: Data) => ({
        track_number: s.ReleaseSong?.track_number ?? s.track_number, ...pick(s, ['title', 'isrc']), has_audio: !!s.audio_file, has_lyrics: !!s.lyrics,
      })),
    }),
  },
  {
    usage: 'releases/<id>/earnings: a release\'s total earnings, by type and month',
    label: 'release earnings',
    path: /^releases\/(\d+)\/earnings$/,
    select: body => ({ title: body.release_title, ...totals(body.earnings || [], { by_type: r => r.type, by_month: month }) }),
  },
  {
    usage: 'releases/<id>/song-earnings: a release\'s earnings per song. Some earnings are for the whole release and not a song',
    label: 'song earnings',
    path: /^releases\/(\d+)\/song-earnings$/,
    request: (_params, id) => `financial/releases/${id}/song-earnings`,
    select: ({ release_title, breakdown }) => ({
      title: release_title, total: sum(breakdown || [], r => r.total_earnings),
      ...list(breakdown || [], r => ({ song: r.song_title || 'Whole release', total_earnings: money(r.total_earnings) })),
    }),
  },
  {
    usage: 'releases/<id>/song-splits: each artist\'s royalty percentages per song. They only apply to earnings for that song',
    label: 'song splits',
    path: /^releases\/(\d+)\/song-splits$/,
    request: (_params, id) => `financial/releases/${id}/song-collaborator-royalties`,
    select: ({ release_title, songs }) => ({
      title: release_title,
      ...list(songs || [], s => ({
        song: s.title,
        splits: (s.collaborators || []).map((c: Data) => ({
          artist: c.artist_name,
          ...Object.fromEntries(['streaming', 'sync', 'download', 'physical'].map(type =>
            [type, `${Math.round(c[`${type}_royalty_percentage`] * 1000) / 10}% of ${c[`${type}_royalty_type`]}`])),
        })),
      })),
    }),
  },
  {
    usage: 'tasks: unfinished release tasks assigned to the user, soonest due first',
    label: 'your tasks',
    path: /^tasks$/,
    request: () => 'releases/my-tasks',
    select: ({ tasks }) => list(tasks || [], t => ({ ...taskSummary(t), release: pick(t.release, ['id', 'title', 'release_date']) })),
  },
  {
    usage: 'releases/<id>/tasks: everyone\'s tasks for a release, with who they are assigned to',
    label: 'release tasks',
    path: /^releases\/(\d+)\/tasks$/,
    select: ({ tasks }) => list(tasks || [], t => ({
      ...taskSummary(t), assigned_to: t.assignedUser && [t.assignedUser.first_name, t.assignedUser.last_name].filter(Boolean).join(' '),
    })),
  },
  {
    usage: 'events?search=&when=: events with their IDs. when is upcoming or past',
    label: 'events',
    path: /^events$/,
    params: ['search', 'when'],
    request: () => 'events',
    select: ({ events }, { search, when: period }) => {
      const today = new Date().setHours(0, 0, 0, 0);
      const time = (e: Data) => Math.max(...[e.date_and_time, ...(e.days || []).map((d: Data) => d.date_and_time)].map(d => new Date(d).getTime() || 0));
      const rows = (events || []).filter((e: Data) => matches(search, e.title, e.venue)
        && (!period || (period === 'upcoming') === time(e) >= today));
      return list(rows.sort((a: Data, b: Data) => (period === 'upcoming' ? time(a) - time(b) : time(b) - time(a))), eventSummary);
    },
  },
  {
    usage: 'events/<id>: details, and tickets sold, pending and remaining per ticket type',
    label: 'event details',
    path: /^events\/(\d+)$/,
    select: ({ event }) => ({
      ...eventSummary(event || {}), ...pick(event, ['venue_address', 'description', 'external_ticket_link', 'ticketing_enabled']),
      closes: when(event?.close_time),
      days: (event?.days || []).map((d: Data) => ({ label: d.label, when: when(d.date_and_time) })),
      ticket_types: (event?.ticketTypes || []).map((t: Data) => pick(t, ['name', 'price', 'max_tickets', 'sold_tickets', 'pending_tickets', 'remaining_tickets', 'disabled'])),
    }),
  },
  {
    usage: 'events/<id>/sales: tickets sold, checked in, and revenue before and after fees',
    label: 'ticket sales',
    path: /^events\/(\d+)\/sales$/,
    request: (_params, id) => `events/ticket-summary?event_id=${id}`,
    select: ({ summary }) => ({
      ...pick(summary, ['total_tickets_sold', 'total_checked_in', 'total_revenue', 'total_processing_fee', 'platform_fee', 'tax', 'net_revenue']),
      by_ticket_type: (summary?.by_ticket_type || []).map((t: Data) => pick(t, ['name', 'revenue'])),
    }),
  },
  {
    usage: 'products?search=: merch products with prices',
    label: 'products',
    path: /^products$/,
    params: ['search'],
    request: ({ search }) => `products?limit=100${search ? `&search=${encodeURIComponent(search)}` : ''}`,
    select: ({ products, total }) => ({ ...list(products || [], p => pick(p, ['id', 'name', 'sku', 'price', 'status', 'locked'])), total }),
  },
  {
    usage: 'products/dashboard: merch sales totals, best sellers, latest sales and products out of stock',
    label: 'merch sales',
    path: /^products\/dashboard$/,
    select: body => ({
      ...pick(body.summary, ['total_products', 'active_products', 'total_earnings', 'earnings_last_30_days', 'out_of_stock_count', 'total_inventory_units']),
      by_month: Object.fromEntries((body.sales_trend || []).map((t: Data) => [t.month, money(t.total)])),
      top_products: (body.top_products || []).map((t: Data) => ({ ...pick(t.product, ['id', 'name']), ...pick(t, ['total', 'total_earnings', 'count']) })),
      latest_sales: (body.latest_sales || []).map((s: Data) => ({ date: day(s.date_recorded), product: s.product?.name, amount: money(s.amount) })),
      out_of_stock: names(body.out_of_stock),
    }),
  },
  {
    usage: 'products/<id>/sales: one product\'s total earnings, by month',
    label: 'product sales',
    path: /^products\/(\d+)\/sales$/,
    request: (_params, id) => `products/${id}/earnings`,
    select: body => totals(body.earnings || [], { by_month: month }),
  },
  {
    usage: 'notifications: the user\'s latest notifications',
    label: 'notifications',
    path: /^notifications$/,
    select: ({ notifications, unread_count }) => ({ unread_count, ...list((notifications || []).slice(0, 15), n => pick(n, ['title', 'message', 'is_read', 'createdAt'])) }),
  },
  {
    usage: 'label/earnings?start_date=&end_date=: the whole label\'s earnings by type (admins)',
    label: 'label earnings',
    path: /^label\/earnings$/,
    params: ['start_date', 'end_date'],
    request: params => `financial/admin/earnings-summary?${reportRange(params)}`,
    select: body => {
      const types = pick(body, ['streaming_earnings', 'download_earnings', 'physical_earnings', 'sync_earnings', 'merch_earnings']);
      return { total: money(Object.values(types).reduce((a: number, b) => a + Number(b), 0)), ...types };
    },
  },
  {
    usage: 'label/top-releases?start_date=&end_date=: the highest earning releases',
    label: 'top releases',
    path: /^label\/top-releases$/,
    params: ['start_date', 'end_date'],
    request: ({ start_date, end_date }) => `dashboard/top-earning-releases?limit=20${start_date ? `&startDate=${start_date}` : ''}${end_date ? `&endDate=${end_date}` : ''}`,
    select: ({ releases }) => list(releases || [], r => pick(r, ['id', 'title', 'catalog_no', 'artist_name', 'total_earnings'])),
  },
  {
    usage: 'label/payments-royalties?start_date=&end_date=: payouts and royalties per artist, and overall (admins)',
    label: 'payments and royalties',
    path: /^label\/payments-royalties$/,
    params: ['start_date', 'end_date'],
    request: params => `financial/admin/payments-royalties-summary?${reportRange(params)}`,
    select: body => ({
      ...pick(body, ['overall_total_payments', 'overall_total_royalties', 'total_new_recuperable_expense', 'total_recuperated_expense']),
      ...list(body.artist_summaries || [], a => pick(a, ['artist_id', 'artist_name', 'total_payments', 'total_royalties'])),
    }),
  },
  {
    usage: 'label/balances: every artist\'s balance, and who is ready for payment (admins)',
    label: 'artist balances',
    path: /^label\/balances$/,
    request: () => 'financial/admin/balance-summary?limit=200',
    select: body => ({
      ...pick(body.summary, ['total_balance', 'total_due_for_payment', 'ready_for_payment', 'paused_payouts']), ...partial(body, body.data || []),
      ...list(body.data || [], a => pick(a, ['id', 'name', 'total_balance', 'payout_point', 'due_for_payment', 'ready_for_payment', 'has_payment_method', 'hold_payouts'])),
    }),
  },
  {
    usage: 'label/wallet: the label\'s wallet balance for payouts (admins)',
    label: 'the wallet balance',
    path: /^label\/wallet$/,
    request: () => 'financial/wallet/balance',
    select: body => pick(body, ['balance']),
  },
  {
    usage: 'fundraisers: fundraisers with the amount raised and number of donations, including ones shared with the user',
    label: 'fundraisers',
    path: /^fundraisers$/,
    select: ({ fundraisers }) => list(fundraisers || [], f => ({ ...pick(f, ['id', 'title', 'status', 'totalRaised', 'donationCount']), ...shared(f) })),
  },
  {
    usage: 'press-campaigns?search=&status=: press campaigns (press releases) with their IDs, newest first. status is Draft, Published or Sent. Includes ones shared with the user',
    label: 'press campaigns',
    path: /^press-campaigns$/,
    params: ['search', 'status'],
    request: ({ status }) => `press-campaigns?limit=50${statusFilter(status)}`,
    select: ({ campaigns, pagination }, { search }) => ({
      // The API's own search is case-sensitive and only covers titles
      ...list((campaigns || []).filter((c: Data) => matches(search, c.title, c.artist?.name, c.release?.title, c.event?.title)), campaignSummary),
      ...onlyNewest(pagination, campaigns),
    }),
  },
  {
    usage: 'press-campaigns/<id>: a press campaign\'s press release text, artists, links, and which files it has',
    label: 'the press campaign',
    path: /^press-campaigns\/(\d+)$/,
    select: ({ campaign }) => ({
      ...campaignSummary(campaign || {}),
      artists: names(campaign?.release?.artists || [campaign?.artist].filter(Boolean)),
      press_release: plainText(campaign?.writeup).substring(0, 10000),
      links: (campaign?.links || []).map((l: Data) => pick(l, ['label', 'url'])),
      has_cover_art: !!(campaign?.cover_art || campaign?.release?.cover_art || campaign?.event?.poster_url),
      has_mp3: !!campaign?.mp3_file,
      photos: (campaign?.artistPhotos || []).length,
    }),
  },
  {
    usage: 'sync-licensing?search=&status=: sync licensing pitches with their IDs and songs, newest first. status is Draft or Sent. The date a pitch was sent is not recorded (admins)',
    label: 'sync licensing pitches',
    path: /^sync-licensing$/,
    params: ['search', 'status'],
    request: ({ status }) => `sync-licensing?limit=50${/^deleted$/i.test(status || '') ? '' : statusFilter(status)}`,
    select: ({ pitches, pagination }, { search }) => ({
      ...list(
        (pitches || []).filter((p: Data) => matches(search, p.title, p.description, ...(p.songs || []).flatMap((s: Data) => [s.title, ...names(s.release?.artists)]))),
        p => ({ ...pitchSummary(p), songs: (p.songs || []).map((s: Data) => s.title) }),
      ),
      ...onlyNewest(pagination, pitches),
    }),
  },
  {
    usage: 'sync-licensing/<id>: a pitch\'s description, and its songs with artist, release, and whether each has lyrics and a master file (admins)',
    label: 'the pitch',
    path: /^sync-licensing\/(\d+)$/,
    // The API still returns deleted pitches, which the dashboard doesn't show
    select: ({ pitch }) => (pitch?.status === 'Deleted' ? { status: 'Deleted' } : {
      ...pitchSummary(pitch || {}), description: pitch?.description,
      songs: (pitch?.songs || []).map((s: Data) => ({
        ...pick(s, ['title', 'isrc', 'ai_summary']), artists: names(s.release?.artists), release: s.release?.title,
        has_lyrics: !!s.lyrics, has_master: !!s.audio_file,
      })),
    }),
  },
];

const MAX_LIST = 50;

function list(rows: Data[], select: (row: Data) => Data): Data {
  const items = rows.slice(0, MAX_LIST).map(select);
  return { count: rows.length, ...(rows.length > MAX_LIST ? { note: `Only the first ${MAX_LIST} are shown. Use search to narrow it down.` } : {}), items };
}

export const LOOKUPS = { press: PRESS_LOOKUPS, chat: CHAT_LOOKUPS };

/** Finds the lookup for a path from Claude, and builds the API path. Only known paths and parameters get through. */
export function parseLookup(lookups: Lookup[], input: string): { lookup: Lookup; apiPath: string; params: Params } | null {
  const [path, query = ''] = input.trim().replace(/^\/+/, '').split('?', 2);
  for (const lookup of lookups) {
    const match = path.match(lookup.path);
    if (!match) continue;
    const params: Params = {};
    for (const [name, value] of new URLSearchParams(query)) {
      if (!value || !lookup.params?.includes(name)) continue;
      if (name.endsWith('_date') && !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
      if (name === 'when' && !['upcoming', 'past'].includes(value)) return null;
      params[name] = value.substring(0, 100);
    }
    return { lookup, params, apiPath: lookup.request ? lookup.request(params, match[1]) : path };
  }
  return null;
}

/** Tells the user what Claude is looking up, e.g. "Checking earnings and balance" */
export function describeLookups(paths: string[]): string {
  const found = paths.map(path => parseLookup(CHAT_LOOKUPS, path)).filter(f => f !== null);
  const searches = [...new Set(found.map(f => f.params.search).filter(Boolean))];
  if (searches.length === 1) return `Searching for "${searches[0]}"`;
  const labels = [...new Set(found.map(f => f.lookup.label))];
  if (!labels.length || labels.length > 3) return 'Checking your data';
  return `Checking ${labels.join(', ').replace(/, ([^,]*)$/, ' and $1')}`;
}
