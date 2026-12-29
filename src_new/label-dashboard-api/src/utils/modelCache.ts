/**
 * Disk cache for Essentia TF.js model files.
 *
 * Essentia hosts models as TF1 frozen graphs (.pb). This module:
 *   1. Downloads the Essentia metadata JSON to discover the .pb URL.
 *   2. Downloads the .pb file.
 *   3. Converts it to TF.js GraphModel format (model.json + .bin shard)
 *      using convertFrozenGraph() — no Python required.
 *   4. Loads the converted files straight from disk.
 *
 * Subsequent process startups skip download+conversion.
 * Total footprint: ~26 MB for 7 mood classifiers.
 */

import * as fs from 'fs';
import * as path from 'path';
import { convertFrozenGraph } from './convertEssentiaModel';

const CACHE_DIR = path.join(__dirname, '../../model-cache');
const CONVERTED_DIR = path.join(CACHE_DIR, 'converted');

// ── Download helpers ──────────────────────────────────────────────────────────

async function downloadBinary(url: string, destPath: string): Promise<Buffer> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`[modelCache] Failed to download ${url}: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(destPath, buf);
  return buf;
}

/**
 * Given an Essentia metadata JSON URL (e.g. mood_happy-musicnn-msd-2.json),
 * downloads the referenced .pb file and converts it to TF.js GraphModel format.
 * Returns the local directory path of the converted model.json.
 */
async function downloadAndConvertModel(essentiaMetaUrl: string): Promise<string> {
  // Derive a stable directory name from the metadata URL
  const metaName = path.basename(essentiaMetaUrl, '.json'); // e.g. "mood_happy-musicnn-msd-2"
  const outDir = path.join(CONVERTED_DIR, metaName);
  const modelJsonPath = path.join(outDir, 'model.json');

  if (fs.existsSync(modelJsonPath)) return outDir; // already converted

  console.log(`[modelCache] Fetching Essentia metadata: ${path.basename(essentiaMetaUrl)}`);
  const metaRes = await fetch(essentiaMetaUrl);
  if (!metaRes.ok) throw new Error(`[modelCache] Failed to fetch ${essentiaMetaUrl}: HTTP ${metaRes.status}`);
  const meta = (await metaRes.json()) as any;

  // Essentia metadata has a "link" field pointing to the .pb file
  const pbUrl: string = meta.link;
  if (!pbUrl || !pbUrl.endsWith('.pb')) {
    throw new Error(`[modelCache] No .pb link found in Essentia metadata for ${metaName}`);
  }

  console.log(`[modelCache] Downloading model: ${path.basename(pbUrl)} (~${Math.round(3.2)}MB)...`);
  const pbCachePath = path.join(CACHE_DIR, path.basename(pbUrl));
  let pbBuffer: Buffer;
  if (fs.existsSync(pbCachePath)) {
    pbBuffer = fs.readFileSync(pbCachePath);
  } else {
    pbBuffer = await downloadBinary(pbUrl, pbCachePath);
  }

  console.log(`[modelCache] Converting ${metaName} to TF.js format...`);
  await convertFrozenGraph(pbBuffer, outDir);
  console.log(`[modelCache] Converted ${metaName}`);

  return outDir;
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Returns a TF.js IOHandler that reads the model for the given Essentia metadata JSON URL from disk.
 * On first call, downloads the .pb and converts to TF.js format.
 */
export async function getCachedModelHandler(essentiaMetaUrl: string): Promise<{ load: () => Promise<any> }> {
  fs.mkdirSync(CONVERTED_DIR, { recursive: true });
  const dir = await downloadAndConvertModel(essentiaMetaUrl);
  return {
    load: async () => {
      const { weightsManifest, ...model } = JSON.parse(await fs.promises.readFile(path.join(dir, 'model.json'), 'utf8'));
      const files: string[] = weightsManifest.flatMap((group: any) => group.paths);
      const weights = Buffer.concat(await Promise.all(files.map(file => fs.promises.readFile(path.join(dir, file)))));
      return {
        ...model,
        weightSpecs: weightsManifest.flatMap((group: any) => group.weights),
        weightData: weights.buffer.slice(weights.byteOffset, weights.byteOffset + weights.byteLength),
      };
    },
  };
}

/**
 * Pre-warm: convert all provided Essentia metadata URLs in parallel.
 * Call at application startup to avoid first-request latency.
 */
export async function prewarmModels(essentiaMetaUrls: string[]): Promise<void> {
  fs.mkdirSync(CONVERTED_DIR, { recursive: true });
  await Promise.all(essentiaMetaUrls.map(url => downloadAndConvertModel(url)));
}
