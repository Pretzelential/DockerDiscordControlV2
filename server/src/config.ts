import { z } from 'zod';

/**
 * Boot configuration — ONLY what must exist before the process can serve a
 * request: credentials, where to listen, where data lives, how to reach Docker.
 *
 * Everything an admin might want to change later (guild, status channel,
 * control channel, role mappings, managed containers, limits) is stored in
 * SQLite and edited in the web UI. See `settings/store.ts`. A fresh install
 * needs no guild id in .env: the app boots unconfigured and prints a one-time
 * claim link to the container logs.
 */

const SNOWFLAKE = /^\d{17,20}$/;

const snowflake = z.string().regex(SNOWFLAKE, 'must be a Discord id (17-20 digits)');

const boolish = z
  .string()
  .default('false')
  .transform((raw) => ['true', '1', 'yes', 'on'].includes(raw.trim().toLowerCase()));

function isHttpUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

const BootSchema = z.object({
  // ---- Discord credentials (cannot live in the UI — needed to talk to Discord)
  DISCORD_BOT_TOKEN: z.string().min(1, 'required — Bot -> Token in the Discord developer portal'),
  DISCORD_CLIENT_ID: snowflake,
  DISCORD_CLIENT_SECRET: z.string().min(1, 'required — OAuth2 -> Client Secret'),

  // ---- Network -------------------------------------------------------------
  /** Port inside the container. Any port works; nothing else assumes 8080. */
  PORT: z.coerce.number().int().min(1).max(65_535).default(8080),
  /** Bind address. 0.0.0.0 so the published port is reachable. */
  HOST: z.string().min(1).default('0.0.0.0'),
  /**
   * Public origin used to build the OAuth2 redirect URI. Leave empty and it is
   * derived from PORT, so changing the port requires no second edit.
   */
  PUBLIC_URL: z
    .string()
    .default('')
    .refine(
      (raw) => raw === '' || isHttpUrl(raw),
      'must be an absolute http(s) URL, e.g. https://ddc.example.com',
    ),
  SESSION_SECRET: z
    .string()
    .min(32, 'must be at least 32 characters — generate one with: openssl rand -hex 32'),
  SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(24 * 30).default(12),
  TRUST_PROXY: boolish,

  // ---- Docker --------------------------------------------------------------
  DOCKER_HOST: z.string().min(1).default('tcp://dockerproxy:2375'),

  // ---- Paths / runtime -----------------------------------------------------
  DATA_DIR: z.string().min(1).default('/data'),
  WEB_DIST_DIR: z.string().optional(),
  /** Floor log level until settings load; the UI can raise verbosity later. */
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error']).default('info'),
  /** Seeds settings.selfContainerName on first boot. Never actionable. */
  DDC_SELF_CONTAINER_NAME: z.string().min(1).default('ddc'),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('production'),
});

export type BootEnv = z.infer<typeof BootSchema>;

/** How dockerode should reach the daemon. */
export type DockerTarget =
  | { kind: 'socket'; socketPath: string }
  | { kind: 'tcp'; host: string; port: number; protocol: 'http' | 'https' };

/**
 * DOCKER_HOST accepts the same forms the Docker CLI does:
 *   tcp://dockerproxy:2375   http://host:2375   https://host:2376
 *   unix:///var/run/docker.sock   /var/run/docker.sock
 */
export function parseDockerHost(value: string): DockerTarget {
  const raw = value.trim();

  if (raw.startsWith('/')) return { kind: 'socket', socketPath: raw };
  if (raw.startsWith('unix://')) return { kind: 'socket', socketPath: raw.slice('unix://'.length) };

  const match = /^(tcp|http|https):\/\/(\[[^\]]+\]|[^/:]+)(?::(\d+))?$/.exec(raw);
  if (!match) {
    throw new Error(
      `DOCKER_HOST="${value}" is not understood. Use tcp://host:port or unix:///var/run/docker.sock`,
    );
  }
  const [, scheme, host, portText] = match;
  const protocol = scheme === 'https' ? 'https' : 'http';
  return {
    kind: 'tcp',
    host: host!.replace(/^\[|\]$/g, ''),
    port: portText ? Number(portText) : protocol === 'https' ? 2376 : 2375,
    protocol,
  };
}

export interface BootConfig extends BootEnv {
  /** Always populated; derived from PORT when PUBLIC_URL was left empty. */
  publicUrl: string;
  /** Register this exact value as the OAuth2 redirect in the Discord portal. */
  oauthRedirectUri: string;
  dockerTarget: DockerTarget;
  databasePath: string;
  webDistDir: string;
  sessionTtlMs: number;
  isProduction: boolean;
}

function formatIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `  ${issue.path.join('.') || '(root)'}: ${issue.message}`)
    .join('\n');
}

export function loadBootConfig(source: NodeJS.ProcessEnv = process.env): BootConfig {
  const parsed = BootSchema.safeParse(source);
  if (!parsed.success) {
    throw new Error(
      `Invalid configuration — fix .env (start from .env.example, or run \`npm run setup\`) ` +
        `and restart:\n${formatIssues(parsed.error)}`,
    );
  }
  const env = parsed.data;

  const publicUrl = (env.PUBLIC_URL || `http://localhost:${env.PORT}`).replace(/\/+$/, '');
  const dataDir = env.DATA_DIR.replace(/\/+$/, '') || '/';

  return {
    ...env,
    publicUrl,
    oauthRedirectUri: `${publicUrl}/api/auth/callback`,
    dockerTarget: parseDockerHost(env.DOCKER_HOST),
    databasePath: `${dataDir}/ddc.sqlite`,
    webDistDir: env.WEB_DIST_DIR ?? new URL('../../web/dist/', import.meta.url).pathname,
    sessionTtlMs: env.SESSION_TTL_HOURS * 60 * 60 * 1000,
    isProduction: env.NODE_ENV === 'production',
  };
}
