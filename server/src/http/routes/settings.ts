import { Router } from 'express';
import { z } from 'zod';

import type { AppContext } from '../../context.js';
import { badRequest } from '../../core/errors.js';
import { SettingsPatchSchema, requiresSessionReset } from '../../settings/store.js';
import { asyncHandler, requireConfigured, requirePermission } from '../middleware.js';

const ManagedBody = z.object({
  names: z
    .array(
      z
        .string()
        .min(1)
        .max(255)
        .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/, 'not a valid container name'),
    )
    .max(200),
});

/**
 * Values that come from .env and cannot be changed at runtime. Surfaced so the
 * settings page can show the admin what the deployment looks like — including
 * the exact redirect URI to register with Discord — without them opening a shell.
 */
function environmentSummary(ctx: AppContext) {
  const target = ctx.config.dockerTarget;
  return {
    port: ctx.config.PORT,
    host: ctx.config.HOST,
    publicUrl: ctx.config.publicUrl,
    oauthRedirectUri: ctx.config.oauthRedirectUri,
    dockerHost:
      target.kind === 'socket'
        ? `unix://${target.socketPath}`
        : `${target.protocol}://${target.host}:${target.port}`,
    dockerAccess: target.kind === 'socket' ? 'direct socket' : 'socket-proxy / tcp',
    dataDir: ctx.config.DATA_DIR,
    sessionTtlHours: ctx.config.SESSION_TTL_HOURS,
    trustProxy: ctx.config.TRUST_PROXY,
    nodeEnv: ctx.config.NODE_ENV,
    clientId: ctx.config.DISCORD_CLIENT_ID,
  };
}

export function settingsRoutes(ctx: AppContext): Router {
  const router = Router();

  router.get(
    '/settings',
    requirePermission('manage'),
    asyncHandler(async (req, res) => {
      res.json({
        settings: ctx.settings.get(),
        managed: ctx.db.listManaged(),
        environment: environmentSummary(ctx),
        configured: ctx.settings.isConfigured(),
        isOwner: ctx.settings.get().ownerUserId === req.ddc!.user.id,
        bot: { ready: ctx.bot?.isReady() ?? false, identity: ctx.bot?.identity() ?? null },
      });
    }),
  );

  router.put(
    '/settings',
    requirePermission('manage'),
    asyncHandler(async (req, res) => {
      const patch = SettingsPatchSchema.safeParse(req.body);
      if (!patch.success) {
        throw badRequest(
          'Some settings are invalid.',
          patch.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; '),
        );
      }

      const previous = ctx.settings.get();
      const next = ctx.settings.update(patch.data, req.ddc!.user.id);

      let signedOutOthers = 0;
      if (requiresSessionReset(next, previous)) {
        // Guild or role mapping changed: nobody keeps a session minted under the
        // old rules. The admin making the change stays signed in to finish up.
        signedOutOthers = ctx.db.deleteSessionsExcept(req.ddc!.tokenHash);
        ctx.discord.invalidate();
      }

      // Diff rather than listing the request keys: a schema that quietly widened
      // a patch would otherwise be invisible here, which is exactly how the
      // "saving one setting resets the others" bug stayed hidden.
      const changed = (Object.keys(next) as (keyof typeof next)[]).filter(
        (key) => JSON.stringify(next[key]) !== JSON.stringify(previous[key]),
      );

      ctx.db.audit({
        actorId: req.ddc!.user.id,
        actorName: req.ddc!.user.username,
        source: 'web',
        action: 'settings.update',
        ok: true,
        detail: changed.join(', ') || 'no changes',
      });

      // Slash commands are guild-scoped, so a new guild needs them re-registered.
      if (next.guildId !== previous.guildId && next.guildId !== null) {
        void ctx.bot?.syncCommands().catch((error: unknown) => {
          ctx.log.error({ err: error }, 'command sync after guild change failed');
        });
      }
      void ctx.bot?.refreshStatusMessage().catch(() => undefined);

      res.json({ settings: next, configured: ctx.settings.isConfigured(), signedOutOthers });
    }),
  );

  router.get('/settings/managed', requirePermission('manage'), (_req, res) => {
    res.json({ managed: ctx.db.listManaged() });
  });

  /** Replaces the whole allowlist; the UI sends the full desired set. */
  router.put(
    '/settings/managed',
    requirePermission('manage'),
    asyncHandler(async (req, res) => {
      const body = ManagedBody.safeParse(req.body);
      if (!body.success) throw badRequest('Send { names: string[] } of container names.');

      const discovered = await ctx.docker.list();
      const known = new Set(discovered.map((container) => container.name));
      const selfName = ctx.settings.get().selfContainerName;

      const unknown = body.data.names.filter((name) => !known.has(name));
      if (unknown.length > 0) {
        throw badRequest(`Unknown container(s): ${unknown.join(', ')}`);
      }

      // Belt and braces: the service refuses to act on self anyway, but keeping
      // it off the list means it never even shows as managed.
      const names = body.data.names.filter((name) => {
        const container = discovered.find((entry) => entry.name === name);
        return name !== selfName && !container?.isSelf;
      });

      ctx.db.setManaged(names, req.ddc!.user.id);
      ctx.docker.invalidate();

      ctx.db.audit({
        actorId: req.ddc!.user.id,
        actorName: req.ddc!.user.username,
        source: 'web',
        action: 'settings.managed',
        ok: true,
        detail: `${names.length} container(s)`,
      });

      void ctx.bot?.refreshStatusMessage().catch(() => undefined);

      res.json({ managed: ctx.db.listManaged() });
    }),
  );

  /** "Test connection" button on the settings page. */
  router.post(
    '/settings/docker-test',
    requirePermission('manage'),
    asyncHandler(async (_req, res) => {
      const result = await ctx.docker.ping();
      res.json(result);
    }),
  );

  router.post(
    '/settings/sync-commands',
    requirePermission('manage'),
    asyncHandler(async (req, res) => {
      if (!ctx.bot) throw badRequest('The Discord bot is not running.');
      const count = await ctx.bot.syncCommands();

      ctx.db.audit({
        actorId: req.ddc!.user.id,
        actorName: req.ddc!.user.username,
        source: 'web',
        action: 'bot.syncCommands',
        ok: true,
        detail: `${count} command(s)`,
      });

      res.json({ ok: true, commands: count });
    }),
  );

  router.post(
    '/settings/status-message/refresh',
    requirePermission('manage'),
    requireConfigured(ctx),
    asyncHandler(async (_req, res) => {
      if (!ctx.bot) throw badRequest('The Discord bot is not running.');
      await ctx.bot.refreshStatusMessage();
      res.json({ ok: true });
    }),
  );

  return router;
}
