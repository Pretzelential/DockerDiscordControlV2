import { afterEach, describe, expect, it } from 'vitest';

import { createHarness, type Harness } from '../test/harness.js';

import type { Actor } from './service.js';

const OPERATOR: Actor = { id: 'user-1', name: 'op', source: 'discord' };

let harness: Harness | null = null;

function setup(options: Parameters<typeof createHarness>[0]) {
  harness = createHarness(options);
  return harness;
}

afterEach(() => {
  harness?.close();
  harness = null;
});

describe('DockerService.list', () => {
  it('flags containers on the allowlist as managed', async () => {
    const { docker } = setup({
      containers: [{ name: 'web' }, { name: 'db' }, { name: 'cache' }],
      managed: ['web', 'db'],
    });

    const containers = await docker.list();
    expect(containers.map((c) => c.name)).toEqual(['cache', 'db', 'web']);
    expect(containers.filter((c) => c.managed).map((c) => c.name)).toEqual(['db', 'web']);
  });

  it('marks its own container and never treats it as managed', async () => {
    const { docker } = setup({
      containers: [{ name: 'ddc' }, { name: 'web' }],
      // Even if an admin somehow gets it onto the list.
      managed: ['ddc', 'web'],
      settings: { selfContainerName: 'ddc' },
    });

    const own = (await docker.list()).find((c) => c.name === 'ddc');
    expect(own?.isSelf).toBe(true);
    expect(own?.managed).toBe(false);
  });

  it('parses health out of the Docker status string', async () => {
    const { docker } = setup({
      containers: [
        { name: 'a', status: 'Up 2 hours (healthy)' },
        { name: 'b', status: 'Up 1 minute (health: starting)' },
        { name: 'c', status: 'Up 5 days (unhealthy)' },
        { name: 'd', status: 'Up 3 hours' },
      ],
    });

    const byName = new Map((await docker.list()).map((c) => [c.name, c.health]));
    expect(byName.get('a')).toBe('healthy');
    expect(byName.get('b')).toBe('starting');
    expect(byName.get('c')).toBe('unhealthy');
    expect(byName.get('d')).toBe('none');
  });

  it('serves a cached list, and refreshes when forced', async () => {
    const { docker, dockerStub } = setup({
      containers: [{ name: 'web' }],
      settings: { cacheTtlMs: 60_000 },
    });

    await docker.list();
    dockerStub.setContainers([{ name: 'web' }, { name: 'new' }]);

    expect(await docker.list()).toHaveLength(1);
    expect(await docker.list(true)).toHaveLength(2);
  });

  it('shares one Docker call between concurrent callers', async () => {
    const { docker } = setup({ containers: [{ name: 'web' }] });

    const [a, b, c] = await Promise.all([docker.list(), docker.list(), docker.list()]);
    expect(a).toBe(b);
    expect(b).toBe(c);
  });
});

describe('DockerService.act guards', () => {
  it('starts a managed container', async () => {
    const { docker, dockerStub } = setup({
      containers: [{ name: 'web', state: 'exited' }],
      managed: ['web'],
    });

    const result = await docker.act('web', 'start', OPERATOR);
    expect(result).toMatchObject({ container: 'web', action: 'start', changed: true });
    expect(dockerStub.calls).toEqual(['start:web']);
  });

  it('refuses a container that is not on the allowlist', async () => {
    const { docker, dockerStub } = setup({ containers: [{ name: 'web' }], managed: [] });

    await expect(docker.act('web', 'stop', OPERATOR)).rejects.toThrow(/not on the managed list/);
    expect(dockerStub.calls).toEqual([]);
  });

  it('refuses to stop its own container even when managed', async () => {
    const { docker, dockerStub } = setup({
      containers: [{ name: 'ddc' }],
      managed: ['ddc'],
      settings: { selfContainerName: 'ddc' },
    });

    await expect(docker.act('ddc', 'stop', OPERATOR)).rejects.toThrow(
      /DockerDiscordControl itself/,
    );
    expect(dockerStub.calls).toEqual([]);
  });

  it('reports an unknown container as not found', async () => {
    const { docker } = setup({ containers: [{ name: 'web' }], managed: ['web'] });
    await expect(docker.act('ghost', 'start', OPERATOR)).rejects.toThrow(/No container named/);
  });

  it('treats Docker 304 as "already in that state" rather than an error', async () => {
    const { docker, dockerStub } = setup({
      containers: [{ name: 'web', state: 'running' }],
      managed: ['web'],
    });

    dockerStub.failNextWith(304);
    const result = await docker.act('web', 'start', OPERATOR);

    expect(result.changed).toBe(false);
    expect(result.message).toMatch(/already running/);
  });

  it('surfaces a real Docker failure', async () => {
    const { docker, dockerStub } = setup({ containers: [{ name: 'web' }], managed: ['web'] });

    dockerStub.failNextWith(500);
    await expect(docker.act('web', 'restart', OPERATOR)).rejects.toThrow(/Docker refused/);
  });

  it('rate limits per user and lets a different user through', async () => {
    const { docker } = setup({
      containers: [{ name: 'web' }],
      managed: ['web'],
      settings: { actionRateLimit: 2 },
    });

    await docker.act('web', 'restart', OPERATOR);
    await docker.act('web', 'restart', OPERATOR);

    await expect(docker.act('web', 'restart', OPERATOR)).rejects.toThrow(/Rate limit reached/);
    await expect(
      docker.act('web', 'restart', { id: 'user-2', name: 'other', source: 'web' }),
    ).resolves.toMatchObject({ changed: true });
  });
});

describe('audit trail', () => {
  it('records allowed actions', async () => {
    const { docker, db } = setup({ containers: [{ name: 'web' }], managed: ['web'] });
    await docker.act('web', 'restart', OPERATOR);

    const [entry] = db.listAudit(10);
    expect(entry).toMatchObject({ action: 'restart', target: 'web', ok: true, source: 'discord' });
  });

  it('records refusals too, so denied attempts are visible', async () => {
    const { docker, db } = setup({ containers: [{ name: 'web' }], managed: [] });
    await expect(docker.act('web', 'stop', OPERATOR)).rejects.toThrow();

    const [entry] = db.listAudit(10);
    expect(entry).toMatchObject({ action: 'stop', target: 'web', ok: false });
    expect(entry?.detail).toMatch(/not on the managed list/);
  });
});

describe('DockerService.logs', () => {
  it('returns lines for a managed container', async () => {
    const { docker } = setup({ containers: [{ name: 'web' }], managed: ['web'] });
    expect(await docker.logs('web', 10, OPERATOR)).toEqual(['hello from the container']);
  });

  it('refuses logs for an unmanaged container', async () => {
    const { docker } = setup({ containers: [{ name: 'web' }], managed: [] });
    await expect(docker.logs('web', 10, OPERATOR)).rejects.toThrow(/not on the managed list/);
  });

  it('clamps the request to the configured maximum', async () => {
    const { docker, db } = setup({
      containers: [{ name: 'web' }],
      managed: ['web'],
      settings: { maxLogLines: 5 },
    });

    await docker.logs('web', 5000, OPERATOR);

    const [entry] = db.listAudit(1);
    expect(entry?.detail).toBe('tail=5');
  });
});
