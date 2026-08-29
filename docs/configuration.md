# Configuration

DockerDiscordControl splits configuration in two:

| | Where | Changed by | Needs restart |
| --- | --- | --- | --- |
| Credentials, port, data path | `.env` | editing the file | yes |
| Everything else | web UI → Settings | admins, in the browser | no |

If you find yourself wanting to put a Discord server id, channel id or role id in
`.env`, that is a sign you are in the wrong place — those live in the UI.

## 1. Create the Discord application

Go to the [Discord developer portal](https://discord.com/developers/applications) and
create an application.

**Bot tab**
1. Add a bot and copy the **token** → `DISCORD_BOT_TOKEN`.
2. No privileged intents are needed. Leave Presence, Server Members and Message
   Content **off** — the bot only uses slash commands and never reads messages.

**OAuth2 tab**
1. Copy the **Client ID** → `DISCORD_CLIENT_ID`.
2. Copy the **Client Secret** → `DISCORD_CLIENT_SECRET`.
3. Add a **redirect** exactly matching `<PUBLIC_URL>/api/auth/callback`.
   For a default local install that is `http://localhost:8080/api/auth/callback`.
   The Settings page prints the exact string once running — copy it from there if
   sign-in fails.

**Invite the bot.** The setup page shows a ready-made invite link. It requests the
`bot` and `applications.commands` scopes and no channel permissions beyond sending
messages and embeds.

## 2. Write `.env`

```bash
npm run setup          # interactive, generates SESSION_SECRET
# or
cp .env.example .env
```

### Required

| Variable | Notes |
| --- | --- |
| `DISCORD_BOT_TOKEN` | Bot → Token |
| `DISCORD_CLIENT_ID` | OAuth2 → Client ID |
| `DISCORD_CLIENT_SECRET` | OAuth2 → Client Secret |
| `SESSION_SECRET` | ≥32 chars. `openssl rand -hex 32`. Changing it signs everyone out. |

### Optional

| Variable | Default | Notes |
| --- | --- | --- |
| `PORT` | `8080` | Listen port. Compose publishes this same port. |
| `HOST` | `0.0.0.0` | Bind address. |
| `PUBLIC_URL` | `http://localhost:${PORT}` | Public origin. Set when using a hostname or proxy. |
| `SESSION_TTL_HOURS` | `12` | Web session lifetime. |
| `TRUST_PROXY` | `false` | Only `true` behind a real reverse proxy. See below. |
| `DOCKER_HOST` | `tcp://dockerproxy:2375` | Compose overrides this. |
| `DATA_DIR` | `/data` | Where `ddc.sqlite` lives. Must be writable. |
| `LOG_LEVEL` | `info` | Starting level; the UI can change it live. |
| `DDC_SELF_CONTAINER_NAME` | `ddc` | This app's container. Never controllable. |

## 3. Claim the instance

```bash
docker compose up -d
docker compose logs ddc
```

The log prints a single-use claim link valid for 30 minutes. Open it, sign in with
Discord, and that account becomes the **owner**.

The token is consumed only after Discord confirms who you are, so a failed login does
not burn the link. If it expires or is used, restart the container to get a new one —
a new link is generated on every boot while the instance is unclaimed.

The owner is permanently an admin regardless of roles, so a bad role mapping can never
lock you out of the page that fixes role mappings.

## 4. Configure in the UI

Setup walks a checklist:

1. **Discord server** — a dropdown of servers the bot has been invited to.
2. **Status channel** — where the bot keeps one auto-updating status embed.
3. **Control channel** — where `/ddc` commands are accepted. The status channel is
   always accepted too, so `/ddc status` and the Refresh button work where the bot
   posts its status embed.
4. **Roles** — map your Discord roles to admin / operator / viewer.
5. **Managed containers** — tick which containers may be controlled.

Slash commands are registered against the guild automatically when you select it, so
they appear immediately rather than after Discord's global propagation delay.

### Settings reference

| Setting | Default | What it does |
| --- | --- | --- |
| Restrict commands to control channel | on | Off = commands work in any channel the bot sees. When on, the control channel, the status channel and any extra channels are allowed. |
| Extra allowed channels | none | Additional channels when the restriction is on. |
| Live status message | off | One embed the bot keeps updated. |
| Refresh interval | 60s | 15–3600. Lower = more Docker API calls. |
| Containers to show | all managed | Restrict the status embed to a subset. |
| Action rate limit | 10/min | Per user, shared across Discord and web. |
| Container list cache | 3000ms | Stops refresh loops hammering the Docker API. |
| Maximum log lines | 200 | Upper bound on any single log request. |
| Stop grace period | 10s | Passed to `docker stop`. |
| Log level | info | Applies immediately. |

Changing the guild or any role mapping signs out every other session, so nobody keeps
access granted under the old rules. The admin making the change stays signed in.

## Changing the port

Set `PORT` in `.env`. That is the only edit: Compose publishes the same port, the
container health check reads `PORT`, and `PUBLIC_URL` defaults to
`http://localhost:${PORT}`.

To publish on a *different* external port, change the left-hand side of the `ports:`
mapping in `compose.yaml`, and set `PUBLIC_URL` to the external address.

## Behind a reverse proxy

```bash
PUBLIC_URL=https://ddc.example.com
TRUST_PROXY=true
```

`TRUST_PROXY=true` makes the app trust one hop of `X-Forwarded-For` /
`X-Forwarded-Proto`. It must only be enabled when a proxy really does set those
headers — otherwise a client can spoof its IP and defeat rate limiting.

With an `https://` `PUBLIC_URL` the session cookie is automatically marked `Secure`
and HSTS is sent. Over plain http neither is, so a LAN deployment still works.

Remember to register the proxied redirect URI in the Discord portal:
`https://ddc.example.com/api/auth/callback`.

Caddy example:

```
ddc.example.com {
    reverse_proxy localhost:8080
}
```

## Running without Compose

```bash
npm install && npm run build
DOCKER_HOST=/var/run/docker.sock DATA_DIR=./data npm start
```

`WEB_DIST_DIR` can point elsewhere if you serve the UI from a different path. If the
build is missing, the server logs a warning and runs API-only.

## Troubleshooting

**Sign-in returns "Discord rejected the sign-in"** — the redirect URI does not match.
Compare the Settings → Diagnostics value against the portal, character for character,
including scheme and any trailing path.

**"Your Discord account has no role that grants access"** — you hold no mapped role in
the configured server. The owner account always retains admin access; use it to fix
the mapping.

**"Cannot reach the Docker daemon"** — with Compose, check `docker compose ps
dockerproxy`. Standalone, check `DOCKER_HOST` and socket permissions. The web UI
starts regardless so you can diagnose from Settings → Diagnostics → Test Docker.

**"Cannot open the database at /data/ddc.sqlite"** — nothing writable is mounted at
`DATA_DIR`. Compose mounts a named volume; for a bind mount run
`chown -R 1000:1000 <dir>` on the host, since the container runs as uid 1000.

**Slash commands missing** — Settings → Diagnostics → Re-register commands, or
`npm run commands:deploy`. Commands are guild-scoped and require a selected server.

**A container is missing from the dashboard** — operators and viewers only see the
managed allowlist. Admins see everything, with unmanaged containers marked read-only.
