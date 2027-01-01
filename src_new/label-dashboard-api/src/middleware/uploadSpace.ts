import { Request, Response, NextFunction } from 'express';
import { checkStorageLimitForBrand } from '../services/subscriptionService';

interface AuthRequest extends Request {
  user?: any;
}

/**
 * Lets the dashboard ask an upload endpoint whether a file fits before sending it: the same method
 * and URL with ?check_size=<bytes> and no file. Answers 204 or the usual 402, never the usage itself.
 * Goes before multer. The endpoint still checks the real file, so skipping this gains nothing.
 */
export const answerUploadSpaceCheck = async (req: AuthRequest, res: Response, next: NextFunction) => {
  const size = req.query.check_size;
  if (size === undefined) return next();

  try {
    if (typeof size !== 'string' || !/^\d{1,15}$/.test(size)) {
      return res.status(400).json({ error: 'Invalid file size' });
    }
    const { allowed } = await checkStorageLimitForBrand(req.user.brand_id, parseInt(size, 10));
    if (!allowed) return res.status(402).json({ error: 'LIMIT_REACHED', limit_type: 'storage' });
    res.status(204).end();
  } catch (error) {
    console.error('Upload space check error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};
