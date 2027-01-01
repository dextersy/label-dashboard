import { Request, Response, NextFunction, RequestHandler } from 'express';
import { freeTempBytes, removeTempFile } from '../utils/uploadTemp';

const MAX_ACTIVE = Math.max(1, parseInt(process.env.MAX_MASTER_UPLOADS || '', 10) || 2);
const RETRY_AFTER_SECONDS = 10;
// Room for every allowed upload (WAV + MP3 copy), plus some for the rest of the server
const MIN_FREE_BYTES = MAX_ACTIVE * 150 * 1024 * 1024 + 200 * 1024 * 1024;

// Slower uploads are dropped, so that they can't hold a slot
const STALL_CHECK_MS = 30_000;
const MIN_BYTES_PER_CHECK = 10 * 1024 * (STALL_CHECK_MS / 1000); // 10 KB per second

// The labels with an active upload. One each, so that a single label can't take every slot.
const activeBrands = new Set<number>();

function isBusy(brandId: number): boolean {
  return activeBrands.size >= MAX_ACTIVE || activeBrands.has(brandId);
}

interface AuthRequest extends Request {
  user?: any;
}

/** Answers 507 when the disk is too full to accept a large upload. Goes before multer with tempDiskStorage. */
export const requireFreeTempSpace = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (await freeTempBytes() >= MIN_FREE_BYTES) return next();
    console.error('[masterUploads] Not enough free disk space to accept an upload');
    req.resume();
    res.status(507).json({ error: 'The server is low on disk space. Please try again later.' });
  } catch (err) {
    next(err);
  }
};

/** Closes the connection if the upload is too slow. Returns a function that stops watching it. */
function dropIfStalled(req: Request): () => void {
  let received = req.socket.bytesRead;
  const timer = setInterval(() => {
    if (req.complete) return clearInterval(timer);
    if (req.socket.bytesRead - received < MIN_BYTES_PER_CHECK) {
      console.warn('[masterUploads] Dropped a stalled upload');
      clearInterval(timer);
      req.destroy(new Error('Upload stalled'));
    }
    received = req.socket.bytesRead;
  }, STALL_CHECK_MS);
  return () => clearInterval(timer);
}

function sendBusy(req: Request, res: Response) {
  // Discard the file, so that the proxy in front can finish sending it and pass on this response
  req.resume();
  res.setHeader('Retry-After', String(RETRY_AFTER_SECONDS));
  res.status(409).json({ error: 'UPLOADS_BUSY' });
}

/**
 * Answers 409 UPLOADS_BUSY when no more masters can be accepted. The dashboard then waits and retries.
 * Not 503 or 429: the dashboard shows those as a lost connection or an error.
 */
export const rejectWhenMasterUploadsBusy = (req: AuthRequest, res: Response, next: NextFunction) => {
  if (isBusy(req.user.brand_id)) return sendBusy(req, res);
  next();
};

/**
 * Runs `receive` (multer with tempDiskStorage) and then `handle`, for at most MAX_ACTIVE requests at
 * a time and one per label. Use after requireFreeTempSpace. The slot is held until `handle` has finished, even if the client disconnects before that,
 * and the received file is deleted afterwards.
 */
export function withMasterUploadSlot(
  receive: RequestHandler,
  handle: (req: any, res: Response) => Promise<unknown>
): RequestHandler {
  return async (req: AuthRequest, res, next) => {
    const brandId = req.user.brand_id;
    if (isBusy(brandId)) return sendBusy(req, res);
    activeBrands.add(brandId);
    const stopWatching = dropIfStalled(req);
    try {
      await new Promise<void>((resolve, reject) => {
        receive(req, res, (err?: any) => (err ? reject(err) : resolve()));
      });
      stopWatching();
      await handle(req, res);
    } catch (err) {
      next(err);
    } finally {
      stopWatching();
      activeBrands.delete(brandId);
      await removeTempFile(req.file?.path);
    }
  };
}
