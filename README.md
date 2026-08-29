# DockerDiscordControl V2

Control your Docker containers from Discord — and from a secure web interface.

A Discord bot plus a web UI for monitoring and controlling containers (start, stop,
restart, view logs, live status), built around three ideas:

- **Nothing dangerous by default.** Containers must be added to an allowlist before
  anyone can touch them. The app can never stop its own container. Every action and
  every refusal is written to an audit log.
- **Configuration belongs in the UI, not in `.env`.** Only credentials and the port
  live in the environment. The Discord server, status channel, control channel, role
  mappings, managed containers and limits are all set in the web interface and stored
  in SQLite — changeable while running, no restart.
- **The app never sees the Docker socket.** It talks to a socket-proxy sidecar that
  permits only container endpoints. `exec`, secrets, images, volumes and swarm are
  refused at the proxy.

## Quick start

```bash
git clone <your-fork> && cd DockerDiscordControlV2

npm run setup          # interactive: asks 6 questions, generates SESSION_SECRET
                       # or: cp .env.example .env && edit it

docker compose up -d
docker compose logs ddc
```

The last command prints a one-time claim link:

```
══════════════════════════════════════════════════════════════════════════
  DockerDiscordControl is not configured yet.

  Open this link to claim the instance and finish setup in the web UI.
  It works once and expires in 30 minutes:

    http://localhost:8080/api/setup/claim?token=Gd_qYJ2Dfr…
══════════════════════════════════════════════════════════════════════════
```

Open it, sign in with Discord, and you become the instance **owner**. Everything else
happens in the browser: pick your server, choose the status and control channels, map
roles, and tick which containers may be managed.

You need three things from the [Discord developer portal](https://discord.com/developers/applications)
before starting: a **bot token**, an **OAuth2 client ID and secret**, and one
registered **redirect URI**. The Settings page shows the exact redirect string to
paste. Full walkthrough: [docs/configuration.md](docs/configuration.md).

## What you get

**In Discord** — one namespaced command so it never collides with other bots:

| Command | Who | What |
| --- | --- | --- |
| `/ddc status [container]` | viewer | Current state, with a refresh button |
| `/ddc panel` | operator | Interactive picker with start/stop/restart buttons |
| `/ddc start\|stop\|restart <container>` | operator | Control a managed container |
| `/ddc logs <container> [lines]` | operator | Log tail, reply visible only to you |
| `/ddc help` | viewer | What you personally are allowed to do |

Plus an optional **live status message**: one embed in your status channel that the
bot keeps up to date on a configurable interval.

**In the web UI** — container dashboard with live status and log viewer, the settings
page described above, and an audit log of every action from both Discord and the web.

## Roles

Access is decided entirely by Discord roles. A member holding none of the mapped
roles has **no access at all**; when someone holds several, the highest wins.

| | view status | read logs | start/stop/restart | change settings |
| --- | :-: | :-: | :-: | :-: |
| viewer | ● | | | |
| operator | ● | ● | ● | |
| admin | ● | ● | ● | ● |

The owner (whoever claimed the instance) is permanently an admin, so a mistyped role
mapping can never lock everyone out of the page that fixes role mappings.

## Requirements

- Docker with Compose v2
- Node 22+ (only for local development; the image builds its own)
- A Discord application with a bot

## Development

```bash
npm install
npm run setup     # writes .env
npm run dev       # server on $PORT with watch, web on :5173 proxying /api

npm test          # 121 tests
npm run typecheck
npm run build
```

In dev the server talks to `/var/run/docker.sock` directly, since the compose proxy
is not running.

## Changing the port

Set `PORT` in `.env` and nothing else. Compose publishes that same port, the health
check follows it, and `PUBLIC_URL` defaults to `http://localhost:${PORT}`. To publish
on a different *external* port, edit the left-hand side of the `ports:` mapping in
`compose.yaml`.

## Direct socket mode

If you cannot run the sidecar:

```bash
docker compose -f compose.direct.yaml up -d
```

This mounts the Docker socket read-write into the app container, which is equivalent
to giving it root on the host. Read the warning at the top of that file first, and
prefer `compose.yaml`.

## Layout

```
server/          Node + TypeScript API and Discord bot
  src/core/        permissions, rate limiting, errors — the policy layer
  src/docker/      the only code that talks to Docker; all guards live here
  src/bot/         discord.js client; commands/ is a registry, one file each
  src/http/        Express app, routes, sessions
  src/settings/    the SQLite-backed settings schema
web/             React + Vite single-page UI
  src/lib/settings-schema.ts   declarative settings form
docs/            configuration, security model, how to extend
```

Adding a bot command or a setting is a one-entry change — see
[docs/extending.md](docs/extending.md).

## Documentation

- [Configuration](docs/configuration.md) — Discord setup, every variable, reverse proxies
- [Security model](docs/security.md) — what the proxy allows, threat model, hardening
- [Extending](docs/extending.md) — add a command, a setting, or an API route

## Licence

MIT
