/** Mirrors the server's `types.ts` and settings schema. */

export type Role = 'viewer' | 'operator' | 'admin';
export type Permission = 'view' | 'logs' | 'action' | 'manage';
export type ContainerAction = 'start' | 'stop' | 'restart';

export interface PortMapping {
  ip?: string;
  privatePort: number;
  publicPort?: number;
  type: string;
}

export interface ContainerSummary {
  id: string;
  name: string;
  image: string;
  state: string;
  status: string;
  health: string;
  created: number;
  ports: PortMapping[];
  managed: boolean;
  isSelf: boolean;
}

export interface SessionUser {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  role: Role;
  permissions: Permission[];
}

export interface Settings {
  guildId: string | null;
  statusChannelId: string | null;
  controlChannelId: string | null;
  additionalAllowedChannelIds: string[];
  restrictToControlChannel: boolean;
  adminRoleIds: string[];
  operatorRoleIds: string[];
  viewerRoleIds: string[];
  statusMessageEnabled: boolean;
  statusRefreshSeconds: number;
  statusContainers: string[];
  actionRateLimit: number;
  cacheTtlMs: number;
  maxLogLines: number;
  stopTimeoutSeconds: number;
  logLevel: 'trace' | 'debug' | 'info' | 'warn' | 'error';
  selfContainerName: string;
  ownerUserId: string | null;
  statusMessageId: string | null;
  configuredAt: number | null;
}

/** Read-only view of what came from .env. */
export interface EnvironmentSummary {
  port: number;
  host: string;
  publicUrl: string;
  oauthRedirectUri: string;
  dockerHost: string;
  dockerAccess: string;
  dataDir: string;
  sessionTtlHours: number;
  trustProxy: boolean;
  nodeEnv: string;
  clientId: string;
}

export interface ManagedContainer {
  name: string;
  addedAt: number;
  addedBy: string;
}

export interface AuditEntry {
  id: number;
  ts: number;
  actorId: string;
  actorName: string;
  source: 'discord' | 'web' | 'system';
  action: string;
  target: string | null;
  ok: boolean;
  detail: string | null;
}

export interface GuildOption {
  id: string;
  name: string;
  iconUrl: string | null;
}

export interface ChannelOption {
  id: string;
  name: string;
  type: number;
  parentName: string | null;
}

export interface RoleOption {
  id: string;
  name: string;
  color: number;
  position: number;
  managed: boolean;
}

// ---- API response shapes ---------------------------------------------------

export interface HealthResponse {
  ok: boolean;
  configured: boolean;
  bot: boolean;
  uptimeSeconds: number;
}

export interface MeResponse {
  user: SessionUser;
  configured: boolean;
  isOwner: boolean;
}

export interface ContainersResponse {
  containers: ContainerSummary[];
  totalDiscovered: number;
  managedCount: number;
}

export interface SettingsResponse {
  settings: Settings;
  managed: ManagedContainer[];
  environment: EnvironmentSummary;
  configured: boolean;
  isOwner: boolean;
  bot: { ready: boolean; identity: string | null };
}

export interface ActionResponse {
  container: string;
  action: ContainerAction;
  changed: boolean;
  message: string;
}

export interface LogsResponse {
  container: string;
  lines: string[];
  maxLines: number;
}

export interface DockerTestResponse {
  ok: true;
  version: string;
  apiVersion: string;
  containers: number;
}
