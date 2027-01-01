import { Request, Response } from 'express';
import { Op } from 'sequelize';
import { Brand, SecurityLog, User } from '../models';

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

const MAX_EXPORT = 2500;

/** The entries that match the request's filters, latest first. */
function buildQuery(req: Request) {
  const user = text(req.query.user);
  const brand = text(req.query.brand);

  const where: any = {};
  if (text(req.query.category)) where.category = text(req.query.category);
  for (const field of ['action', 'ip', 'path']) {
    if (text(req.query[field])) where[field] = { [Op.iLike]: `%${text(req.query[field])}%` };
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(text(req.query.logged_at))) {
    const start = new Date(`${text(req.query.logged_at)}T00:00:00+08:00`);
    if (!isNaN(start.getTime())) where.logged_at = { [Op.gte]: start, [Op.lt]: new Date(start.getTime() + 24 * 60 * 60 * 1000) };
  }
  if (brand) where['$brand.brand_name$'] = { [Op.iLike]: `%${brand}%` };
  if (user) {
    where[Op.or] = ['username', 'email_address', 'first_name', 'last_name']
      .map(field => ({ [`$user.${field}$`]: { [Op.iLike]: `%${user}%` } }));
  }

  return {
    where,
    include: [
      { model: User, as: 'user', attributes: ['id', 'username', 'email_address', 'first_name', 'last_name'], required: false },
      { model: Brand, as: 'brand', attributes: ['id', 'brand_name'], required: false },
    ],
    order: [['logged_at', 'DESC'], ['id', 'DESC']] as [string, string][],
    subQuery: false,
  };
}

const toEntry = (row: any) => ({
  id: row.id,
  logged_at: row.logged_at,
  user_id: row.user_id,
  user: row.user ? row.user.username || row.user.email_address : null,
  brand: row.brand?.brand_name ?? null,
  category: row.category,
  action: row.action,
  path: row.path,
  details: row.details,
  ip: row.ip,
  user_agent: row.user_agent,
});

// GET /security-log (superadmin). All brands.
export const getSecurityLog = async (req: Request, res: Response) => {
  try {
    const page = Math.max(1, parseInt(text(req.query.page), 10) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(text(req.query.limit), 10) || 50));
    const { rows, count } = await SecurityLog.findAndCountAll({ ...buildQuery(req), limit, offset: (page - 1) * limit });

    const totalPages = Math.max(1, Math.ceil(count / limit));
    res.json({
      data: rows.map(toEntry),
      pagination: {
        current_page: page, total_pages: totalPages, total_count: count, per_page: limit,
        has_next: page < totalPages, has_prev: page > 1,
      },
    });
  } catch (error) {
    console.error('Get security log error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// GET /security-log/export (superadmin). The latest entries that match the filters; the dashboard makes the CSV.
export const exportSecurityLog = async (req: Request, res: Response) => {
  try {
    const rows = await SecurityLog.findAll({ ...buildQuery(req), limit: MAX_EXPORT });
    res.json({ data: rows.map(toEntry) });
  } catch (error) {
    console.error('Export security log error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};
