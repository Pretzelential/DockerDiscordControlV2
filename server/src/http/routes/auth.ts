import { Router } from 'express';

import type { AppContext } from '../../context.js';
import { badRequest, unauthorized } from '../../core/errors.js';
import { resolveRole } from '../../core/permissions.js';
import { newToken } from '../../db/index.js';
import { buildAuthorizeUrl, completeLogin, type OAuthClient } from '../../discord/oauth.js';
import type { Role } from '../../types.js';
import { asyncHandler } from '../middleware.js';
import { clearSession, issueSession, setOAuthState, takeOAuthState } from '../session.js';

/** Encoded into the signed state cookie so one callback serves both flows. */
interface OAuthState {
  nonce: string;
  mode: 'login' | 'setup';
  setupToken?: string;
}

function oauthClient(ctx: AppContext): OAuthClient {
  return {
    clientId: ctx.config.DISCORD_CLIENT_ID,
    clientSecret: ctx.config.DISCORD_CLIENT_SECRET,
    redirectUri: ctx.config.oauthRedirectUri,
  };
}

function parseState(raw: string | null): OAuthState | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as OAuthState;
    if (typeof value.nonce !== 'string') return null;
    if (value.mode !== 'login' && value.mode !== 'setup') return null;
    return value;
  } catch {
    return null;
  }
}

export function authRoutes(ctx: AppContext): Router {
  const router = Router();

  /** Kick off a normal sign-in. */
  router.get('/auth/login', (_req, res) => {
    const state: OAuthState = { nonce: newToken(16), mode: 'login' };
    setOAuthState(ctx, res, JSON.stringify(state));
    res.redirect(buildAuthorizeUrl(oauthClient(ctx), state.nonce));
  });

  /**
   * First-run claim. The token comes from the link printed to the container
   * logs; it is only *reserved* here and consumed after Discord confirms who
   * the user is, so a failed login doesn't burn the link.
   */
  router.get(
    '/setup/claim',
    asyncHandler(async (req, res) => {
      const token = typeof req.query.token === 'string' ? req.query.token : '';

      if (ctx.settings.get().ownerUserId !== null) {
        throw badRequest('This instance has already been claimed.');
      }
      if (!token || !ctx.db.isSetupTokenUsable(token)) {
        throw badRequest(
          'That setup link is not valid. Restart the container to generate a new one, ' +
            'then run: docker compose logs ddc',
        );
      }

      const state: OAuthState = { nonce: newToken(16), mode: 'setup', setupToken: token };
      setOAuthState(ctx, res, JSON.stringify(state));
      res.redirect(buildAuthorizeUrl(oauthClient(ctx), state.nonce));
    }),
  );

  router.get(
    '/auth/callback',
    asyncHandler(async (req, res) => {
      const code = typeof req.query.code === 'string' ? req.query.code : '';
      const returnedNonce = typeof req.query.state === 'string' ? req.query.state : '';

      const state = parseState(takeOAuthState(req, res));
      if (!code || !state || state.nonce !== returnedNonce) {
        // Mismatched state means a stale tab or a forged callback; start over.
        res.redirect('/login?error=state');
        return;
      }

      const identity = await completeLogin(oauthClient(ctx), code);

      if (state.mode === 'setup') {
        if (!state.setupToken || !ctx.db.consumeSetupToken(state.setupToken)) {
          ctx.db.audit({
            actorId: identity.id,
            actorName: identity.username,
            source: 'web',
            action: 'setup.claim',
            ok: false,
            detail: 'setup token already used or expired',
          });
          res.redirect('/login?error=setup_token');
          return;
        }

        ctx.settings.updateInternal({ ownerUserId: identity.id }, identity.id);
        ctx.db.invalidateSetupTokens();
        // Nothing from before the claim should stay signed in.
        ctx.db.deleteAllSessions();
        issueSession(ctx, res, identity, 'admin');

        ctx.db.audit({
          actorId: identity.id,
          actorName: identity.username,
          source: 'web',
          action: 'setup.claim',
          ok: true,
          detail: 'instance owner set',
        });
        ctx.log.warn(
          { user: identity.username, id: identity.id },
          'instance claimed — this account is now the owner',
        );

        res.redirect('/setup');
        return;
      }

      const role = await resolveLoginRole(ctx, identity.id);
      if (!role) {
        ctx.db.audit({
          actorId: identity.id,
          actorName: identity.username,
          source: 'web',
          action: 'auth.login',
          ok: false,
          detail: 'no mapped role in the configured guild',
        });
        res.redirect('/login?error=no_access');
        return;
      }

      issueSession(ctx, res, identity, role);
      ctx.db.audit({
        actorId: identity.id,
        actorName: identity.username,
        source: 'web',
        action: 'auth.login',
        ok: true,
        detail: `role=${role}`,
      });
      res.redirect('/');
    }),
  );

  router.post('/auth/logout', (req, res) => {
    if (req.ddc) {
      ctx.db.audit({
        actorId: req.ddc.user.id,
        actorName: req.ddc.user.username,
        source: 'web',
        action: 'auth.logout',
        ok: true,
      });
    }
    clearSession(ctx, req, res);
    res.json({ ok: true });
  });

  router.get('/me', (req, res) => {
    if (!req.ddc) throw unauthorized();
    res.json({
      user: req.ddc.user,
      configured: ctx.settings.isConfigured(),
      isOwner: ctx.settings.get().ownerUserId === req.ddc.user.id,
    });
  });

  return router;
}

/**
 * The owner is always an admin so a bad role mapping can never lock everyone out
 * of the UI that fixes role mappings. Everyone else must hold a mapped role in
 * the configured guild.
 */
async function resolveLoginRole(ctx: AppContext, userId: string): Promise<Role | null> {
  const settings = ctx.settings.get();
  if (settings.ownerUserId === userId) return 'admin';
  if (!settings.guildId) return null;

  const member = await ctx.discord.getGuildMember(settings.guildId, userId);
  if (!member) return null;

  return resolveRole(userId, member.roleIds, settings);
}
