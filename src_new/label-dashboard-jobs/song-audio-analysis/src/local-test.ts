/**
 * npm run test:local -- song.mp3    scores a local file, without S3 or the API
 * npm run test:local -- --run [n]   runs the whole job for all songs, or the n newest, and saves the results (needs .env)
 */
import * as fs from 'fs';
import { config } from 'dotenv';

config({ quiet: true } as any);

async function main() {
  const [first, count] = process.argv.slice(2);
  if (!first) throw new Error('Pass an MP3 file, or --run');
  const { analyseMp3, handler } = await import('./index');
  if (first !== '--run') return console.log(JSON.stringify(await analyseMp3(fs.readFileSync(first)), null, 2));
  const limit = count === undefined ? undefined : Number(count);
  if (limit !== undefined && !(Number.isInteger(limit) && limit > 0)) throw new Error(`Not a number of songs: ${count}`);
  await handler({ limit });
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
