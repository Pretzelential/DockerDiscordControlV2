import { z } from 'zod';

import type { Db } from '../db/index.js';
import type { Logger } from '../logger.js';

/**
 * Runtime settings. Persisted as a single JSON row in SQLite and edited from the
 * web UI by admins — this is the app's real configuration surface, not .env.
 *
 * Adding a field: give it a default and it migrates itself, because reads always
 * re-parse stored JSON through the schema.
 */

const SNOWFLAKE = /^\d{17,20}$/;

const snowflake = z.string().regex(SNOWFLAKE, 'must be a Discord id (17-20 digits)');
const nullableSnowflake = snowflake.nullable().default(null);
const snowflakeArray = z.array(snowflake).max(50).default([]);

/** Docker container names: what the daemon itself accepts. */
const containerName = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/, 'not a valid container name');

/** Fields an admin can change from the UI. */
export const EditableSettingsSchema = z.object({
  // --- Discord wiring -------------------------------------------------------
  /** The one guild this instance serves. Chosen from a dropdown in the UI. */
  guildId: nullableSnowflake,
  /** Bot posts an auto-updating status embed here. */
  statusChannelId: nullableSnowflake,
  /** Control commands are accepted here. */
  controlChannelId: nullableSnowflake,
  /** Extra channels allowed beyond the control channel. */
  additionalAllowedChannelIds: snowflakeArray,
  /** When true, control commands outside the allowed channels are refused. */
  restrictToControlChannel: z.boolean().default(true),

  // --- Role mappings --------------------------------------------------------
  adminRoleIds: snowflakeArray,
  operatorRoleIds: snowflakeArray,
  viewerRoleIds: snowflakeArray,

  // --- Live status message --------------------------------------------------
  statusMessageEnabled: z.boolean().default(false),
  statusRefreshSeconds: z.number().int().min(15).max(3600).default(60),
  /** Empty means "every managed container". */
  statusContainers: z.array(containerName).max(100).default([]),

  // --- Limits & diagnostics -------------------------------------------------
  /** Start/stop/restart actions allowed per user per minute. */
  actionRateLimit: z.number().int().min(1).max(1000).default(10),
  /** Container listing cache, in ms. Keeps refresh loops off the Docker API. */
  cacheTtlMs: z.number().int().min(0).max(60_000).default(3000),
  maxLogLines: z.number().int().min(1).max(5000).default(200),
  /** Grace period passed to `docker stop`. */
  stopTimeoutSeconds: z.number().int().min(0).max(600).default(10),
  logLevel: z.enum(['trace', 'debug', 'info', 'warn', 'error']).default('info'),
  /** This app's own container. Excluded from every action, always. */
  selfContainerName: containerName.default('ddc'),
});

export type EditableSettings = z.infer<typeof EditableSettingsSchema>;

/** Internal bookkeeping the UI never writes directly. */
const InternalSettingsSchema = z.object({
  /** Set once, during first-run claim. Always an admin, regardless of roles. */
  ownerUserId: nullableSnowflake,
  /** Id of the status embed we keep editing, so we don't spam new messages. */
  statusMessageId: nullableSnowflake,
  configuredAt: z.number().nullable().default(null),
});

export const SettingsSchema = EditableSettingsSchema.extend(InternalSettingsSchema.shape);
export type Settings = z.infer<typeof SettingsSchema>;

export const DEFAULT_SETTINGS: Settings = SettingsSchema.parse({});

/**
 * Zod 4's `.partial()` keeps each field's `.default()`, so a key the client did
 * not send gets *filled in* rather than left alone. Every field here has a
 * default, which turned each partial update into a full overwrite: saving one
 * setting silently reset all the others (guildId -> null, roles -> []).
 *
 * Unwrapping the defaults first makes "absent" mean absent. Constraints on the
 * inner type survive, and `null` stays explicitly settable so a channel can
 * still be cleared.
 */
function stripDefaults(shape: z.ZodRawShape): z.ZodRawShape {
  return Object.fromEntries(
    Object.entries(shape).map(([key, field]) => [
      key,
      field instanceof z.ZodDefault ? field.unwrap() : field,
    ]),
  );
}

/** A PUT may send any subset; unknown keys are rejected loudly. */
export type SettingsPatch = Partial<EditableSettings>;

export const SettingsPatchSchema = z
  .strictObject(stripDefaults(EditableSettingsSchema.shape))
  .partial() as unknown as z.ZodType<SettingsPatch>;

export type SettingsListener = (next: Settings, previous: Settings) => void;

/** Tolerates a corrupt or non-object settings row rather than throwing at boot. */
function parseJsonObject(text: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export class SettingsStore {
  private current: Settings;
  private readonly listeners = new Set<SettingsListener>();

  constructor(
    private readonly db: Db,
    private readonly log: Logger,
    seed: Partial<EditableSettings> = {},
  ) {
    const stored = db.readSettingsJson();

    if (stored === null) {
      this.current = SettingsSchema.parse(seed);
      db.writeSettingsJson(JSON.stringify(this.current), null);
      log.info('settings initialised with defaults');
      return;
    }

    const raw = parseJsonObject(stored);
    const parsed = SettingsSchema.safeParse(raw);
    if (parsed.success) {
      this.current = parsed.data;
      return;
    }

    // Never refuse to boot over a bad settings row: drop only the fields that
    // failed so schema defaults take over and an admin can log in and fix them.
    log.error(
      { issues: parsed.error.issues },
      'stored settings failed validation; unreadable fields reset to defaults',
    );
    for (const issue of parsed.error.issues) {
      const key = issue.path[0];
      if (typeof key === 'string') delete raw[key];
    }
    this.current = SettingsSchema.parse(raw);
    db.writeSettingsJson(JSON.stringify(this.current), null);
  }

  get(): Settings {
    return this.current;
  }

  /**
   * True once the instance is usable: a guild is selected and at least one
   * admin role is mapped, so role-based auth can actually resolve someone.
   */
  isConfigured(): boolean {
    return this.current.guildId !== null && this.current.adminRoleIds.length > 0;
  }

  onChange(listener: SettingsListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  update(patch: SettingsPatch, actorId: string | null): Settings {
    // Apply only keys that are actually present. Belt and braces against a
    // schema regression handing us `undefined` for untouched fields, which a
    // plain spread would happily write over real values.
    const next = { ...this.current };
    for (const [key, value] of Object.entries(patch)) {
      if (value !== undefined) (next as Record<string, unknown>)[key] = value;
    }
    return this.commit(next, actorId);
  }

  /** For fields the UI does not own (owner claim, status message bookkeeping). */
  updateInternal(patch: Partial<z.infer<typeof InternalSettingsSchema>>, actorId: string | null): Settings {
    return this.commit({ ...this.current, ...patch }, actorId);
  }

  private commit(candidate: Settings, actorId: string | null): Settings {
    const next = SettingsSchema.parse(candidate);
    const previous = this.current;

    if (JSON.stringify(next) === JSON.stringify(previous)) return previous;

    this.current = next;
    this.db.writeSettingsJson(JSON.stringify(next), actorId);

    for (const listener of this.listeners) {
      try {
        listener(next, previous);
      } catch (error) {
        this.log.error({ err: error }, 'settings listener failed');
      }
    }
    return next;
  }
}

/** Field names whose change must invalidate every existing web session. */
export const SESSION_INVALIDATING_FIELDS: readonly (keyof EditableSettings)[] = [
  'guildId',
  'adminRoleIds',
  'operatorRoleIds',
  'viewerRoleIds',
];

export function requiresSessionReset(next: Settings, previous: Settings): boolean {
  return SESSION_INVALIDATING_FIELDS.some(
    (field) => JSON.stringify(next[field]) !== JSON.stringify(previous[field]),
  );
}
