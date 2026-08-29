import { Router } from 'express';
import { z } from 'zod';

import type { AppContext } from '../../context.js';
import { badRequest } from '../../core/errors.js';
import { can } from '../../core/permissions.js';
import type { ContainerAction } from '../../types.js';
import { asyncHandler, requirePermission } from '../middleware.js';

const NameParam = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/, 'not a valid container name');

const ActionParam = z.enum(['start', 'stop', 'restart']);

const LogsQuery = z.object({
  lines: z.coerce.number().int().min(1).max(5000).default(100),
});

export function containerRoutes(ctx: AppContext): Router {
  const router = Router();

  /**
   * Admins see every container (they need the full list to choose what to
   * manage). Operators and viewers only ever see the managed allowlist.
   */
  router.get(
    '/containers',
    requirePermission('view'),
    asyncHandler(async (req, res) => {
      const all = await ctx.docker.list();
      const isAdmin = can(req.ddc!.user.role, 'manage');
      const visible = isAdmin ? all : all.filter((container) => container.managed);

      res.json({
        containers: visible,
        // Handy for the UI to explain why a list looks short.
        totalDiscovered: all.length,
        managedCount: all.filter((container) => container.managed).length,
      });
    }),
  );

  router.post(
    '/containers/:name/actions/:action',
    requirePermission('action'),
    asyncHandler(async (req, res) => {
      const name = NameParam.safeParse(req.params.name);
      const action = ActionParam.safeParse(req.params.action);
      if (!name.success) throw badRequest('Invalid container name.');
      if (!action.success) throw badRequest('Action must be start, stop or restart.');

      const result = await ctx.docker.act(name.data, action.data as ContainerAction, {
        id: req.ddc!.user.id,
        name: req.ddc!.user.username,
        source: 'web',
      });

      // The status embed should reflect the change without waiting for its tick.
      void ctx.bot?.refreshStatusMessage().catch(() => undefined);

      res.json(result);
    }),
  );

  router.get(
    '/containers/:name/logs',
    requirePermission('logs'),
    asyncHandler(async (req, res) => {
      const name = NameParam.safeParse(req.params.name);
      if (!name.success) throw badRequest('Invalid container name.');

      const query = LogsQuery.safeParse(req.query);
      if (!query.success) throw badRequest('lines must be a number between 1 and 5000.');

      const lines = await ctx.docker.logs(name.data, query.data.lines, {
        id: req.ddc!.user.id,
        name: req.ddc!.user.username,
        source: 'web',
      });

      res.json({ container: name.data, lines, maxLines: ctx.settings.get().maxLogLines });
    }),
  );

  return router;
}
