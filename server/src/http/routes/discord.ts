import { Router } from 'express';
import { z } from 'zod';

import type { AppContext } from '../../context.js';
import { badRequest } from '../../core/errors.js';
import { asyncHandler, requirePermission } from '../middleware.js';

const GuildQuery = z.object({
  guildId: z.string().regex(/^\d{17,20}$/).optional(),
});

/**
 * Read-only lookups that let the settings page offer real dropdowns for guild,
 * channels and roles instead of asking an admin to paste snowflake ids.
 */
export function discordRoutes(ctx: AppContext): Router {
  const router = Router();

  /** Only guilds the bot has actually been invited to are selectable. */
  router.get(
    '/discord/guilds',
    requirePermission('manage'),
    asyncHandler(async (_req, res) => {
      res.json({ guilds: await ctx.discord.listBotGuilds() });
    }),
  );

  /** Falls back to the configured guild so the UI can omit the parameter. */
  function resolveGuildId(raw: unknown): string {
    const query = GuildQuery.safeParse(raw);
    const requested = query.success ? query.data.guildId : undefined;
    const guildId = requested ?? ctx.settings.get().guildId;

    if (!guildId) {
      throw badRequest('Select a Discord server first — no guild is configured yet.');
    }
    return guildId;
  }

  router.get(
    '/discord/channels',
    requirePermission('manage'),
    asyncHandler(async (req, res) => {
      const guildId = resolveGuildId(req.query);
      res.json({ guildId, channels: await ctx.discord.listTextChannels(guildId) });
    }),
  );

  router.get(
    '/discord/roles',
    requirePermission('manage'),
    asyncHandler(async (req, res) => {
      const guildId = resolveGuildId(req.query);
      res.json({ guildId, roles: await ctx.discord.listRoles(guildId) });
    }),
  );

  router.get('/discord/bot', requirePermission('manage'), (_req, res) => {
    res.json({
      ready: ctx.bot?.isReady() ?? false,
      identity: ctx.bot?.identity() ?? null,
      inviteUrl:
        `https://discord.com/oauth2/authorize?client_id=${ctx.config.DISCORD_CLIENT_ID}` +
        // Send Messages + View Channels + Read History, plus the bot scope.
        '&scope=bot%20applications.commands&permissions=68608',
    });
  });

  return router;
}
