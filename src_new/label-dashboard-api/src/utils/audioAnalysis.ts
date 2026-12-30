import { fork } from 'child_process';
import * as path from 'path';
import type { AnalysisJob, AnalysisMessage } from './audioAnalysisWorker';

// .js in production, .ts under tsx
const WORKER = path.join(__dirname, `audioAnalysisWorker${path.extname(__filename)}`);
const TIMEOUT_MS = 10 * 60 * 1000;

/**
 * Runs one part of the audio analysis in a separate process, which exits afterwards so that its memory
 * is freed. Run the parts one after the other: together they need too much memory. Resolves when the
 * process has ended and `onResult` is done, and rejects if either failed.
 */
export function analyseAudioFile(job: AnalysisJob, onResult: (message: AnalysisMessage) => Promise<void>): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = fork(WORKER, [], {
      // Keep the API's Node flags (tsx loader, heap limit), but not its debugger port
      execArgv: process.execArgv.filter(arg => !arg.startsWith('--inspect')),
    });
    const saves: Promise<void>[] = [];
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      Promise.all(saves).then(() => (error ? reject(error) : resolve()), reject);
    };
    const timer = setTimeout(() => child.kill('SIGKILL'), TIMEOUT_MS);

    child.on('message', (message: AnalysisMessage) => {
      const save = onResult(message);
      save.catch(() => { /* reported by finish */ });
      saves.push(save);
    });
    child.on('error', finish);
    child.on('close', (code, signal) =>
      finish(code === 0 ? undefined : new Error(`Audio analysis process ended with ${signal ?? `code ${code}`}`))
    );
    child.send(job, err => { if (err) finish(err); });
  });
}
