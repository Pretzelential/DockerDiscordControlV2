/** Shared domain types. Kept dependency-free so the web app can mirror them. */

/** Roles, ordered least to most privileged. */
export const ROLES = ['viewer', 'operator', 'admin'] as const;
export type Role = (typeof ROLES)[number];

/**
 * Capabilities checked at every entry point (HTTP and Discord).
 * - `view`   read container status
 * - `logs`   read container logs
 * - `action` start / stop / restart managed containers
 * - `manage` change which containers are managed
 */
export type Permission = 'view' | 'logs' | 'action' | 'manage';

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
  /** Docker's lifecycle state: running, exited, paused, restarting, created, dead. */
  state: string;
  /** Human string from the Docker API, e.g. "Up 3 hours (healthy)". */
  status: string;
  /** healthy | unhealthy | starting | none */
  health: string;
  /** Unix seconds. */
  created: number;
  ports: PortMapping[];
  /** True when an operator is allowed to act on this container. */
  managed: boolean;
  /** True for the container running DDC itself; never actionable. */
  isSelf: boolean;
}

export type ContainerAction = 'start' | 'stop' | 'restart';

export interface SessionUser {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  role: Role;
  permissions: Permission[];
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
