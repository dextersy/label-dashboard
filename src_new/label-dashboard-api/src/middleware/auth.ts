import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { User, AudienceUser, EventAccess, EventBrandCollaboration } from '../models';

interface AuthRequest extends Request {
  user?: any;
}

export const authenticateToken = async (req: AuthRequest, res: Response, next: NextFunction) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token || token === 'null' || token === 'undefined') {
    return res.status(401).json({ error: 'Access token required' });
  }

  try {
    if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
      throw new Error('JWT_SECRET must be at least 32 characters');
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET) as any;

    // Reject non-user tokens (e.g. scanner tokens) from accessing authenticated routes
    if (decoded.type && decoded.type !== 'user') {
      return res.status(401).json({ error: 'Invalid token' });
    }

    const user = await User.findByPk(decoded.userId);

    if (!user) {
      return res.status(401).json({ error: 'Invalid token' });
    }

    req.user = user;
    // Allow brand_id to be overridden by the JWT (used by admin impersonation to
    // scope the session to a sublabel brand without changing the user record).
    if (decoded.brandId !== undefined && decoded.brandId !== user.brand_id) {
      req.user = { ...user.get({ plain: true }), brand_id: decoded.brandId };
    }
    next();
  } catch (error) {
    return res.status(401).json({ error: 'Invalid token' });
  }
};

export const requireAdmin = (req: AuthRequest, res: Response, next: NextFunction) => {
  if (!req.user || !req.user.is_admin) {
    return res.status(403).json({ error: 'Admin access required' });
  }
  next();
};

export const authenticateAudienceToken = async (req: AuthRequest, res: Response, next: NextFunction) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token || token === 'null' || token === 'undefined') {
    return res.status(401).json({ error: 'Access token required' });
  }

  try {
    if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
      throw new Error('JWT_SECRET must be at least 32 characters');
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET) as any;

    if (decoded.type !== 'audience') {
      return res.status(401).json({ error: 'Invalid token type' });
    }

    const audienceUser = await AudienceUser.findByPk(decoded.audienceUserId);
    if (!audienceUser) {
      return res.status(401).json({ error: 'Invalid token' });
    }

    (req as any).audienceUser = audienceUser;
    next();
  } catch (error) {
    return res.status(401).json({ error: 'Invalid token' });
  }
};

export const requireEventAccess = (minRole: 'viewer' | 'manager') => {
  return async (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.user) return res.status(401).json({ error: 'Authentication required' });

    // Admins always have full access
    if (req.user.is_admin) return next();

    const eventId = parseInt(req.params.id as string, 10);
    if (isNaN(eventId)) return res.status(400).json({ error: 'Invalid event ID' });

    // Check user-level access first
    const userAccess = await EventAccess.findOne({
      where: { event_id: eventId, user_id: req.user.id, status: 'Accepted' },
    });

    if (userAccess) {
      if (minRole === 'manager' && userAccess.role !== 'manager') {
        return res.status(403).json({ error: 'Manager access required for this operation' });
      }
      return next();
    }

    // Fall back to brand-level access
    const brandAccess = await EventBrandCollaboration.findOne({
      where: { event_id: eventId, brand_id: req.user.brand_id, status: 'Accepted' },
    });

    if (!brandAccess) return res.status(403).json({ error: 'No access to this event' });
    if (minRole === 'manager' && brandAccess.role !== 'manager') {
      return res.status(403).json({ error: 'Manager access required for this operation' });
    }

    next();
  };
};

const isSuperAdmin = (user: any): boolean => {
  const adminEmail = process.env.ADMIN_EMAIL;
  if (!adminEmail || !user) return false;

  // Use timing-safe comparison to prevent email enumeration via timing attacks
  const userEmail = user.email_address || '';
  const adminBuf = Buffer.from(adminEmail.toLowerCase());
  const userBuf = Buffer.from(userEmail.toLowerCase().padEnd(adminEmail.length, '\0').slice(0, adminEmail.length));
  const lengthMatch = adminEmail.length === userEmail.length;
  const contentMatch = crypto.timingSafeEqual(adminBuf, userBuf);

  return lengthMatch && contentMatch;
};

export const requireSuperAdmin = (req: AuthRequest, res: Response, next: NextFunction) => {
  if (!isSuperAdmin(req.user)) {
    return res.status(403).json({ error: 'Superadmin access required' });
  }
  next();
};

/** Requires :brandId to be the brand the caller is signed in to. Superadmins may use any brand. */
export const requireOwnBrand = (req: AuthRequest, res: Response, next: NextFunction) => {
  const brandId = parseInt(req.params.brandId as string, 10);
  if (req.user?.brand_id !== brandId && !isSuperAdmin(req.user)) {
    return res.status(403).json({ error: 'Access denied: You can only access data for your own brand' });
  }
  next();
};