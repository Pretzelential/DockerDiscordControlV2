import { describe, expect, it } from 'vitest';

import { loadBootConfig, parseDockerHost } from './config.js';

const VALID: NodeJS.ProcessEnv = {
  DISCORD_BOT_TOKEN: 'token',
  DISCORD_CLIENT_ID: '400000000000000001',
  DISCORD_CLIENT_SECRET: 'secret',
  SESSION_SECRET: 'x'.repeat(32),
};

describe('parseDockerHost', () => {
  it('reads a tcp socket-proxy address', () => {
    expect(parseDockerHost('tcp://dockerproxy:2375')).toEqual({
      kind: 'tcp',
      host: 'dockerproxy',
      port: 2375,
      protocol: 'http',
    });
  });

  it('defaults the port per scheme', () => {
    expect(parseDockerHost('tcp://host')).toMatchObject({ port: 2375, protocol: 'http' });
    expect(parseDockerHost('https://host')).toMatchObject({ port: 2376, protocol: 'https' });
  });

  it('accepts a unix socket in both spellings', () => {
    const expected = { kind: 'socket', socketPath: '/var/run/docker.sock' };
    expect(parseDockerHost('unix:///var/run/docker.sock')).toEqual(expected);
    expect(parseDockerHost('/var/run/docker.sock')).toEqual(expected);
  });

  it('unwraps a bracketed IPv6 host', () => {
    expect(parseDockerHost('tcp://[::1]:2375')).toMatchObject({ host: '::1', port: 2375 });
  });

  it('rejects nonsense rather than silently defaulting', () => {
    expect(() => parseDockerHost('not-a-host')).toThrow(/not understood/);
  });
});

describe('loadBootConfig', () => {
  it('derives PUBLIC_URL from PORT so changing the port needs one edit', () => {
    const config = loadBootConfig({ ...VALID, PORT: '9750' });
    expect(config.PORT).toBe(9750);
    expect(config.publicUrl).toBe('http://localhost:9750');
    expect(config.oauthRedirectUri).toBe('http://localhost:9750/api/auth/callback');
  });

  it('honours an explicit PUBLIC_URL and strips trailing slashes', () => {
    const config = loadBootConfig({ ...VALID, PUBLIC_URL: 'https://ddc.example.com/' });
    expect(config.publicUrl).toBe('https://ddc.example.com');
    expect(config.oauthRedirectUri).toBe('https://ddc.example.com/api/auth/callback');
  });

  it('does not require a guild id — that is configured in the web UI', () => {
    expect(() => loadBootConfig(VALID)).not.toThrow();
  });

  it('rejects a session secret that is too short to sign cookies safely', () => {
    expect(() => loadBootConfig({ ...VALID, SESSION_SECRET: 'short' })).toThrow(
      /at least 32 characters/,
    );
  });

  it('names the missing variable when a credential is absent', () => {
    const { DISCORD_BOT_TOKEN: _omitted, ...rest } = VALID;
    expect(() => loadBootConfig(rest)).toThrow(/DISCORD_BOT_TOKEN/);
  });

  it('rejects a client id that is not a snowflake', () => {
    expect(() => loadBootConfig({ ...VALID, DISCORD_CLIENT_ID: 'abc' })).toThrow(
      /DISCORD_CLIENT_ID/,
    );
  });

  it('parses boolean-ish values for TRUST_PROXY', () => {
    expect(loadBootConfig({ ...VALID, TRUST_PROXY: 'yes' }).TRUST_PROXY).toBe(true);
    expect(loadBootConfig({ ...VALID, TRUST_PROXY: 'false' }).TRUST_PROXY).toBe(false);
    expect(loadBootConfig(VALID).TRUST_PROXY).toBe(false);
  });

  it('puts the database inside DATA_DIR', () => {
    expect(loadBootConfig({ ...VALID, DATA_DIR: '/data/' }).databasePath).toBe('/data/ddc.sqlite');
  });

  it('rejects a port outside the valid range', () => {
    expect(() => loadBootConfig({ ...VALID, PORT: '99999' })).toThrow(/PORT/);
  });
});
