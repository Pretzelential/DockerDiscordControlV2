# Security model

This app starts containers on a host. That makes it worth being explicit about what
it can and cannot do, and what happens if it is compromised.

## Threat model

What this design assumes:

- **Discord is the identity provider.** Anyone who controls a mapped Discord role
  controls what that role can do. Protect your Discord server's role assignments as
  carefully as you would ssh keys.
- **The web UI may be reachable by untrusted clients.** Nothing depends on the port
  being private. Unauthenticated requests can reach only `/api/health` and the login
  redirect.
- **The app itself may be compromised.** A bug in this code, or in one of its
  dependencies, should not equal root on the host. That is the reason for the socket
  proxy.

What it does *not* defend against:

- A malicious Discord admin who can assign themselves a mapped role.
- Host compromise by other means.
- Someone who can read `.env` (they get the bot token) or the SQLite file (they get
  settings and audit history, but **not** any live session — see below).

## Layers

### 1. The Docker socket is never exposed to the app

`compose.yaml` puts [`tecnativa/docker-socket-proxy`](https://github.com/Tecnativa/docker-socket-proxy)
between the app and the daemon. Only these API groups are allowed:

| Allowed | Why |
| --- | --- |
| `CONTAINERS` | list, inspect, read logs |
| `POST` | start / stop / restart |
| `PING`, `VERSION` | connection test and API negotiation |

Everything else is explicitly denied, including `EXEC`, `SECRETS`, `CONFIGS`,
`IMAGES`, `VOLUMES`, `NETWORKS`, `BUILD`, `SWARM`, `SERVICES`, `NODES`, `SYSTEM`,
`EVENTS` and `INFO`. They are set to `0` in the compose file rather than merely
omitted, so a future proxy release that changes its defaults cannot silently widen
access.

Concretely: full remote code execution in this app still cannot `docker exec` into a
container, cannot read a swarm secret, cannot build or pull an image, and cannot
create a new privileged container that mounts the host filesystem. It can start and
stop containers that already exist — which is the whole point of the app.

The proxy sits on an `internal: true` network, so it has no route to the internet.

`compose.direct.yaml` gives up this protection in exchange for not running a sidecar.
Write access to the Docker socket is equivalent to root on the host. Use it only if
you must, and understand what you are accepting.

### 2. The allowlist

A container is controllable only if an admin has ticked it in Settings → Containers.
Unlisted containers are:

- invisible to operators and viewers,
- shown read-only to admins (so they can be added),
- refused for every action and log read.

The check lives in `DockerService.resolveActionable()` — the single path all actions
take, from both Discord and the web.

### 3. It cannot stop itself

The app refuses to act on its own container, identified two ways:

1. name equal to `selfContainerName` (default `ddc`), and
2. container id prefixed by the container's own hostname, which Docker sets to the
   short id by default.

The second check catches a renamed container. Self is also stripped when saving the
allowlist, so it never even appears as managed.

### 4. Roles

| | view | logs | start/stop/restart | settings |
| --- | :-: | :-: | :-: | :-: |
| unmapped | | | | |
| viewer | ● | | | |
| operator | ● | ● | ● | |
| admin | ● | ● | ● | ● |

A member with no mapped role has no access — this is a default-deny list, not a
default-allow one. Holding several roles grants the highest.

Commands are additionally restricted by channel: the control channel, the status channel
and any extra allowed channels. The status channel is included because the bot posts a
Refresh button there, and refusing a button it just offered is a bug, not security.

Roles are read from Discord with the **bot** token, so web sign-in only requests the
`identify` scope. Users never grant access to their guild list.

The owner (whoever claimed the instance) is always an admin. This is deliberate: it
guarantees the page that fixes a broken role mapping stays reachable.

Changing the guild or a role mapping deletes every other session immediately, so
access granted under old rules cannot outlive the change.

### 5. Sessions

- The cookie is `HttpOnly`, `SameSite=Lax`, `Secure` when `PUBLIC_URL` is https, and
  signed with `SESSION_SECRET`.
- **Only a SHA-256 hash of the token is stored.** A stolen database grants no
  sessions.
- `SameSite=Lax` blocks cross-site POSTs. An additional origin check rejects any
  mutating request that declares a foreign `Origin`.
- Expired sessions are purged hourly.

### 6. Rate limiting

- Container actions: per user per minute (default 10), shared across Discord and web,
  so an operator cannot bypass it by switching surface.
- Sign-in: 30 attempts per 5 minutes.
- General API: 300 requests/minute, keyed on session id where available so one busy
  tab cannot starve another user behind the same NAT. IPv6 addresses are keyed by /56
  subnet, preventing address rotation from resetting the budget.

### 7. Audit log

Every action **and every refusal** is recorded with who, from where (discord/web),
what, against which container, and why it failed. Refusals matter as much as
successes: repeated denials are how you notice someone probing.

Readable by admins at `/audit`. Capped at 20,000 rows.

### 8. Container hardening

The app container runs:

- as **uid 1000 (`node`)**, not root,
- with a **read-only root filesystem** (`/tmp` is a small tmpfs, `/data` a volume),
- with **all capabilities dropped**,
- with `no-new-privileges`,
- with no package manager present — npm is deleted from the runtime image.

## Log output

Logs can contain secrets, so:

- `/ddc logs` replies are always ephemeral — only the person who asked sees them.
- ANSI escapes and control characters are stripped before display.
- Backtick fences in log lines are neutralised so a log line cannot break out of a
  Discord code block.
- The logger redacts `DISCORD_BOT_TOKEN`, `DISCORD_CLIENT_SECRET`, `SESSION_SECRET`,
  cookies, authorization headers and anything named `*token*`.

Log reads are still limited to managed containers and still audited.

## Recommendations

1. Keep `compose.yaml` (the socket proxy). Do not switch to direct socket access for
   convenience.
2. Put the UI behind a reverse proxy with TLS if it is reachable off your LAN, and set
   `PUBLIC_URL` and `TRUST_PROXY` accordingly.
3. Create dedicated Discord roles (`DDC Admin`, `DDC Operator`) rather than reusing
   broad ones like `@Member`.
4. Keep the allowlist minimal.
5. Back up the `ddc-data` volume — it holds your settings and audit history.
6. Rotate `SESSION_SECRET` if you suspect exposure; it signs everyone out.

## Reporting a vulnerability

Open a private security advisory on the repository rather than a public issue.
