import type { DspFeatures, MoodScores } from './analysis';

export interface AnalysisResult {
  audio_file_mp3: string;
  dsp?: DspFeatures;
  mood?: MoodScores;
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

// Kept between invocations: the API only allows a few logins every 5 minutes
let token: string | null = null;

async function post(endpoint: string, body: unknown, auth = true): Promise<Response> {
  const send = () => fetch(`${requireEnv('API_BASE_URL').replace(/\/$/, '')}/api/system${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  // A connection kept from an earlier request may have been closed while the Lambda was busy or paused
  return send().catch(async () => {
    await new Promise(resolve => setTimeout(resolve, 1000));
    return send();
  });
}

async function login(): Promise<void> {
  const res = await post('/auth/login', { email: requireEnv('API_USERNAME'), password: requireEnv('API_PASSWORD') }, false);
  if (!res.ok) throw new Error(`System API login failed: HTTP ${res.status}`);
  token = ((await res.json()) as { token: string }).token;
}

/**
 * Saves the results. Returns false if no song uses the file. The API saves the file on the song just
 * after uploading it, which is what starts this Lambda, so "not found" is retried for a while.
 */
export async function saveAnalysis(result: AnalysisResult, retryDelaysMs = [5_000, 15_000, 30_000]): Promise<boolean> {
  if (!token) await login();
  for (let attempt = 0; ; attempt++) {
    let res = await post('/song-audio-analysis', result);
    if (res.status === 401) {
      await login();
      res = await post('/song-audio-analysis', result);
    }
    if (res.ok) return true;
    const error = ((await res.json().catch(() => null)) as { error?: string } | null)?.error;
    if (res.status !== 404 || error !== 'SONG_NOT_FOUND') {
      throw new Error(`Could not save the analysis: HTTP ${res.status} ${error ?? ''}`);
    }
    if (attempt >= retryDelaysMs.length) return false;
    await new Promise(resolve => setTimeout(resolve, retryDelaysMs[attempt]));
  }
}
