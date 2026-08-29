import { existsSync } from 'node:fs';
import { join } from 'node:path';

import cookieParser from 'cookie-parser';
import express, { type Express } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import helmet from 'helmet';

import type { AppContext } from '../context.js';

import {
  attachUser,
  errorHandler,
  originGuard,
  requestLogger,
  requireAuth,
} from './middleware.js';
import { auditRoutes } from './routes/audit.js';
import { authRoutes } from './routes/auth.js';
import { containerRoutes } from './routes/containers.js';
import { discordRoutes } from './routes/discord.js';
import { healthRoutes } from './routes/health.js';
import { settingsRoutes } from './routes/settings.js';

export function createApp(ctx: AppContext): Express {
  const app = express();

  // Behind a reverse proxy, trust exactly one hop so req.ip is the real client
  // (which is what the rate limiters key on).
  app.set('trust proxy', ctx.config.TRUST_PROXY ? 1 : false);
  app.disable('x-powered-by');

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          // React sets style attributes; Vite emits a real stylesheet.
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:', 'https://cdn.discordapp.com'],
          connectSrc: ["'self'"],
          formAction: ["'self'", 'https://discord.com'],
          frameAncestors: ["'none'"],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
        },
      },
      // We redirect to discord.com for OAuth; the default would break that.
      crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
      // Only meaningful over https, and harmful to send on plain-http LAN setups.
      hsts: ctx.config.publicUrl.startsWith('https://'),
    }),
  );

  app.use(express.json({ limit: '64kb' }));
  app.use(cookieParser(ctx.config.SESSION_SECRET));
  app.use(attachUser(ctx));
  app.use(requestLogger(ctx));
  app.use(originGuard(ctx));

  // Health is mounted before the limiter so container health checks and
  // uptime monitors can never be throttled.
  app.use('/api', healthRoutes(ctx));

  // Sign-in is the most attackable surface, so it gets its own tighter budget.
  app.use(
    ['/api/auth', '/api/setup'],
    rateLimit({
      windowMs: 5 * 60 * 1000,
      limit: 30,
      standardHeaders: true,
      legacyHeaders: false,
      message: { error: 'rate_limited', message: 'Too many sign-in attempts. Wait a few minutes.' },
    }),
  );

  app.use(
    '/api',
    rateLimit({
      windowMs: 60 * 1000,
      limit: 300,
      standardHeaders: true,
      legacyHeaders: false,
      // The dashboard polls; key on the session so one busy tab can't starve
      // another user behind the same NAT. `ipKeyGenerator` normalises IPv6 to a
      // /56 subnet, so a client cannot rotate addresses to reset its budget.
      keyGenerator: (req) => req.ddc?.user.id ?? ipKeyGenerator(req.ip ?? 'unknown'),
      message: { error: 'rate_limited', message: 'Too many requests. Slow down.' },
    }),
  );

  app.use('/api', authRoutes(ctx));

  // Everything past this point needs a session.
  app.use('/api', requireAuth(), containerRoutes(ctx));
  app.use('/api', requireAuth(), settingsRoutes(ctx));
  app.use('/api', requireAuth(), discordRoutes(ctx));
  app.use('/api', requireAuth(), auditRoutes(ctx));

  // Unknown API paths. Note this sits *after* the authenticated routers, so an
  // anonymous request to a non-existent endpoint gets 401 rather than 404 —
  // deliberate, since it stops an unauthenticated client from enumerating which
  // endpoints exist. Signed-in callers get a proper JSON 404.
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'not_found', message: 'No such endpoint.' });
  });

  mountWebApp(app, ctx);

  app.use(errorHandler(ctx));

  return app;
}

/**
 * Serves the built single-page app. Hashed assets are immutable and cached hard;
 * index.html is never cached so a redeploy is picked up immediately.
 */
function mountWebApp(app: Express, ctx: AppContext): void {
  const dist = ctx.config.webDistDir;
  const indexHtml = join(dist, 'index.html');

  if (!existsSync(indexHtml)) {
    ctx.log.warn(
      { dist },
      'web UI build not found — API only. Run `npm run build -w web`, or set WEB_DIST_DIR.',
    );
    return;
  }

  app.use(
    express.static(dist, {
      index: false,
      setHeaders: (res, filePath) => {
        if (filePath.includes('/assets/')) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
      },
    }),
  );

  // SPA fallback as a plain middleware: Express 5's router no longer accepts a
  // bare '*' path pattern.
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(indexHtml);
  });
}
