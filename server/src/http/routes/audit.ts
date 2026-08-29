import { Router } from 'express';
import { z } from 'zod';

import type { AppContext } from '../../context.js';
import { badRequest } from '../../core/errors.js';
import { requirePermission } from '../middleware.js';

const AuditQuery = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(100),
  /** Cursor: return entries older than this id. */
  before: z.coerce.number().int().min(1).optional(),
});

export function auditRoutes(ctx: AppContext): Router {
  const router = Router();

  router.get('/audit', requirePermission('manage'), (req, res) => {
    const query = AuditQuery.safeParse(req.query);
    if (!query.success) throw badRequest('limit must be 1-500 and before must be an entry id.');

    const entries = ctx.db.listAudit(query.data.limit, query.data.before);
    res.json({
      entries,
      nextBefore: entries.length === query.data.limit ? entries.at(-1)?.id ?? null : null,
    });
  });

  return router;
}
