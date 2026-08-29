import { Router } from 'express';

import type { AppContext } from '../../context.js';

/**
 * Unauthenticated liveness endpoint — also what the container HEALTHCHECK hits.
 * Deliberately leaks nothing beyond "am I up and configured".
 */
export function healthRoutes(ctx: AppContext): Router {
  const router = Router();

  router.get('/health', (_req, res) => {
    res.json({
      ok: true,
      configured: ctx.settings.isConfigured(),
      bot: ctx.bot?.isReady() ?? false,
      uptimeSeconds: Math.round(process.uptime()),
    });
  });

  return router;
}
