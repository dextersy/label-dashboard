// Bundles the Lambda with the WASM files and mood models it needs into dist/.
// Everything is WASM or JavaScript, so the zip is small and can be built on any OS.
import { build } from 'esbuild';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const root = import.meta.dirname ?? path.dirname(new URL(import.meta.url).pathname);
const dist = path.join(root, 'dist');
const cache = path.join(root, 'model-cache');
const require = createRequire(import.meta.url);

const MOODS = ['happy', 'sad', 'aggressive', 'relaxed', 'party'];

async function download(url) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (err) {
      if (attempt === 3) throw new Error(`Could not download ${url}: ${err.cause?.message ?? err.message}`);
      await new Promise(resolve => setTimeout(resolve, attempt * 3000));
    }
  }
}

/** Converts the models with the API's own converter, so that both give the same scores. */
async function prepareModels() {
  const converterPath = path.join(cache, 'converter.cjs');
  await build({
    entryPoints: [path.join(root, '../../label-dashboard-api/src/utils/convertEssentiaModel.ts')],
    outfile: converterPath,
    bundle: true,
    platform: 'node',
    nodePaths: [path.join(root, 'node_modules')], // the API's packages may not be installed
  });
  const { convertFrozenGraph } = require(converterPath);

  for (const mood of MOODS) {
    const outDir = path.join(cache, mood);
    if (!existsSync(path.join(outDir, 'model.json'))) {
      const meta = JSON.parse(await download(`https://essentia.upf.edu/models/classifiers/mood_${mood}/mood_${mood}-musicnn-msd-2.json`));
      await mkdir(outDir, { recursive: true });
      await convertFrozenGraph(await download(meta.link), outDir); // writes model.json last
    }
    await cp(outDir, path.join(dist, 'models', mood), { recursive: true });
  }
}

await rm(dist, { recursive: true, force: true });
await mkdir(cache, { recursive: true });
await build({
  entryPoints: [path.join(root, 'src/index.ts'), path.join(root, 'src/local-test.ts')],
  outdir: dist,
  bundle: true,
  platform: 'node',
  target: 'node20',
  logLevel: 'warning',
});
const wasmDir = path.dirname(require.resolve('@tensorflow/tfjs-backend-wasm/dist/tfjs-backend-wasm.wasm'));
for (const file of ['tfjs-backend-wasm.wasm', 'tfjs-backend-wasm-simd.wasm']) {
  await writeFile(path.join(dist, file), await readFile(path.join(wasmDir, file)));
}
await prepareModels();
console.log('Built dist/');
