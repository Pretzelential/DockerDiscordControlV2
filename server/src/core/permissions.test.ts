import { describe, expect, it } from 'vitest';

import { DEFAULT_SETTINGS, type Settings } from '../settings/store.js';

import {
  allowedCommandChannels,
  can,
  channelAllowed,
  permissionsFor,
  resolveRole,
} from './permissions.js';

const ADMIN = '900000000000000001';
const OPERATOR = '900000000000000002';
const VIEWER = '900000000000000003';
const CONTROL = '910000000000000001';
const EXTRA = '910000000000000002';

function settings(overrides: Partial<Settings> = {}): Settings {
  return {
    ...DEFAULT_SETTINGS,
    guildId: '920000000000000001',
    adminRoleIds: [ADMIN],
    operatorRoleIds: [OPERATOR],
    viewerRoleIds: [VIEWER],
    ...overrides,
  };
}

describe('permissionsFor', () => {
  it('grants viewers read-only access', () => {
    expect(permissionsFor('viewer')).toEqual(['view']);
  });

  it('lets operators act but not administer', () => {
    expect(permissionsFor('operator')).toEqual(['view', 'logs', 'action']);
    expect(can('operator', 'manage')).toBe(false);
  });

  it('gives admins everything', () => {
    expect(permissionsFor('admin')).toEqual(['view', 'logs', 'action', 'manage']);
  });

  it('treats a missing role as no access', () => {
    expect(can(null, 'view')).toBe(false);
  });
});

describe('resolveRole', () => {
  it('maps a held role to its rank', () => {
    expect(resolveRole('u1', [OPERATOR], settings())).toBe('operator');
  });

  it('returns null when the user holds no mapped role', () => {
    expect(resolveRole('u1', ['999999999999999999'], settings())).toBeNull();
  });

  it('returns null for a member with no roles at all', () => {
    expect(resolveRole('u1', [], settings())).toBeNull();
  });

  it('picks the most privileged of several mapped roles', () => {
    expect(resolveRole('u1', [VIEWER, ADMIN, OPERATOR], settings())).toBe('admin');
  });

  it('keeps the owner an admin even with no roles, so nobody can be locked out', () => {
    const config = settings({ ownerUserId: 'owner-1', adminRoleIds: [] });
    expect(resolveRole('owner-1', [], config)).toBe('admin');
    expect(resolveRole('someone-else', [], config)).toBeNull();
  });

  it('does not treat an unset owner as matching an empty user id', () => {
    expect(resolveRole('', [], settings({ ownerUserId: null }))).toBeNull();
  });
});

describe('channelAllowed', () => {
  it('allows any channel when the restriction is off', () => {
    const config = settings({ restrictToControlChannel: false, controlChannelId: CONTROL });
    expect(channelAllowed('some-other-channel', config)).toBe(true);
  });

  it('allows the control channel and refuses others', () => {
    const config = settings({ restrictToControlChannel: true, controlChannelId: CONTROL });
    expect(channelAllowed(CONTROL, config)).toBe(true);
    expect(channelAllowed('another', config)).toBe(false);
  });

  it('honours additional allowed channels', () => {
    const config = settings({
      restrictToControlChannel: true,
      controlChannelId: CONTROL,
      additionalAllowedChannelIds: [EXTRA],
    });
    expect(channelAllowed(EXTRA, config)).toBe(true);
  });

  it('does not lock everything out before a channel is configured', () => {
    const config = settings({ restrictToControlChannel: true, controlChannelId: null });
    expect(channelAllowed('anywhere', config)).toBe(true);
  });

  it('refuses a null channel once a control channel exists', () => {
    const config = settings({ restrictToControlChannel: true, controlChannelId: CONTROL });
    expect(channelAllowed(null, config)).toBe(false);
  });
});

describe('allowedCommandChannels', () => {
  const STATUS = '910000000000000003';

  it('includes the status channel, so the bot honours the button it posts there', () => {
    const config = settings({ controlChannelId: CONTROL, statusChannelId: STATUS });
    expect(allowedCommandChannels(config)).toEqual([CONTROL, STATUS]);
  });

  it('includes extra channels and drops duplicates and nulls', () => {
    const config = settings({
      controlChannelId: CONTROL,
      statusChannelId: null,
      additionalAllowedChannelIds: [CONTROL, EXTRA],
    });
    expect(allowedCommandChannels(config)).toEqual([CONTROL, EXTRA]);
  });

  it('is empty when nothing is configured', () => {
    expect(allowedCommandChannels(settings())).toEqual([]);
  });
});

describe('channelAllowed with a status channel', () => {
  const STATUS = '910000000000000003';

  it('allows /ddc status in the status channel', () => {
    // Regression: setting a control channel used to refuse every other channel,
    // including the status channel the bot itself posts into.
    const config = settings({
      restrictToControlChannel: true,
      controlChannelId: CONTROL,
      statusChannelId: STATUS,
    });

    expect(channelAllowed(STATUS, config)).toBe(true);
    expect(channelAllowed(CONTROL, config)).toBe(true);
    expect(channelAllowed('somewhere-else', config)).toBe(false);
  });
});
