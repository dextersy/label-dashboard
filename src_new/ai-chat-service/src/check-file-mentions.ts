/**
 * Checks that the installed Claude CLI doesn't add files mentioned as "@/path" to a prompt (see claudeEnv()).
 * Run it after installing or updating the CLI. It uses a harmless test file and two short Claude replies.
 */
import dotenv from 'dotenv';
dotenv.config();

import { randomInt } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { claudeEnv, lookupArgs, spawnClaude, withoutFileMentions } from './claude-cli';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'file-mention-check-'));
const file = path.join(dir, 'note.txt');
const number = String(randomInt(10000000, 99999999));
fs.writeFileSync(file, `The lyric sheet has ${number} words.\n`);
const prompt = `How many words does the attached lyric sheet have? Reply with the number, or "no file". @${file}`;

function ask(text: string, env: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve, reject) => {
    const args = ['-p', '--output-format', 'json', '--model', 'haiku', ...lookupArgs('press'), '--max-turns', '3',
      '--no-session-persistence', '--system-prompt', 'Answer briefly.'];
    const proc = spawnClaude(args, env, dir);
    let stdout = '';
    proc.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    proc.stdin.on('error', () => {});
    proc.on('error', reject);
    proc.on('close', () => {
      try {
        const output = JSON.parse(stdout);
        if (output.is_error || typeof output.result !== 'string') throw new Error(output.result || output.subtype);
        resolve(output.result);
      } catch (err: any) {
        reject(new Error(`Claude CLI failed: ${err.message}`));
      }
    });
    proc.stdin.end(text);
  });
}

async function main(): Promise<void> {
  const env = claudeEnv('http://127.0.0.1:9', '');
  const plainEnv = { ...env };
  delete plainEnv.CLAUDE_CODE_DISABLE_ATTACHMENTS;
  delete plainEnv.CLAUDE_CODE_DISABLE_FILE_MENTIONS;

  // Each layer on its own, so that one can't hide a problem with the other
  const results = {
    'CLI setting': await ask(prompt, env),
    'Prompt clean-up': await ask(withoutFileMentions(prompt), plainEnv),
  };
  for (const [name, reply] of Object.entries(results)) {
    const leaked = reply.replace(/\D/g, '').includes(number);
    console.log(`${leaked ? 'FAILED' : 'ok'}: ${name}`);
    if (leaked) process.exitCode = 1;
  }
  if (process.exitCode) console.error('The CLI reads files mentioned in a prompt. Do not run the service with this version.');
}

main()
  .catch(err => { console.error(err.message); process.exitCode = 1; })
  .finally(() => fs.rmSync(dir, { recursive: true, force: true }));
