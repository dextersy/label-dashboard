import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import multer from 'multer';

/**
 * Temporary files for large uploads. Large files must never be held in memory: the production
 * server has 512 MB of RAM.
 *
 * Next to model-cache rather than in the OS temp folder, which can be memory-backed (tmpfs).
 */
export const UPLOAD_TMP_DIR = process.env.UPLOAD_TMP_DIR || path.join(__dirname, '../../upload-tmp');

fs.mkdirSync(UPLOAD_TMP_DIR, { recursive: true });

export function newTempPath(ext = ''): string {
  return path.join(UPLOAD_TMP_DIR, `${Date.now()}-${crypto.randomBytes(8).toString('hex')}${ext}`);
}

/** Multer storage for large files: sets `file.path` instead of `file.buffer`. */
export const tempDiskStorage = multer.diskStorage({
  destination: UPLOAD_TMP_DIR,
  // Never use the client's filename on disk
  filename: (_req, _file, cb) => cb(null, path.basename(newTempPath())),
});

export async function removeTempFile(filePath?: string | null): Promise<void> {
  if (!filePath) return;
  await fs.promises.rm(filePath, { force: true }).catch(err =>
    console.warn(`[uploadTemp] Could not delete ${filePath}:`, err?.message ?? err)
  );
}

/** Deletes files left behind by a crash or restart. Call once at startup, before accepting requests. */
export async function clearUploadTemp(): Promise<void> {
  const leftovers = (await fs.promises.readdir(UPLOAD_TMP_DIR)).filter(name => /^\d+-[0-9a-f]{16}(\.\w+)?$/.test(name));
  await Promise.all(leftovers.map(name => removeTempFile(path.join(UPLOAD_TMP_DIR, name))));
  if (leftovers.length > 0) console.log(`[uploadTemp] Removed ${leftovers.length} leftover file(s)`);
}

export async function freeTempBytes(): Promise<number> {
  const stats = await fs.promises.statfs(UPLOAD_TMP_DIR);
  return stats.bavail * stats.bsize;
}
