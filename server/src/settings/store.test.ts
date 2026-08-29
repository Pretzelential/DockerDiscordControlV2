import { afterEach, describe, expect, it, vi } from 'vitest';

import { Db } from '../db/index.js';
import { createLogger } from '../logger.js';

import { SettingsPatchSchema, SettingsStore, requiresSessionReset } from './store.js';

const GUILD = '100000000000000001';
const ROLE = '200000000000000001';
const CHANNEL = '300000000000000001';

const log = createLogger('silent', false);
let open: Db[] = [];

function makeStore(seed = {}): { db: Db; store: SettingsStore } {
  const db = new Db(':memory:');
  open.push(db);
  return { db, store: new SettingsStore(db, log, seed) };
}

afterEach(() => {
  for (const db of open) db.close();
  open = [];
});

describe('SettingsStore', () => {
  it('starts from defaults and persists them', () => {
    const { db, store } = makeStore();

    expect(store.get().guildId).toBeNull();
    expect(store.get().actionRateLimit).toBe(10);
    expect(db.readSettingsJson()).not.toBeNull();
  });

  it('applies a seed from boot env on first run', () => {
    const { store } = makeStore({ selfContainerName: 'my-ddc' });
    expect(store.get().selfContainerName).toBe('my-ddc');
  });

  it('reloads what was written', () => {
    const { db, store } = makeStore();
    store.update({ guildId: GUILD, statusRefreshSeconds: 120 }, 'admin-1');

    const reopened = new SettingsStore(db, log);
    expect(reopened.get().guildId).toBe(GUILD);
    expect(reopened.get().statusRefreshSeconds).toBe(120);
  });

  it('is unconfigured until both a guild and an admin role exist', () => {
    const { store } = makeStore();
    expect(store.isConfigured()).toBe(false);

    store.update({ guildId: GUILD }, null);
    expect(store.isConfigured()).toBe(false);

    store.update({ adminRoleIds: [ROLE] }, null);
    expect(store.isConfigured()).toBe(true);
  });

  it('notifies listeners with both the new and previous values', () => {
    const { store } = makeStore();
    const listener = vi.fn();
    store.onChange(listener);

    store.update({ actionRateLimit: 25 }, null);

    expect(listener).toHaveBeenCalledTimes(1);
    const [next, previous] = listener.mock.calls[0]!;
    expect(next.actionRateLimit).toBe(25);
    expect(previous.actionRateLimit).toBe(10);
  });

  it('does not notify when nothing actually changed', () => {
    const { store } = makeStore();
    const listener = vi.fn();
    store.onChange(listener);

    store.update({ actionRateLimit: 10 }, null);
    expect(listener).not.toHaveBeenCalled();
  });

  it('stops notifying after unsubscribe', () => {
    const { store } = makeStore();
    const listener = vi.fn();
    store.onChange(listener)();

    store.update({ actionRateLimit: 42 }, null);
    expect(listener).not.toHaveBeenCalled();
  });

  it('survives one listener throwing', () => {
    const { store } = makeStore();
    const second = vi.fn();

    store.onChange(() => {
      throw new Error('boom');
    });
    store.onChange(second);

    expect(() => store.update({ actionRateLimit: 11 }, null)).not.toThrow();
    expect(second).toHaveBeenCalled();
  });

  it('recovers from a corrupt stored row instead of refusing to boot', () => {
    const db = new Db(':memory:');
    open.push(db);
    db.writeSettingsJson('{"actionRateLimit": "not a number", "guildId": "' + GUILD + '"}', null);

    const store = new SettingsStore(db, log);

    // The bad field falls back to its default; the good one is kept.
    expect(store.get().actionRateLimit).toBe(10);
    expect(store.get().guildId).toBe(GUILD);
  });

  it('recovers from JSON that is not even an object', () => {
    const db = new Db(':memory:');
    open.push(db);
    db.writeSettingsJson('not json at all', null);

    expect(new SettingsStore(db, log).get().actionRateLimit).toBe(10);
  });

  it('keeps internal fields out of the editable patch schema', () => {
    const rejected = SettingsPatchSchema.safeParse({ ownerUserId: '999999999999999999' });
    expect(rejected.success).toBe(false);
  });

  it('rejects values outside their allowed range', () => {
    expect(SettingsPatchSchema.safeParse({ statusRefreshSeconds: 5 }).success).toBe(false);
    expect(SettingsPatchSchema.safeParse({ actionRateLimit: 0 }).success).toBe(false);
    expect(SettingsPatchSchema.safeParse({ guildId: 'nope' }).success).toBe(false);
  });

  it('accepts a valid partial patch', () => {
    expect(SettingsPatchSchema.safeParse({ statusMessageEnabled: true }).success).toBe(true);
  });

  it('parses a patch down to ONLY the keys that were sent', () => {
    // Regression, and the single most important assertion in this file.
    // Zod 4's `.partial()` keeps each field's `.default()`, so this used to
    // return all 17 keys — and `update()` then wrote those defaults over every
    // setting the user had not touched.
    const parsed = SettingsPatchSchema.parse({ logLevel: 'debug' });
    expect(Object.keys(parsed)).toEqual(['logLevel']);
  });

  it('still lets a channel be cleared with an explicit null', () => {
    const parsed = SettingsPatchSchema.parse({ statusChannelId: null });
    expect(parsed).toEqual({ statusChannelId: null });
  });

  it('leaves every untouched setting alone when patching one field', () => {
    const { store } = makeStore();
    store.update(
      {
        guildId: GUILD,
        controlChannelId: CHANNEL,
        adminRoleIds: [ROLE],
        selfContainerName: 'my-ddc',
      },
      null,
    );

    store.update({ logLevel: 'debug' }, null);

    const after = store.get();
    expect(after.logLevel).toBe('debug');
    expect(after.guildId).toBe(GUILD);
    expect(after.controlChannelId).toBe(CHANNEL);
    expect(after.adminRoleIds).toEqual([ROLE]);
    expect(after.selfContainerName).toBe('my-ddc');
    expect(store.isConfigured()).toBe(true);
  });

  it('ignores explicitly undefined values rather than writing over real ones', () => {
    const { store } = makeStore();
    store.update({ guildId: GUILD }, null);

    store.update({ guildId: undefined, logLevel: 'warn' }, null);

    expect(store.get().guildId).toBe(GUILD);
    expect(store.get().logLevel).toBe('warn');
  });

  it('sets the owner only through the internal path', () => {
    const { store } = makeStore();
    store.updateInternal({ ownerUserId: '999999999999999999' }, null);
    expect(store.get().ownerUserId).toBe('999999999999999999');
  });
});

describe('requiresSessionReset', () => {
  it('is true when role mappings change', () => {
    const { store } = makeStore();
    const before = store.get();
    const after = store.update({ operatorRoleIds: [ROLE] }, null);

    expect(requiresSessionReset(after, before)).toBe(true);
  });

  it('is true when the guild changes', () => {
    const { store } = makeStore();
    const before = store.get();
    const after = store.update({ guildId: GUILD }, null);

    expect(requiresSessionReset(after, before)).toBe(true);
  });

  it('is false for unrelated settings', () => {
    const { store } = makeStore();
    const before = store.get();
    const after = store.update({ maxLogLines: 500 }, null);

    expect(requiresSessionReset(after, before)).toBe(false);
  });
});
