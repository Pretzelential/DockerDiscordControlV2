import type { Settings } from './types';

/**
 * Declarative description of the settings form.
 *
 * The Settings page renders itself from this list, so adding a setting is two
 * edits: the zod schema on the server (`settings/store.ts`) and one entry here.
 * No new form code, no new state wiring.
 */

/** Internal fields are never user-editable, so they cannot appear here. */
export type SettingsKey = keyof Omit<
  Settings,
  'ownerUserId' | 'statusMessageId' | 'configuredAt'
>;

export type FieldKind =
  | { type: 'guild' }
  | { type: 'channel' }
  | { type: 'channels' }
  | { type: 'roles' }
  | { type: 'containers' }
  | { type: 'boolean' }
  | { type: 'number'; min: number; max: number; step?: number; unit?: string }
  | { type: 'select'; options: { value: string; label: string }[] }
  | { type: 'text'; placeholder?: string };

export interface SettingField {
  key: SettingsKey;
  label: string;
  help?: string;
  kind: FieldKind;
  /** Channel and role pickers have nothing to show until a guild is chosen. */
  requiresGuild?: boolean;
  /** Only render when this predicate passes — used to hide inert options. */
  visibleWhen?: (settings: Settings) => boolean;
}

export interface SettingsGroup {
  id: string;
  title: string;
  description: string;
  fields: SettingField[];
}

export const SETTINGS_GROUPS: SettingsGroup[] = [
  {
    id: 'discord',
    title: 'Discord server & channels',
    description:
      'Which server this instance serves, and where the bot posts and takes commands.',
    fields: [
      {
        key: 'guildId',
        label: 'Discord server',
        help: 'Only servers the bot has been invited to appear here.',
        kind: { type: 'guild' },
      },
      {
        key: 'statusChannelId',
        label: 'Status channel',
        help: 'The bot keeps one auto-updating status message here.',
        kind: { type: 'channel' },
        requiresGuild: true,
      },
      {
        key: 'controlChannelId',
        label: 'Control channel',
        help: 'Where /ddc commands are accepted.',
        kind: { type: 'channel' },
        requiresGuild: true,
      },
      {
        key: 'restrictToControlChannel',
        label: 'Restrict commands to the control channel',
        help: 'Turn this off to allow commands in any channel the bot can see.',
        kind: { type: 'boolean' },
      },
      {
        key: 'additionalAllowedChannelIds',
        label: 'Extra allowed channels',
        help: 'Optional. Additional channels where commands work.',
        kind: { type: 'channels' },
        requiresGuild: true,
        visibleWhen: (settings) => settings.restrictToControlChannel,
      },
    ],
  },
  {
    id: 'roles',
    title: 'Roles & permissions',
    description:
      'A member with none of these roles has no access at all. The highest role wins.',
    fields: [
      {
        key: 'adminRoleIds',
        label: 'Admin roles',
        help: 'Full access, including these settings and the managed container list.',
        kind: { type: 'roles' },
        requiresGuild: true,
      },
      {
        key: 'operatorRoleIds',
        label: 'Operator roles',
        help: 'Start, stop, restart and read logs for managed containers.',
        kind: { type: 'roles' },
        requiresGuild: true,
      },
      {
        key: 'viewerRoleIds',
        label: 'Viewer roles',
        help: 'Read-only status.',
        kind: { type: 'roles' },
        requiresGuild: true,
      },
    ],
  },
  {
    id: 'status',
    title: 'Live status message',
    description: 'An embed in the status channel that the bot keeps up to date.',
    fields: [
      {
        key: 'statusMessageEnabled',
        label: 'Post a live status message',
        kind: { type: 'boolean' },
      },
      {
        key: 'statusRefreshSeconds',
        label: 'Refresh interval',
        help: 'How often the embed is updated. Lower means more Docker API calls.',
        kind: { type: 'number', min: 15, max: 3600, step: 15, unit: 'seconds' },
        visibleWhen: (settings) => settings.statusMessageEnabled,
      },
      {
        key: 'statusContainers',
        label: 'Containers to show',
        help: 'Leave empty to show every managed container.',
        kind: { type: 'containers' },
        visibleWhen: (settings) => settings.statusMessageEnabled,
      },
    ],
  },
  {
    id: 'limits',
    title: 'Limits & diagnostics',
    description: 'Guard rails and logging. The defaults suit most deployments.',
    fields: [
      {
        key: 'actionRateLimit',
        label: 'Action rate limit',
        help: 'Start/stop/restart actions allowed per user per minute.',
        kind: { type: 'number', min: 1, max: 1000, unit: 'per minute' },
      },
      {
        key: 'cacheTtlMs',
        label: 'Container list cache',
        help: 'Keeps refresh loops from hammering the Docker API.',
        kind: { type: 'number', min: 0, max: 60000, step: 500, unit: 'ms' },
      },
      {
        key: 'maxLogLines',
        label: 'Maximum log lines',
        help: 'Upper bound on any single log request.',
        kind: { type: 'number', min: 1, max: 5000, step: 10, unit: 'lines' },
      },
      {
        key: 'stopTimeoutSeconds',
        label: 'Stop grace period',
        help: 'How long Docker waits before killing a container.',
        kind: { type: 'number', min: 0, max: 600, unit: 'seconds' },
      },
      {
        key: 'logLevel',
        label: 'Log level',
        help: 'Applies immediately; no restart needed.',
        kind: {
          type: 'select',
          options: [
            { value: 'trace', label: 'trace — everything' },
            { value: 'debug', label: 'debug — requests and decisions' },
            { value: 'info', label: 'info — normal' },
            { value: 'warn', label: 'warn — problems only' },
            { value: 'error', label: 'error — failures only' },
          ],
        },
      },
      {
        key: 'selfContainerName',
        label: "This app's container name",
        help: 'Never controllable. Must match container_name in compose.yaml.',
        kind: { type: 'text', placeholder: 'ddc' },
      },
    ],
  },
];

/** Every editable key, used to build the patch sent to the server. */
export const EDITABLE_KEYS: SettingsKey[] = SETTINGS_GROUPS.flatMap((group) =>
  group.fields.map((field) => field.key),
);
