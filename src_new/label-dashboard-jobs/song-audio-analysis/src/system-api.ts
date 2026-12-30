import type { MoodScores } from './analysis';

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

let token: string | null = null;

async function send(method: 'GET' | 'POST', endpoint: string, body?: unknown): Promise<Response> {
  const attempt = () => fetch(`${requireEnv('API_BASE_URL').replace(/\/$/, '')}/api/system${endpoint}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  // A connection kept from an earlier request may have been closed during the analysis
  return attempt().catch(async () => {
    await new Promise(resolve => setTimeout(resolve, 1000));
    return attempt();
  });
}

async function login(): Promise<void> {
  token = null;
  const res = await send('POST', '/auth/login', { email: requireEnv('API_USERNAME'), password: requireEnv('API_PASSWORD') });
  if (!res.ok) throw new Error(`System API login failed: HTTP ${res.status}`);
  token = ((await res.json()) as { token: string }).token;
}

async function request(method: 'GET' | 'POST', endpoint: string, body?: unknown): Promise<Response> {
  if (!token) await login();
  const res = await send(method, endpoint, body);
  if (res.status !== 401) return res;
  await login(); // the token has expired
  return send(method, endpoint, body);
}

/** The MP3s (S3 keys) of songs without mood scores, newest first. */
export async function getSongsWithoutMood(): Promise<string[]> {
  const res = await request('GET', '/songs-without-mood');
  if (!res.ok) throw new Error(`Could not get the songs: HTTP ${res.status}`);
  return ((await res.json()) as { audio_files: string[] }).audio_files;
}

/** Returns false if no song uses the file any more, because it was replaced or deleted during the run. */
export async function saveMood(audioFileMp3: string, mood: MoodScores): Promise<boolean> {
  const res = await request('POST', '/song-mood', { audio_file_mp3: audioFileMp3, mood });
  if (res.ok) return true;
  const error = ((await res.json().catch(() => null)) as { error?: string } | null)?.error;
  if (res.status === 404 && error === 'SONG_NOT_FOUND') return false;
  throw new Error(`Could not save the mood: HTTP ${res.status} ${error ?? ''}`);
}
