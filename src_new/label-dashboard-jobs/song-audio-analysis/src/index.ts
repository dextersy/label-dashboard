import type { S3Event } from 'aws-lambda';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { extractDspFeatures, extractMoodScores, MAX_SECONDS } from './analysis';
import { decodeMp3ToMono } from './audio';
import { AnalysisResult, saveAnalysis } from './system-api';

/** For running the job by hand, e.g. for a song uploaded before the job existed. */
interface ManualEvent {
  bucket: string;
  key: string;
}

const s3 = new S3Client({});

// The API makes 192 kbps MP3s, so this is enough for the part that is analysed
const MAX_BYTES = (MAX_SECONDS + 10) * (192_000 / 8);

async function downloadStart(bucket: string, key: string): Promise<Uint8Array | null> {
  try {
    const { Body } = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key, Range: `bytes=0-${MAX_BYTES - 1}` }));
    return await Body!.transformToByteArray();
  } catch (err: any) {
    if (err?.name === 'NoSuchKey') return null;
    throw err;
  }
}

export async function analyseMp3(mp3: Uint8Array): Promise<{ result: Omit<AnalysisResult, 'audio_file_mp3'>; errors: unknown[] }> {
  const audio = await decodeMp3ToMono(mp3);
  const result: Omit<AnalysisResult, 'audio_file_mp3'> = {};
  const errors: unknown[] = [];
  try {
    result.dsp = extractDspFeatures(audio);
  } catch (err) {
    errors.push(err);
  }
  try {
    result.mood = await extractMoodScores(audio);
  } catch (err) {
    errors.push(err);
  }
  return { result, errors };
}

async function processFile(bucket: string, key: string): Promise<void> {
  const mp3 = await downloadStart(bucket, key);
  if (!mp3) {
    console.warn(`Skipped, because the file no longer exists: ${key}`);
    return;
  }
  const { result, errors } = await analyseMp3(mp3);
  console.log(`Analysed ${key}:`, JSON.stringify(result));
  errors.forEach(err => console.error('Part of the analysis failed:', err));

  if (result.dsp || result.mood) {
    const saved = await saveAnalysis({ audio_file_mp3: key, ...result });
    if (!saved) {
      console.warn(`Skipped, because no song uses this file (replaced or deleted): ${key}`);
      return;
    }
  }
  // Fail the invocation, so that AWS tries again and it shows up in the Lambda's error count
  if (errors.length > 0) throw errors[0];
}

export const handler = async (event: S3Event | ManualEvent): Promise<void> => {
  const files = 'Records' in event
    ? event.Records.map(({ s3: { bucket, object } }) => ({
        bucket: bucket.name,
        key: decodeURIComponent(object.key.replace(/\+/g, ' ')),
      }))
    : [{ bucket: event.bucket, key: event.key }];

  for (const { bucket, key } of files) {
    if (!bucket || !/\/MP3\/[^/]+\.mp3$/i.test(key ?? '')) {
      console.warn(`Skipped, because this is not a master's MP3: ${key}`);
      continue;
    }
    await processFile(bucket, key);
  }
};
