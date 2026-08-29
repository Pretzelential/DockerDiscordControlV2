import type { Request, Response } from 'express';

import type { AppContext } from '../context.js';
import { permissionsFor } from '../core/permissions.js';
import { hashToken, newToken } from '../db/index.js';
import type { DiscordIdentity } from '../discord/oauth.js';
import type { Role, SessionUser } from '../types.js';

export const SESSION_COOKIE = 'ddc_session';
export const OAUTH_STATE_COOKIE = 'ddc_oauth_state';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** Populated by `attachUser` when a valid session cookie is present. */
      ddc?: { user: SessionUser; tokenHash: string };
    }
  }
}

function cookieOptions(ctx: AppContext, maxAgeMs: number) {
  return {
    httpOnly: true,
    // Only mark Secure when we're actually served over https, otherwise the
    // cookie would be dropped on a plain-http LAN deployment.
    secure: ctx.config.publicUrl.startsWith('https://'),
    // Lax (not Strict) so the cookie survives the redirect back from Discord,
    // while still not being sent on cross-site POSTs.
    sameSite: 'lax' as const,
    signed: true,
    path: '/',
    maxAge: maxAgeMs,
  };
}

export function issueSession(
  ctx: AppContext,
  res: Response,
  identity: DiscordIdentity,
  role: Role,
): SessionUser {
  const token = newToken();
  const now = Date.now();

  ctx.db.createSession({
    tokenHash: hashToken(token),
    userId: identity.id,
    username: identity.username,
    displayName: identity.displayName,
    avatarUrl: identity.avatarUrl,
    role,
    createdAt: now,
    expiresAt: now + ctx.config.sessionTtlMs,
  });

  res.cookie(SESSION_COOKIE, token, cookieOptions(ctx, ctx.config.sessionTtlMs));

  return {
    id: identity.id,
    username: identity.username,
    displayName: identity.displayName,
    avatarUrl: identity.avatarUrl,
    role,
    permissions: permissionsFor(role),
  };
}

export function clearSession(ctx: AppContext, req: Request, res: Response): void {
  const token = readSessionToken(req);
  if (token) ctx.db.deleteSession(hashToken(token));
  res.clearCookie(SESSION_COOKIE, { path: '/' });
}

export function readSessionToken(req: Request): string | null {
  const value = (req.signedCookies as Record<string, unknown> | undefined)?.[SESSION_COOKIE];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

export function setOAuthState(ctx: AppContext, res: Response, state: string): void {
  // 10 minutes is plenty to complete a Discord round trip.
  res.cookie(OAUTH_STATE_COOKIE, state, cookieOptions(ctx, 10 * 60 * 1000));
}

export function takeOAuthState(req: Request, res: Response): string | null {
  const value = (req.signedCookies as Record<string, unknown> | undefined)?.[OAUTH_STATE_COOKIE];
  res.clearCookie(OAUTH_STATE_COOKIE, { path: '/' });
  return typeof value === 'string' && value.length > 0 ? value : null;
}

export { newToken };
