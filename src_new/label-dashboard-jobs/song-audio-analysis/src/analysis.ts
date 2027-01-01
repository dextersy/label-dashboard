/**
 * The same analysis as extractMoodScores() in label-dashboard-api/src/utils/audioFeatures.ts.
 * Change both together, or songs can no longer be compared.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as tf from '@tensorflow/tfjs-core';
import { loadGraphModel, GraphModel } from '@tensorflow/tfjs-converter';
import { setWasmPaths } from '@tensorflow/tfjs-backend-wasm';
import { MonoAudio, resample } from './audio';

const { EssentiaWASM, EssentiaModel } = require('essentia.js');

const MOODS = ['happy', 'sad', 'aggressive', 'relaxed', 'party'] as const;
export type MoodScores = Record<(typeof MOODS)[number], number>;

/** Seconds of the song needed by the analysis. */
export const MAX_SECONDS = 60;

let models: Promise<Map<string, GraphModel>> | null = null;

async function loadModels(): Promise<Map<string, GraphModel>> {
  tf.env().set('WASM_HAS_MULTITHREAD_SUPPORT', false); // its worker files aren't in the bundle
  setWasmPaths(__dirname + path.sep);
  if (!(await tf.setBackend('wasm'))) throw new Error('Could not start the TensorFlow WASM backend');
  await tf.ready();

  const loaded = new Map<string, GraphModel>();
  for (const mood of MOODS) {
    const dir = path.join(__dirname, 'models', mood);
    const { weightsManifest, ...model } = JSON.parse(fs.readFileSync(path.join(dir, 'model.json'), 'utf8'));
    const weights = fs.readFileSync(path.join(dir, weightsManifest[0].paths[0]));
    loaded.set(mood, await loadGraphModel({
      load: async () => ({
        ...model,
        weightSpecs: weightsManifest[0].weights,
        weightData: new Uint8Array(weights).buffer,
      }),
    }));
  }
  return loaded;
}

const MAX_PATCHES = 5;

/** Groups mel frames into patches, zero-padding audio too short for one, and picks up to MAX_PATCHES evenly. */
function selectPatches(frames: number[][], patchSize: number, melBands: number): number[][][] {
  if (frames.length < patchSize) {
    return [[...frames, ...Array.from({ length: patchSize - frames.length }, () => new Array(melBands).fill(0))]];
  }
  const count = Math.floor(frames.length / patchSize);
  const indexes = count <= MAX_PATCHES
    ? Array.from({ length: count }, (_, i) => i)
    : Array.from({ length: MAX_PATCHES }, (_, i) => Math.round((i * (count - 1)) / (MAX_PATCHES - 1)));
  return indexes.map(i => frames.slice(i * patchSize, (i + 1) * patchSize));
}

export async function extractMoodScores(audio: MonoAudio): Promise<MoodScores> {
  const pcm = resample(audio, 16000, MAX_SECONDS);

  // Frame by frame, because computeFrameWise() is broken in essentia.js 0.1.3 on Node.js
  const extractor = new EssentiaModel.EssentiaTFInputExtractor(EssentiaWASM, 'musicnn');
  const frames: number[][] = [];
  let last: any = null;
  try {
    for (let start = 0; start + extractor.frameSize <= pcm.length; start += Math.floor(extractor.frameSize / 2)) {
      last = extractor.compute(pcm.subarray(start, start + extractor.frameSize));
      frames.push(last.melSpectrum);
    }
  } finally {
    extractor.delete();
  }
  if (!last) throw new Error('The audio is too short for mood analysis');
  const patches = selectPatches(frames, last.patchSize, last.melBandsSize);

  models ??= loadModels();
  const loaded = await models.catch(err => { models = null; throw err; });
  const scores = {} as MoodScores;
  for (const mood of MOODS) {
    let sum = 0;
    for (const patch of patches) {
      const input = tf.tensor3d([patch] as number[][][]);
      const output = loaded.get(mood)!.execute({ 'model/Placeholder': input }, 'model/Sigmoid') as tf.Tensor;
      sum += (await output.data())[1]; // [other, mood]
      input.dispose();
      output.dispose();
    }
    scores[mood] = sum / patches.length;
  }
  return scores;
}
