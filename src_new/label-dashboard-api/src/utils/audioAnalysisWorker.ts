/**
 * Child process that runs one part of the analysis of one song and exits. Started by audioAnalysis.ts.
 *
 * Essentia's WASM memory grows with the audio and is never given back, and its calls block the event
 * loop for seconds, so this must not run inside the API process. Don't import models or the database here.
 */
import * as fs from 'fs';
import * as os from 'os';
import { extractDSPFeatures, extractMoodScores } from './audioFeatures';

export interface AnalysisJob {
  part: 'dsp' | 'mood';
  filePath: string;
  totalSeconds: number | null;
}

export type AnalysisMessage =
  | { type: 'dsp'; data: Awaited<ReturnType<typeof extractDSPFeatures>> }
  | { type: 'mood'; data: Awaited<ReturnType<typeof extractMoodScores>> };

// If the server runs out of memory, Linux should kill this process and not the API
try { fs.writeFileSync('/proc/self/oom_score_adj', '1000'); } catch { /* not on Linux */ }
try { os.setPriority(10); } catch { /* best effort */ }

const send = (message: AnalysisMessage) =>
  new Promise<void>((resolve, reject) => process.send!(message, (err: Error | null) => (err ? reject(err) : resolve())));

process.once('message', async ({ part, filePath, totalSeconds }: AnalysisJob) => {
  try {
    await send(part === 'dsp'
      ? { type: 'dsp', data: await extractDSPFeatures(filePath, { maxSeconds: 60, totalSeconds }) }
      : { type: 'mood', data: await extractMoodScores(filePath) });
    process.exit(0);
  } catch (err) {
    console.error(`[audioAnalysis] ${part} extraction failed:`, err);
    process.exit(1);
  }
});

// The API stopped, so there is nobody to send results to
process.once('disconnect', () => process.exit(1));
