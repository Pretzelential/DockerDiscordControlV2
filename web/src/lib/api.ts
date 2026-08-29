import type {
  ActionResponse,
  AuditEntry,
  ChannelOption,
  ContainerAction,
  ContainersResponse,
  DockerTestResponse,
  GuildOption,
  HealthResponse,
  LogsResponse,
  ManagedContainer,
  MeResponse,
  RoleOption,
  Settings,
  SettingsResponse,
} from './types';

/** An error carrying the status so callers can branch on 401 / 503. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** Server-supplied specifics, e.g. which setting failed validation. */
    readonly detail?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }

  /** Message plus detail, for showing the user something actionable. */
  get fullMessage(): string {
    return this.detail ? `${this.message} (${this.detail})` : this.message;
  }

  get isUnauthorized(): boolean {
    return this.status === 401;
  }

  get isSetupRequired(): boolean {
    return this.status === 503 && this.code === 'setup_required';
  }
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      ...init,
      credentials: 'same-origin',
      headers: {
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...init.headers,
      },
    });
  } catch {
    throw new ApiError(0, 'network', 'Cannot reach the server. Is it still running?');
  }

  if (response.status === 204) return undefined as T;

  const text = await response.text();
  const body: unknown = text ? safeJson(text) : null;

  if (!response.ok) {
    const problem = body as { error?: string; message?: string; detail?: string } | null;
    throw new ApiError(
      response.status,
      problem?.error ?? 'error',
      problem?.message ?? `Request failed (${response.status}).`,
      problem?.detail,
    );
  }

  return body as T;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

const get = <T,>(path: string) => call<T>(path);
const send = <T,>(method: string, path: string, body?: unknown) =>
  call<T>(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

export const api = {
  health: () => get<HealthResponse>('/health'),
  me: () => get<MeResponse>('/me'),
  logout: () => send<{ ok: true }>('POST', '/auth/logout'),

  containers: () => get<ContainersResponse>('/containers'),
  act: (name: string, action: ContainerAction) =>
    send<ActionResponse>('POST', `/containers/${encodeURIComponent(name)}/actions/${action}`),
  logs: (name: string, lines: number) =>
    get<LogsResponse>(`/containers/${encodeURIComponent(name)}/logs?lines=${lines}`),

  settings: () => get<SettingsResponse>('/settings'),
  updateSettings: (patch: Partial<Settings>) =>
    send<{ settings: Settings; configured: boolean; signedOutOthers: number }>(
      'PUT',
      '/settings',
      patch,
    ),
  setManaged: (names: string[]) =>
    send<{ managed: ManagedContainer[] }>('PUT', '/settings/managed', { names }),
  testDocker: () => send<DockerTestResponse>('POST', '/settings/docker-test'),
  syncCommands: () => send<{ ok: true; commands: number }>('POST', '/settings/sync-commands'),
  refreshStatusMessage: () => send<{ ok: true }>('POST', '/settings/status-message/refresh'),

  guilds: () => get<{ guilds: GuildOption[] }>('/discord/guilds'),
  channels: (guildId?: string) =>
    get<{ guildId: string; channels: ChannelOption[] }>(
      `/discord/channels${guildId ? `?guildId=${guildId}` : ''}`,
    ),
  roles: (guildId?: string) =>
    get<{ guildId: string; roles: RoleOption[] }>(
      `/discord/roles${guildId ? `?guildId=${guildId}` : ''}`,
    ),
  bot: () => get<{ ready: boolean; identity: string | null; inviteUrl: string }>('/discord/bot'),

  audit: (limit = 100, before?: number) =>
    get<{ entries: AuditEntry[]; nextBefore: number | null }>(
      `/audit?limit=${limit}${before ? `&before=${before}` : ''}`,
    ),
};

/**
 * Best available text for a thrown value. ApiError contributes the server's
 * `detail`, which is usually the part that tells the user what to fix.
 */
export function describeError(caught: unknown): string | undefined {
  if (caught instanceof ApiError) return caught.fullMessage;
  if (caught instanceof Error) return caught.message;
  return undefined;
}

/** Full page navigation, because sign-in leaves the SPA for discord.com. */
export const LOGIN_URL = '/api/auth/login';
