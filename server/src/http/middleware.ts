import type { NextFunction, Request, RequestHandler, Response } from 'express';

import type { AppContext } from '../context.js';
import { AppError, forbidden, isAppError, unauthorized } from '../core/errors.js';
import { can, permissionsFor } from '../core/permissions.js';
import { hashToken } from '../db/index.js';
import type { Permission } from '../types.js';

import { readSessionToken } from './session.js';

/** Wraps an async handler so rejections reach the error middleware. */
export function asyncHandler(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<unknown>,
): RequestHandler {
  return (req, res, next) => {
    handler(req, res, next).catch(next);
  };
}

/** Resolves the session cookie into `req.ddc`. Never rejects. */
export function attachUser(ctx: AppContext): RequestHandler {
  return (req, _res, next) => {
    const token = readSessionToken(req);
    if (!token) return next();

    const tokenHash = hashToken(token);
    const session = ctx.db.getSession(tokenHash);
    if (!session) return next();

    req.ddc = {
      tokenHash,
      user: {
        id: session.userId,
        username: session.username,
        displayName: session.displayName,
        avatarUrl: session.avatarUrl,
        role: session.role,
        permissions: permissionsFor(session.role),
      },
    };
    next();
  };
}

export function requireAuth(): RequestHandler {
  return (req, _res, next) => {
    if (!req.ddc) return next(unauthorized());
    next();
  };
}

export function requirePermission(permission: Permission): RequestHandler {
  return (req, _res, next) => {
    if (!req.ddc) return next(unauthorized());
    if (!can(req.ddc.user.role, permission)) {
      return next(
        forbidden(`Your role (${req.ddc.user.role}) cannot perform this action.`),
      );
    }
    next();
  };
}

/**
 * Blocks the normal API until the instance has been claimed and pointed at a
 * guild. The UI uses the 503 + `setupRequired` marker to send the user to the
 * setup screen instead of showing an empty dashboard.
 */
export function requireConfigured(ctx: AppContext): RequestHandler {
  return (_req, res, next) => {
    if (ctx.settings.isConfigured()) return next();
    res.status(503).json({
      error: 'setup_required',
      message: 'This instance has not been configured yet.',
      setupRequired: true,
    });
  };
}

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Cross-origin write protection. The session cookie is SameSite=Lax, which
 * already stops cross-site form posts; this rejects anything that declares a
 * foreign Origin as well. Requests without an Origin header (curl, scripts) are
 * allowed through — browsers always send one on cross-origin writes.
 */
export function originGuard(ctx: AppContext): RequestHandler {
  return (req, _res, next) => {
    if (!MUTATING.has(req.method)) return next();

    const origin = req.get('origin');
    if (!origin) return next();

    const host = req.get('host');
    const allowed = new Set([ctx.config.publicUrl]);
    if (host) {
      allowed.add(`http://${host}`);
      allowed.add(`https://${host}`);
    }

    if (allowed.has(origin.replace(/\/+$/, ''))) return next();

    ctx.log.warn({ origin, path: req.path }, 'rejected cross-origin write');
    next(forbidden('Cross-origin request rejected.'));
  };
}

export function requestLogger(ctx: AppContext): RequestHandler {
  return (req, res, next) => {
    const startedAt = process.hrtime.bigint();
    res.on('finish', () => {
      const ms = Number(process.hrtime.bigint() - startedAt) / 1e6;
      // Health checks every few seconds would drown the log at info level.
      const level = req.path === '/api/health' ? 'trace' : res.statusCode >= 500 ? 'error' : 'debug';
      ctx.log[level](
        {
          method: req.method,
          path: req.path,
          status: res.statusCode,
          ms: Math.round(ms),
          user: req.ddc?.user.id,
        },
        'request',
      );
    });
    next();
  };
}

/** Terminal error handler: logs the cause, returns only safe text. */
export function errorHandler(ctx: AppContext) {
  return (error: unknown, req: Request, res: Response, _next: NextFunction): void => {
    if (res.headersSent) return;

    if (isAppError(error)) {
      if (error.status >= 500) {
        ctx.log.error({ err: error, path: req.path, detail: error.detail }, 'request failed');
      } else {
        ctx.log.debug({ path: req.path, code: error.code, detail: error.detail }, 'request refused');
      }

      if (error.status === 429) {
        const seconds = Number(/retry_after=(\d+)/.exec(error.detail ?? '')?.[1] ?? 60);
        res.setHeader('Retry-After', String(seconds));
      }

      // Include `detail` for 4xx only. Those are messages we authored about the
      // caller's own input (e.g. which setting failed validation); 5xx details
      // can carry upstream internals and stay in the logs.
      res.status(error.status).json({
        error: error.code,
        message: error.message,
        ...(error.status < 500 && error.detail ? { detail: error.detail } : {}),
      });
      return;
    }

    ctx.log.error({ err: error, path: req.path }, 'unhandled error');
    res.status(500).json({
      error: 'internal_error',
      message: 'Something went wrong. Check the server logs for details.',
    });
  };
}

export { AppError };
