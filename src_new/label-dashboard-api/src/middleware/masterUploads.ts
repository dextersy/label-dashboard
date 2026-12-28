import { Request, Response, NextFunction, RequestHandler } from 'express';
import { freeTempBytes, removeTempFile } from '../utils/uploadTemp';

const MAX_ACTIVE = Math.max(1, parseInt(process.env.MAX_MASTER_UPLOADS || '', 10) || 2);
const RETRY_AFTER_SECONDS = 10;
// Room for every allowed upload (WAV + MP3 copy), plus some for the rest of the server
const MIN_FREE_BYTES = MAX_ACTIVE * 150 * 1024 * 1024 + 200 * 1024 * 1024;

let active = 0;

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
export const rejectWhenMasterUploadsBusy = (req: Request, res: Response, next: NextFunction) => {
  if (active >= MAX_ACTIVE) return sendBusy(req, res);
  next();
};

/**
 * Runs `receive` (multer with tempDiskStorage) and then `handle`, for at most MAX_ACTIVE requests at
 * a time. The slot is held until `handle` has finished, even if the client disconnects before that,
 * and the received file is deleted afterwards.
 */
export function withMasterUploadSlot(
  receive: RequestHandler,
  handle: (req: any, res: Response) => Promise<unknown>
): RequestHandler {
  return async (req, res, next) => {
    if (active >= MAX_ACTIVE) return sendBusy(req, res);
    active++;
    try {
      if (await freeTempBytes() < MIN_FREE_BYTES) {
        console.error('[masterUploads] Not enough free disk space to accept a master');
        req.resume();
        res.status(507).json({ error: 'The server is low on disk space. Please try again later.' });
        return;
      }
      await new Promise<void>((resolve, reject) => {
        receive(req, res, (err?: any) => (err ? reject(err) : resolve()));
      });
      await handle(req, res);
    } catch (err) {
      next(err);
    } finally {
      active--;
      await removeTempFile(req.file?.path);
    }
  };
}
