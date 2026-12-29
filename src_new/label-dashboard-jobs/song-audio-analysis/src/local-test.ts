/**
 * npm run test:local -- song.mp3            analyses a local file, without S3 or the API
 * npm run test:local -- <bucket> "<key>"    runs the whole job and saves the results (needs .env)
 */
import * as fs from 'fs';
import { config } from 'dotenv';

config({ quiet: true } as any);

async function main() {
  const [first, key] = process.argv.slice(2);
  if (!first) throw new Error('Pass an MP3 file, or a bucket and key');
  const { analyseMp3, handler } = await import('./index');
  if (key) return handler({ bucket: first, key });
  console.log(JSON.stringify(await analyseMp3(fs.readFileSync(first)), null, 2));
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
