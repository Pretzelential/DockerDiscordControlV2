import type { Settings } from '../settings/store.js';
import type { Permission, Role } from '../types.js';

/**
 * Role -> capability table. Deliberately the only place this mapping exists, so
 * Discord and HTTP can never drift apart on what an operator may do.
 */
const CAPABILITIES: Record<Role, readonly Permission[]> = {
  viewer: ['view'],
  operator: ['view', 'logs', 'action'],
  admin: ['view', 'logs', 'action', 'manage'],
};

/** Higher wins when a user holds several mapped roles. */
const RANK: Record<Role, number> = { viewer: 1, operator: 2, admin: 3 };

export function permissionsFor(role: Role): Permission[] {
  return [...CAPABILITIES[role]];
}

export function can(role: Role | null, permission: Permission): boolean {
  return role !== null && CAPABILITIES[role].includes(permission);
}

export function rankOf(role: Role): number {
  return RANK[role];
}

/**
 * Resolves the effective role for a guild member.
 *
 * The owner (whoever claimed the instance during first-run setup) is always an
 * admin — otherwise a mis-edited role mapping could lock everyone out of the
 * only UI that can fix it. Everyone else must hold a mapped role; no mapped
 * role means no access at all.
 */
export function resolveRole(
  userId: string,
  memberRoleIds: readonly string[],
  settings: Settings,
): Role | null {
  if (settings.ownerUserId !== null && settings.ownerUserId === userId) return 'admin';

  const held = new Set(memberRoleIds);
  const mapped: [Role, readonly string[]][] = [
    ['admin', settings.adminRoleIds],
    ['operator', settings.operatorRoleIds],
    ['viewer', settings.viewerRoleIds],
  ];

  let best: Role | null = null;
  for (const [role, ids] of mapped) {
    if (!ids.some((id) => held.has(id))) continue;
    if (best === null || RANK[role] > RANK[best]) best = role;
  }
  return best;
}

/**
 * Every channel where bot commands and buttons are accepted.
 *
 * The status channel is included deliberately: the bot posts its live status
 * embed there *with* a Refresh button, so refusing commands in that channel
 * meant refusing a button the bot had just offered. This is the single source of
 * truth — deriving the list anywhere else lets the two drift apart.
 */
export function allowedCommandChannels(settings: Settings): string[] {
  return [
    ...new Set(
      [
        settings.controlChannelId,
        settings.statusChannelId,
        ...settings.additionalAllowedChannelIds,
      ].filter((id): id is string => id !== null),
    ),
  ];
}

/** True when the command may run in this channel. */
export function channelAllowed(channelId: string | null, settings: Settings): boolean {
  if (!settings.restrictToControlChannel) return true;

  const allowed = allowedCommandChannels(settings);

  // No channel configured yet: don't silently refuse everything.
  if (allowed.length === 0) return true;
  return channelId !== null && allowed.includes(channelId);
}
