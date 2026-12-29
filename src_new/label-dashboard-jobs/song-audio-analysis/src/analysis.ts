/**
 * The same analysis as label-dashboard-api/src/utils/audioFeatures.ts, which the API runs itself when
 * AUDIO_ANALYSIS is not "lambda". Change both together, or songs can no longer be compared. The only
 * difference: to save memory, the API uses 60 seconds of the song for the DSP features, not 300.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as tf from '@tensorflow/tfjs-core';
import { loadGraphModel, GraphModel } from '@tensorflow/tfjs-converter';
import { setWasmPaths } from '@tensorflow/tfjs-backend-wasm';
import { MonoAudio, resample } from './audio';

const { EssentiaWASM, Essentia, EssentiaModel } = require('essentia.js');

export interface DspFeatures {
  bpm?: number;
  key?: string;
  scale?: string;
  keyStrength?: number;
  energy?: number;
  danceability?: number;
  dynamicComplexity?: number;
  loudness?: number;
}

const MOODS = ['happy', 'sad', 'aggressive', 'relaxed', 'party'] as const;
export type MoodScores = Record<(typeof MOODS)[number], number>;

/** Seconds of the song needed by the analysis. */
export const MAX_SECONDS = 300;

const essentia = new Essentia(EssentiaWASM);

export function extractDspFeatures(audio: MonoAudio): DspFeatures {
  const features: DspFeatures = {};
  const vector = essentia.arrayToVector(resample(audio, 44100, MAX_SECONDS));
  const run = (name: string, algorithm: () => void) => {
    try {
      algorithm();
    } catch (err) {
      console.error(`[analysis] ${name} failed:`, err);
    }
  };
  try {
    run('PercivalBpmEstimator', () => { features.bpm = Math.round(essentia.PercivalBpmEstimator(vector).bpm); });
    run('KeyExtractor', () => {
      const { key, scale, strength } = essentia.KeyExtractor(vector);
      Object.assign(features, { key, scale, keyStrength: strength });
    });
    run('Energy', () => { features.energy = essentia.Energy(vector).energy; });
    run('Danceability', () => { features.danceability = essentia.Danceability(vector).danceability; });
    run('DynamicComplexity', () => {
      const { dynamicComplexity, loudness } = essentia.DynamicComplexity(vector);
      Object.assign(features, { dynamicComplexity, loudness });
    });
  } finally {
    vector.delete();
  }
  if (Object.keys(features).length === 0) throw new Error('No audio features could be extracted');
  return features;
}

// ── Mood (MusiCNN classifiers) ────────────────────────────────────────────────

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
  const pcm = resample(audio, 16000, 60);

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
