import type { Context } from 'aws-lambda';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { extractMoodScores, MAX_SECONDS, MoodScores } from './analysis';
import { decodeMp3ToMono } from './audio';
import { getSongsWithoutMood, requireEnv, saveMood } from './system-api';

/** The daily schedule sends neither. `limit` is for trying the job on a few songs. */
interface JobEvent {
  limit?: number;
}

// The same names as in the API: Lambda doesn't allow setting AWS_ACCESS_KEY_ID. Without them, the function's role is used
const { S3_ACCESS_KEY, S3_SECRET_KEY } = process.env;
const s3 = new S3Client(S3_ACCESS_KEY && S3_SECRET_KEY
  ? { credentials: { accessKeyId: S3_ACCESS_KEY, secretAccessKey: S3_SECRET_KEY } }
  : {});

// The API makes 192 kbps MP3s, so this is enough for the part that is analysed
const MAX_BYTES = (MAX_SECONDS + 10) * (192_000 / 8);

// Stop when less time than this is left. The next run continues with the remaining songs
const STOP_BEFORE_MS = 90_000;

async function downloadStart(key: string): Promise<Uint8Array | null> {
  try {
    const { Body } = await s3.send(new GetObjectCommand({
      Bucket: requireEnv('S3_BUCKET_MASTERS'), Key: key, Range: `bytes=0-${MAX_BYTES - 1}`,
    }));
    return await Body!.transformToByteArray();
  } catch (err: any) {
    if (err?.name === 'NoSuchKey') return null;
    throw err;
  }
}

export async function analyseMp3(mp3: Uint8Array): Promise<MoodScores> {
  return extractMoodScores(await decodeMp3ToMono(mp3));
}

/**
 * Scores the mood of songs that don't have one yet. A song that can't be analysed is logged and skipped, but
 * problems with S3 or the API fail the run, so that AWS tries again and it shows up in the error count.
 */
export const handler = async (event: JobEvent = {}, context?: Context) => {
  const allSongs = await getSongsWithoutMood();
  const songs = allSongs.slice(0, event.limit ?? allSongs.length);
  const totals = { found: allSongs.length, saved: 0, skipped: 0, failed: 0, left: 0 };

  for (const [index, key] of songs.entries()) {
    if (context && context.getRemainingTimeInMillis() < STOP_BEFORE_MS) {
      totals.left = songs.length - index;
      break;
    }

    const mp3 = await downloadStart(key);
    if (!mp3) {
      console.warn(`Skipped, because the file no longer exists: ${key}`);
      totals.skipped++;
      continue;
    }

    let mood: MoodScores;
    try {
      mood = await analyseMp3(mp3);
    } catch (err) {
      console.error(`Could not analyse ${key}:`, err);
      totals.failed++;
      continue;
    }

    if (await saveMood(key, mood)) {
      console.log(`Saved ${key}:`, JSON.stringify(mood));
      totals.saved++;
    } else {
      console.warn(`Skipped, because no song uses this file any more: ${key}`);
      totals.skipped++;
    }
  }

  console.log('Done:', JSON.stringify(totals));
  return totals;
};
