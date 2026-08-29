import { createHmac } from 'node:crypto';

import type Docker from 'dockerode';

import { loadBootConfig, type BootConfig } from '../config.js';
import type { AppContext, BotBridge } from '../context.js';
import { SlidingWindowLimiter } from '../core/rate-limit.js';
import { Db, hashToken, newToken } from '../db/index.js';
import type { DiscordRest, GuildMemberInfo } from '../discord/rest.js';
import { DockerService } from '../docker/service.js';
import { createLogger } from '../logger.js';
import { SettingsStore, type EditableSettings } from '../settings/store.js';
import type { Role } from '../types.js';

export const GUILD_ID = '100000000000000001';
export const ADMIN_ROLE = '200000000000000001';
export const OPERATOR_ROLE = '200000000000000002';
export const VIEWER_ROLE = '200000000000000003';
export const CONTROL_CHANNEL = '300000000000000001';

const BASE_ENV: NodeJS.ProcessEnv = {
  DISCORD_BOT_TOKEN: 'test-bot-token',
  DISCORD_CLIENT_ID: '400000000000000001',
  DISCORD_CLIENT_SECRET: 'test-client-secret',
  SESSION_SECRET: 'x'.repeat(48),
  PORT: '9999',
  DATA_DIR: '/tmp/ddc-test',
  NODE_ENV: 'test',
  // Point at a path with no build so the app stays API-only during tests.
  WEB_DIST_DIR: '/tmp/ddc-test-nonexistent-web',
  LOG_LEVEL: 'error',
};

export function testConfig(overrides: NodeJS.ProcessEnv = {}): BootConfig {
  return loadBootConfig({ ...BASE_ENV, ...overrides });
}

/** Shape of a container as the Docker API reports it. */
export interface FakeContainer {
  name: string;
  state?: string;
  status?: string;
  id?: string;
}

export interface DockerStub {
  docker: Pick<Docker, 'listContainers' | 'getContainer' | 'version'>;
  /** Every action performed, in order, e.g. ['start:web']. */
  calls: string[];
  setContainers: (next: FakeContainer[]) => void;
  /** Make the next action throw with this Docker status code. */
  failNextWith: (statusCode: number) => void;
  logPayload: Buffer;
}

export function createDockerStub(initial: FakeContainer[] = []): DockerStub {
  let containers = initial;
  const calls: string[] = [];
  let nextFailure: number | null = null;

  const stub: DockerStub = {
    calls,
    logPayload: Buffer.from('hello from the container\n'),
    setContainers: (next) => {
      containers = next;
    },
    failNextWith: (statusCode) => {
      nextFailure = statusCode;
    },
    docker: {
      version: async () => ({ Version: '27.0.0', ApiVersion: '1.46' }),

      listContainers: async () =>
        containers.map((container, index) => ({
          Id: container.id ?? `id-${index}-${container.name}`,
          Names: [`/${container.name}`],
          Image: 'example/image:latest',
          State: container.state ?? 'running',
          Status: container.status ?? 'Up 2 hours',
          Created: 1_700_000_000,
          Ports: [],
        })),

      getContainer: (id: string) => {
        const container = containers.find(
          (entry, index) => (entry.id ?? `id-${index}-${entry.name}`) === id,
        );
        const label = container?.name ?? id;

        const run = (action: string) => async () => {
          if (nextFailure !== null) {
            const statusCode = nextFailure;
            nextFailure = null;
            throw Object.assign(new Error(`docker said ${statusCode}`), { statusCode });
          }
          calls.push(`${action}:${label}`);
        };

        return {
          start: run('start'),
          stop: run('stop'),
          restart: run('restart'),
          logs: async () => {
            calls.push(`logs:${label}`);
            return stub.logPayload;
          },
        };
      },
    } as unknown as Pick<Docker, 'listContainers' | 'getContainer' | 'version'>,
  };

  return stub;
}

/** Discord REST replaced by a stub — tests never touch the network. */
export function createDiscordStub(members: Record<string, string[]> = {}): DiscordRest {
  return {
    invalidate: () => undefined,
    listBotGuilds: async () => [{ id: GUILD_ID, name: 'Test Guild', iconUrl: null }],
    listTextChannels: async () => [
      { id: CONTROL_CHANNEL, name: 'ddc-control', type: 0, parentName: null },
    ],
    listRoles: async () => [
      { id: ADMIN_ROLE, name: 'DDC Admin', color: 0, position: 3, managed: false },
      { id: OPERATOR_ROLE, name: 'DDC Operator', color: 0, position: 2, managed: false },
      { id: VIEWER_ROLE, name: 'DDC Viewer', color: 0, position: 1, managed: false },
    ],
    getGuildMember: async (_guildId: string, userId: string): Promise<GuildMemberInfo | null> =>
      members[userId] ? { roleIds: members[userId]!, nickname: null } : null,
  } as unknown as DiscordRest;
}

export interface Harness {
  ctx: AppContext;
  db: Db;
  settings: SettingsStore;
  docker: DockerService;
  dockerStub: DockerStub;
  bot: BotBridge & { syncCalls: number; refreshCalls: number };
  close: () => void;
}

/** A fully wired AppContext backed by an in-memory database. */
export function createHarness(
  options: {
    containers?: FakeContainer[];
    settings?: Partial<EditableSettings>;
    managed?: string[];
    members?: Record<string, string[]>;
    env?: NodeJS.ProcessEnv;
  } = {},
): Harness {
  const config = testConfig(options.env);
  const log = createLogger('silent', false);
  const db = new Db(':memory:');

  const settings = new SettingsStore(db, log, {
    selfContainerName: 'ddc',
    ...options.settings,
  });

  if (options.managed) db.setManaged(options.managed, 'test');

  const limiter = new SlidingWindowLimiter();
  const dockerStub = createDockerStub(options.containers ?? []);
  const docker = new DockerService(
    config.dockerTarget,
    db,
    settings,
    limiter,
    log,
    dockerStub.docker,
  );

  const bot = {
    syncCalls: 0,
    refreshCalls: 0,
    isReady: () => true,
    identity: () => 'ddc-test#0000',
    refreshStatusMessage: async () => {
      bot.refreshCalls += 1;
    },
    syncCommands: async () => {
      bot.syncCalls += 1;
      return 6;
    },
  };

  const ctx: AppContext = {
    config,
    db,
    settings,
    docker,
    discord: createDiscordStub(options.members),
    limiter,
    log,
    bot,
  };

  return { ctx, db, settings, docker, dockerStub, bot, close: () => db.close() };
}

/**
 * Reproduces cookie-parser's signed-cookie format so tests can mint a session
 * without going through the Discord OAuth round trip.
 */
export function signCookie(value: string, secret: string): string {
  const mac = createHmac('sha256', secret).update(value).digest('base64').replace(/=+$/, '');
  return `s:${value}.${mac}`;
}

/** Creates a session row and returns the Cookie header value for it. */
export function loginAs(
  harness: Harness,
  role: Role,
  user: { id?: string; username?: string } = {},
): string {
  const token = newToken();
  const now = Date.now();
  const id = user.id ?? `user-${role}`;

  harness.db.createSession({
    tokenHash: hashToken(token),
    userId: id,
    username: user.username ?? role,
    displayName: user.username ?? role,
    avatarUrl: null,
    role,
    createdAt: now,
    expiresAt: now + harness.ctx.config.sessionTtlMs,
  });

  return `ddc_session=${encodeURIComponent(
    signCookie(token, harness.ctx.config.SESSION_SECRET),
  )}`;
}

/** Settings that make an instance "configured" for tests. */
export const CONFIGURED: Partial<EditableSettings> = {
  guildId: GUILD_ID,
  adminRoleIds: [ADMIN_ROLE],
  operatorRoleIds: [OPERATOR_ROLE],
  viewerRoleIds: [VIEWER_ROLE],
  controlChannelId: CONTROL_CHANNEL,
};
