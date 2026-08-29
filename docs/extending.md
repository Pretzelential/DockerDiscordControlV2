# Extending

The two things most likely to change — bot commands and settings — are driven by
registries rather than hand-written wiring. Adding one is a small, local edit.

## Add a Discord command

**One new file plus one array entry.** Permission checking, reply visibility,
deferring, error handling and slash registration are all derived from what you
declare.

`server/src/bot/commands/uptime.ts`:

```ts
import { statusEmbed } from '../embeds.js';
import { containerOption, type DdcCommand } from './types.js';

export const uptimeCommand: DdcCommand = {
  name: 'uptime',
  description: 'How long a container has been running',
  permission: 'view',            // gate: view | logs | action | manage
  visibility: 'public',          // 'private' replies ephemerally
  options: containerOption('Container to check', true),

  // The interaction is already deferred; just editReply.
  async run(interaction, { app, caller }) {
    const name = interaction.options.getString('container', true);
    const container = await app.docker.find(name);
    await interaction.editReply({ embeds: [statusEmbed(container ? [container] : [])] });
  },
};
```

Register it in `server/src/bot/commands/index.ts`:

```ts
import { uptimeCommand } from './uptime.js';

export const COMMANDS: DdcCommand[] = [
  statusCommand,
  ...controlCommands,
  logsCommand,
  panelCommand,
  uptimeCommand,        // <- added
  helpCommand,
];
```

That is all. The slash-command payload sent to Discord, the permission gate, the
ephemeral/public choice, and the `/ddc help` listing all update automatically. The
running bot re-registers commands on connect, or use Settings → Diagnostics →
Re-register commands.

Things you get for free and should not re-implement in `run`:

- guild, channel and role checks (`Bot.guard`),
- `AppError` subclasses become clean user-facing messages,
- unexpected throws are logged and reported without leaking internals,
- autocomplete on any option declared with `setAutocomplete(true)`.

## Add a setting

**Two edits, plus one type line.** Settings are stored as a single validated JSON row,
so new fields migrate themselves — reads always re-parse through the schema, and a
field with a default appears on existing installs without a migration.

1. `server/src/settings/store.ts` — add to `EditableSettingsSchema`:

```ts
/** Notify this channel when a container exits unexpectedly. */
alertChannelId: nullableSnowflake,
notifyOnCrash: z.boolean().default(false),
```

2. `web/src/lib/types.ts` — mirror it on the `Settings` interface:

```ts
alertChannelId: string | null;
notifyOnCrash: boolean;
```

3. `web/src/lib/settings-schema.ts` — add a field descriptor:

```ts
{
  key: 'notifyOnCrash',
  label: 'Notify on unexpected exit',
  help: 'Posts a message when a managed container stops on its own.',
  kind: { type: 'boolean' },
},
{
  key: 'alertChannelId',
  label: 'Alert channel',
  kind: { type: 'channel' },
  requiresGuild: true,
  visibleWhen: (settings) => settings.notifyOnCrash,
},
```

The Settings page renders the control, tracks dirty state, sends only changed keys,
and validates server-side. No form code to write.

Available `kind` types: `guild`, `channel`, `channels`, `roles`, `containers`,
`boolean`, `number` (`min`/`max`/`step`/`unit`), `select` (`options`), `text`.

To react to a change at runtime:

```ts
settings.onChange((next, previous) => {
  if (next.notifyOnCrash !== previous.notifyOnCrash) restartWatcher();
});
```

If a setting must invalidate sessions when changed, add its key to
`SESSION_INVALIDATING_FIELDS` in the same file.

Internal, non-user-editable fields go in `InternalSettingsSchema` and are written with
`updateInternal()`. `SettingsPatchSchema` is `.strict()`, so the API rejects any
attempt to write them.

## Add an API route

`server/src/http/routes/stats.ts`:

```ts
import { Router } from 'express';
import type { AppContext } from '../../context.js';
import { asyncHandler, requirePermission } from '../middleware.js';

export function statsRoutes(ctx: AppContext): Router {
  const router = Router();

  router.get(
    '/stats',
    requirePermission('view'),
    asyncHandler(async (_req, res) => {
      const containers = await ctx.docker.list();
      res.json({ running: containers.filter((c) => c.state === 'running').length });
    }),
  );

  return router;
}
```

Mount it in `server/src/http/app.ts` alongside the others:

```ts
app.use('/api', requireAuth(), statsRoutes(ctx));
```

Conventions:

- Throw from `core/errors.ts` (`badRequest`, `forbidden`, `notFound`, …) rather than
  building responses by hand; the error middleware maps status, code and message.
- Validate input with zod and throw `badRequest` on failure. Never trust a path
  parameter as a container name — reuse the `NameParam` pattern from
  `routes/containers.ts`.
- Wrap async handlers in `asyncHandler`.
- Go through `ctx.docker`. It is the only place Docker guards live; talking to
  dockerode directly bypasses the allowlist, the self-check, rate limiting and the
  audit log.

## Add a permission or role

`server/src/types.ts` defines `Role` and `Permission`; `server/src/core/permissions.ts`
holds the single role → capability table:

```ts
const CAPABILITIES: Record<Role, readonly Permission[]> = {
  viewer: ['view'],
  operator: ['view', 'logs', 'action'],
  admin: ['view', 'logs', 'action', 'manage'],
};
```

This table is deliberately the only place the mapping exists, so Discord and HTTP
cannot drift on what an operator may do. Adding a permission means adding it here and
using `requirePermission()` / a command's `permission` field.

Adding a *role* also needs: an entry in `RANK`, a `<role>RoleIds` setting, a line in
`resolveRole`, and a field descriptor in the web schema.

## Testing

```bash
npm test              # 121 tests
npm run test:watch -w server
npm run typecheck
```

`server/src/test/harness.ts` gives you a fully wired `AppContext` with an in-memory
database and a fake Docker daemon — no containers or network needed:

```ts
import { CONFIGURED, createHarness, loginAs } from '../test/harness.js';

const harness = createHarness({
  containers: [{ name: 'web', state: 'running' }, { name: 'db', state: 'exited' }],
  managed: ['web'],
  settings: CONFIGURED,
});

// HTTP, with a real session cookie:
await request(createApp(harness.ctx))
  .post('/api/containers/web/actions/stop')
  .set('Cookie', loginAs(harness, 'operator'))
  .expect(200);

expect(harness.dockerStub.calls).toEqual(['stop:web']);
harness.close();
```

`dockerStub` records every call as `action:container`, and `failNextWith(statusCode)`
simulates a Docker error — `304` is how Docker reports "already in that state".

When you add a guard, add a test that it *refuses*. The existing suite asserts
refusals as carefully as successes, because a guard that silently stops working is the
failure mode that matters here.

## Project layout

```
server/src/
  config.ts          boot env only (secrets, port, paths)
  context.ts         AppContext — what every layer receives
  core/              permissions, rate limiting, errors: the policy layer
  db/                SQLite: sessions, settings row, allowlist, audit, setup tokens
  settings/store.ts  the runtime settings schema and store
  docker/            the ONLY code that talks to Docker; guards live here
  discord/           REST helper (pickers, role lookup) and OAuth
  bot/               discord.js client
    commands/        one file per command + the registry
  http/              Express app, middleware, routes
  test/harness.ts    in-memory test rig

web/src/
  lib/settings-schema.ts   declarative settings form
  lib/api.ts               typed API client
  components/              SettingsForm renders whatever the schema declares
  pages/                   Login, Setup, Dashboard, Settings, Audit
```

## Where not to add logic

- **Don't call dockerode outside `docker/service.ts`.** Every guard is there.
- **Don't check roles inline.** Use `can()` / `requirePermission()` / a command's
  `permission` field so the rules stay in one table.
- **Don't add config to `.env`** unless it is genuinely needed before the app can
  serve a request. Otherwise it belongs in the settings schema, where users can
  change it without a restart.
