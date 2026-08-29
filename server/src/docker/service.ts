import { hostname } from 'node:os';

import Docker from 'dockerode';

import type { DockerTarget } from '../config.js';
import { AppError, forbidden, notFound, tooManyRequests, upstreamFailure } from '../core/errors.js';
import type { SlidingWindowLimiter } from '../core/rate-limit.js';
import type { Db } from '../db/index.js';
import type { Logger } from '../logger.js';
import type { SettingsStore } from '../settings/store.js';
import type { ContainerAction, ContainerSummary, PortMapping } from '../types.js';

import { toLogLines } from './logs.js';

export interface Actor {
  id: string;
  name: string;
  source: 'discord' | 'web' | 'system';
}

export interface ActionResult {
  container: string;
  action: ContainerAction;
  /** False when the container was already in the requested state. */
  changed: boolean;
  message: string;
}

/** Health parsed out of Docker's status string, e.g. "Up 2 hours (healthy)". */
function parseHealth(status: string): string {
  const match = /\((healthy|unhealthy|health: starting|starting)\)/i.exec(status);
  if (!match) return 'none';
  const value = match[1]!.toLowerCase();
  return value === 'health: starting' ? 'starting' : value;
}

function normaliseName(names: string[] | undefined): string {
  const first = names?.[0] ?? '';
  return first.startsWith('/') ? first.slice(1) : first;
}

function mapPorts(ports: Docker.Port[] | undefined): PortMapping[] {
  return (ports ?? []).map((port) => ({
    ...(port.IP ? { ip: port.IP } : {}),
    privatePort: port.PrivatePort,
    ...(port.PublicPort ? { publicPort: port.PublicPort } : {}),
    type: port.Type ?? 'tcp',
  }));
}

function dockerStatusCode(error: unknown): number | null {
  const code = (error as { statusCode?: unknown } | null)?.statusCode;
  return typeof code === 'number' ? code : null;
}

export function buildDockerOptions(target: DockerTarget): Docker.DockerOptions {
  return target.kind === 'socket'
    ? { socketPath: target.socketPath }
    : { host: target.host, port: target.port, protocol: target.protocol };
}

/**
 * Every Docker interaction funnels through here so the safety rules live in one
 * place:
 *
 *  1. DDC's own container is never actionable — the bot cannot stop itself.
 *  2. Only containers on the admin-managed allowlist are actionable.
 *  3. Actions are rate limited per user, across Discord and web alike.
 *  4. Every attempt, allowed or refused, is written to the audit log.
 */
export class DockerService {
  private readonly docker: Docker;

  private cache: { at: number; containers: ContainerSummary[] } | null = null;
  private inflight: Promise<ContainerSummary[]> | null = null;

  constructor(
    target: DockerTarget,
    private readonly db: Db,
    private readonly settings: SettingsStore,
    private readonly limiter: SlidingWindowLimiter,
    private readonly log: Logger,
    /** Tests inject a stub here; production always builds from `target`. */
    dockerOverride?: Pick<Docker, 'listContainers' | 'getContainer' | 'version'>,
  ) {
    this.docker = (dockerOverride as Docker | undefined) ?? new Docker(buildDockerOptions(target));
    // A settings change (allowlist, cache TTL) must not serve stale flags.
    settings.onChange(() => this.invalidate());
  }

  invalidate(): void {
    this.cache = null;
  }

  async ping(): Promise<{ ok: true; version: string; apiVersion: string; containers: number }> {
    try {
      const info = await this.docker.version();
      const containers = await this.docker.listContainers({ all: true });
      return {
        ok: true,
        version: info.Version ?? 'unknown',
        apiVersion: info.ApiVersion ?? 'unknown',
        containers: containers.length,
      };
    } catch (error) {
      throw upstreamFailure(
        'Cannot reach the Docker daemon. Check DOCKER_HOST and that the socket-proxy is running.',
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  /**
   * Cached container listing. Concurrent callers share one Docker request, so a
   * burst of Discord refreshes cannot stampede the daemon.
   */
  async list(force = false): Promise<ContainerSummary[]> {
    const ttl = this.settings.get().cacheTtlMs;
    const now = Date.now();

    if (!force && this.cache && now - this.cache.at < ttl) return this.cache.containers;
    if (!force && this.inflight) return this.inflight;

    this.inflight = this.fetchContainers()
      .then((containers) => {
        this.cache = { at: Date.now(), containers };
        return containers;
      })
      .finally(() => {
        this.inflight = null;
      });

    return this.inflight;
  }

  private async fetchContainers(): Promise<ContainerSummary[]> {
    let raw: Docker.ContainerInfo[];
    try {
      raw = await this.docker.listContainers({ all: true });
    } catch (error) {
      this.log.error({ err: error }, 'docker listContainers failed');
      throw upstreamFailure(
        'Cannot reach the Docker daemon.',
        error instanceof Error ? error.message : String(error),
      );
    }

    const managed = this.db.managedNames();
    const selfName = this.settings.get().selfContainerName;
    // Docker defaults a container's hostname to its own short id.
    const selfIdPrefix = hostname();

    return raw
      .map((info): ContainerSummary => {
        const name = normaliseName(info.Names);
        const isSelf =
          name === selfName || (selfIdPrefix.length >= 12 && info.Id.startsWith(selfIdPrefix));

        return {
          id: info.Id,
          name,
          image: info.Image,
          state: info.State,
          status: info.Status,
          health: parseHealth(info.Status ?? ''),
          created: info.Created,
          ports: mapPorts(info.Ports),
          managed: managed.has(name) && !isSelf,
          isSelf,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async find(name: string): Promise<ContainerSummary | null> {
    const containers = await this.list();
    return containers.find((container) => container.name === name) ?? null;
  }

  /** Throws unless this container may be acted on right now. */
  private async resolveActionable(name: string): Promise<ContainerSummary> {
    const container = await this.find(name);
    if (!container) throw notFound(`No container named "${name}".`);

    if (container.isSelf) {
      throw forbidden(
        `"${name}" is DockerDiscordControl itself and can never be controlled from here.`,
      );
    }
    if (!container.managed) {
      throw forbidden(
        `"${name}" is not on the managed list. An admin can add it under Settings -> Containers.`,
      );
    }
    return container;
  }

  private checkRate(actor: Actor): void {
    const limit = this.settings.get().actionRateLimit;
    const verdict = this.limiter.check(`action:${actor.id}`, limit);
    if (verdict.allowed) return;

    const seconds = Math.ceil(verdict.retryAfterMs / 1000);
    throw tooManyRequests(
      `Rate limit reached (${limit} actions per minute). Try again in ${seconds}s.`,
      seconds,
    );
  }

  async act(name: string, action: ContainerAction, actor: Actor): Promise<ActionResult> {
    let container: ContainerSummary;
    try {
      container = await this.resolveActionable(name);
      this.checkRate(actor);
    } catch (error) {
      this.db.audit({
        actorId: actor.id,
        actorName: actor.name,
        source: actor.source,
        action,
        target: name,
        ok: false,
        detail: error instanceof AppError ? error.message : 'refused',
      });
      throw error;
    }

    const handle = this.docker.getContainer(container.id);
    const stopTimeout = this.settings.get().stopTimeoutSeconds;

    try {
      let changed = true;

      switch (action) {
        case 'start':
          changed = await this.tolerateNotModified(() => handle.start());
          break;
        case 'stop':
          changed = await this.tolerateNotModified(() => handle.stop({ t: stopTimeout }));
          break;
        case 'restart':
          await handle.restart({ t: stopTimeout });
          break;
      }

      this.invalidate();
      this.db.audit({
        actorId: actor.id,
        actorName: actor.name,
        source: actor.source,
        action,
        target: container.name,
        ok: true,
        detail: changed ? null : 'already in requested state',
      });

      const message = changed
        ? `${container.name} ${action === 'restart' ? 'restarted' : `${action}ed`}.`
        : `${container.name} was already ${action === 'start' ? 'running' : 'stopped'}.`;

      this.log.info({ container: container.name, action, actor: actor.id, changed }, 'container action');
      return { container: container.name, action, changed, message };
    } catch (error) {
      this.db.audit({
        actorId: actor.id,
        actorName: actor.name,
        source: actor.source,
        action,
        target: container.name,
        ok: false,
        detail: error instanceof Error ? error.message : String(error),
      });
      this.log.error({ err: error, container: container.name, action }, 'container action failed');
      throw upstreamFailure(
        `Docker refused to ${action} ${container.name}.`,
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  /** Docker answers 304 when the container is already in the target state. */
  private async tolerateNotModified(run: () => Promise<unknown>): Promise<boolean> {
    try {
      await run();
      return true;
    } catch (error) {
      if (dockerStatusCode(error) === 304) return false;
      throw error;
    }
  }

  async logs(name: string, requestedLines: number, actor: Actor): Promise<string[]> {
    const container = await this.find(name);
    if (!container) throw notFound(`No container named "${name}".`);

    // Logs are readable for managed containers only — an unmanaged container's
    // output is none of this instance's business.
    if (!container.managed && !container.isSelf) {
      throw forbidden(`"${name}" is not on the managed list.`);
    }

    const maxLines = this.settings.get().maxLogLines;
    const tail = Math.max(1, Math.min(requestedLines, maxLines));

    try {
      const payload = await this.docker.getContainer(container.id).logs({
        stdout: true,
        stderr: true,
        tail,
        timestamps: false,
        follow: false,
      });

      this.db.audit({
        actorId: actor.id,
        actorName: actor.name,
        source: actor.source,
        action: 'logs',
        target: container.name,
        ok: true,
        detail: `tail=${tail}`,
      });

      // dockerode's types say NodeJS.ReadableStream, but with follow:false the
      // Docker API returns the whole body and dockerode buffers it.
      return toLogLines(Buffer.from(payload as unknown as Uint8Array), tail);
    } catch (error) {
      this.log.error({ err: error, container: name }, 'reading logs failed');
      throw upstreamFailure(
        `Could not read logs for ${container.name}.`,
        error instanceof Error ? error.message : String(error),
      );
    }
  }
}
