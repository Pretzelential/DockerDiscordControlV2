import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { CONFIGURED, createHarness, loginAs, type Harness } from '../test/harness.js';

import { createApp } from './app.js';

let harness: Harness;
let app: ReturnType<typeof createApp>;

beforeEach(() => {
  harness = createHarness({
    containers: [{ name: 'web' }, { name: 'db' }, { name: 'ddc' }],
    managed: ['web', 'db'],
    settings: CONFIGURED,
  });
  app = createApp(harness.ctx);
});

afterEach(() => {
  harness.close();
});

describe('GET /api/health', () => {
  it('answers without authentication', async () => {
    const response = await request(app).get('/api/health').expect(200);
    expect(response.body).toMatchObject({ ok: true, configured: true, bot: true });
  });
});

describe('authentication', () => {
  it('rejects an anonymous request for containers', async () => {
    const response = await request(app).get('/api/containers').expect(401);
    expect(response.body.error).toBe('unauthorized');
  });

  it('ignores a cookie that is not properly signed', async () => {
    await request(app)
      .get('/api/containers')
      .set('Cookie', 'ddc_session=forged-token')
      .expect(401);
  });

  it('returns the current user for a valid session', async () => {
    const response = await request(app)
      .get('/api/me')
      .set('Cookie', loginAs(harness, 'operator'))
      .expect(200);

    expect(response.body.user).toMatchObject({ role: 'operator', permissions: ['view', 'logs', 'action'] });
  });

  it('clears the session on logout', async () => {
    const cookie = loginAs(harness, 'admin');
    await request(app).post('/api/auth/logout').set('Cookie', cookie).expect(200);
    await request(app).get('/api/me').set('Cookie', cookie).expect(401);
  });
});

describe('GET /api/containers', () => {
  it('shows a viewer only the managed containers', async () => {
    const response = await request(app)
      .get('/api/containers')
      .set('Cookie', loginAs(harness, 'viewer'))
      .expect(200);

    expect(response.body.containers.map((c: { name: string }) => c.name)).toEqual(['db', 'web']);
    expect(response.body.totalDiscovered).toBe(3);
  });

  it('shows an admin everything, so they can extend the allowlist', async () => {
    const response = await request(app)
      .get('/api/containers')
      .set('Cookie', loginAs(harness, 'admin'))
      .expect(200);

    expect(response.body.containers.map((c: { name: string }) => c.name)).toEqual([
      'db',
      'ddc',
      'web',
    ]);
  });
});

describe('container actions', () => {
  it('lets an operator restart a managed container', async () => {
    const response = await request(app)
      .post('/api/containers/web/actions/restart')
      .set('Cookie', loginAs(harness, 'operator'))
      .expect(200);

    expect(response.body).toMatchObject({ container: 'web', action: 'restart', changed: true });
    expect(harness.dockerStub.calls).toEqual(['restart:web']);
  });

  it('refuses a viewer', async () => {
    await request(app)
      .post('/api/containers/web/actions/stop')
      .set('Cookie', loginAs(harness, 'viewer'))
      .expect(403);

    expect(harness.dockerStub.calls).toEqual([]);
  });

  it('refuses an unmanaged container even for an admin', async () => {
    const response = await request(app)
      .post('/api/containers/ddc/actions/stop')
      .set('Cookie', loginAs(harness, 'admin'))
      .expect(403);

    expect(response.body.message).toMatch(/DockerDiscordControl itself/);
  });

  it('rejects an unknown action', async () => {
    await request(app)
      .post('/api/containers/web/actions/destroy')
      .set('Cookie', loginAs(harness, 'operator'))
      .expect(400);
  });

  it('rejects a container name that could not be a container', async () => {
    await request(app)
      .post('/api/containers/..%2Fetc/actions/stop')
      .set('Cookie', loginAs(harness, 'operator'))
      .expect(400);
  });

  it('returns 429 with Retry-After once the rate limit is hit', async () => {
    harness.settings.update({ actionRateLimit: 1 }, null);
    const cookie = loginAs(harness, 'operator');

    await request(app).post('/api/containers/web/actions/restart').set('Cookie', cookie).expect(200);
    const limited = await request(app)
      .post('/api/containers/web/actions/restart')
      .set('Cookie', cookie)
      .expect(429);

    expect(limited.headers['retry-after']).toBeDefined();
  });
});

describe('logs', () => {
  it('returns log lines to an operator', async () => {
    const response = await request(app)
      .get('/api/containers/web/logs?lines=5')
      .set('Cookie', loginAs(harness, 'operator'))
      .expect(200);

    expect(response.body.lines).toEqual(['hello from the container']);
  });

  it('refuses a viewer, who has no logs permission', async () => {
    await request(app)
      .get('/api/containers/web/logs')
      .set('Cookie', loginAs(harness, 'viewer'))
      .expect(403);
  });

  it('rejects a non-numeric line count', async () => {
    await request(app)
      .get('/api/containers/web/logs?lines=all')
      .set('Cookie', loginAs(harness, 'operator'))
      .expect(400);
  });
});

describe('settings', () => {
  it('is admin-only', async () => {
    await request(app).get('/api/settings').set('Cookie', loginAs(harness, 'operator')).expect(403);
    await request(app).get('/api/settings').set('Cookie', loginAs(harness, 'admin')).expect(200);
  });

  it('exposes the redirect URI to register with Discord', async () => {
    const response = await request(app)
      .get('/api/settings')
      .set('Cookie', loginAs(harness, 'admin'))
      .expect(200);

    expect(response.body.environment.oauthRedirectUri).toBe(
      'http://localhost:9999/api/auth/callback',
    );
  });

  it('applies a valid patch', async () => {
    const response = await request(app)
      .put('/api/settings')
      .set('Cookie', loginAs(harness, 'admin'))
      .send({ statusRefreshSeconds: 300, statusMessageEnabled: true })
      .expect(200);

    expect(response.body.settings.statusRefreshSeconds).toBe(300);
    expect(harness.settings.get().statusMessageEnabled).toBe(true);
  });

  it('rejects an out-of-range value and changes nothing', async () => {
    await request(app)
      .put('/api/settings')
      .set('Cookie', loginAs(harness, 'admin'))
      .send({ statusRefreshSeconds: 1 })
      .expect(400);

    expect(harness.settings.get().statusRefreshSeconds).toBe(60);
  });

  it('rejects an unknown setting rather than ignoring it', async () => {
    await request(app)
      .put('/api/settings')
      .set('Cookie', loginAs(harness, 'admin'))
      .send({ someTypo: true })
      .expect(400);
  });

  it('does not reset untouched settings when saving one field', async () => {
    // Regression: a one-field PUT used to overwrite every other setting with
    // its default, silently unconfiguring the instance and returning 200 OK.
    const admin = loginAs(harness, 'admin');

    await request(app)
      .put('/api/settings')
      .set('Cookie', admin)
      .send({ maxLogLines: 250 })
      .expect(200);

    const after = await request(app).get('/api/settings').set('Cookie', admin).expect(200);

    expect(after.body.settings.maxLogLines).toBe(250);
    expect(after.body.settings.guildId).toBe(CONFIGURED.guildId);
    expect(after.body.settings.adminRoleIds).toEqual(CONFIGURED.adminRoleIds);
    expect(after.body.settings.controlChannelId).toBe(CONFIGURED.controlChannelId);
    expect(after.body.configured).toBe(true);
  });

  it('does not sign anybody out when the change is unrelated to roles', async () => {
    const admin = loginAs(harness, 'admin');
    const operator = loginAs(harness, 'operator');

    const response = await request(app)
      .put('/api/settings')
      .set('Cookie', admin)
      .send({ maxLogLines: 300 })
      .expect(200);

    expect(response.body.signedOutOthers).toBe(0);
    await request(app).get('/api/me').set('Cookie', operator).expect(200);
  });

  it('audits only the settings that actually changed', async () => {
    const admin = loginAs(harness, 'admin');

    await request(app)
      .put('/api/settings')
      .set('Cookie', admin)
      .send({ maxLogLines: 275 })
      .expect(200);

    const audit = await request(app).get('/api/audit').set('Cookie', admin).expect(200);
    const entry = audit.body.entries.find(
      (row: { action: string }) => row.action === 'settings.update',
    );
    expect(entry.detail).toBe('maxLogLines');
  });

  it('tells the caller WHICH setting was rejected', async () => {
    const response = await request(app)
      .put('/api/settings')
      .set('Cookie', loginAs(harness, 'admin'))
      .send({ statusRefreshSeconds: 1 })
      .expect(400);

    expect(response.body.message).toMatch(/invalid/i);
    expect(response.body.detail).toMatch(/statusRefreshSeconds/);
  });

  it('clears a channel when sent an explicit null', async () => {
    const admin = loginAs(harness, 'admin');

    await request(app)
      .put('/api/settings')
      .set('Cookie', admin)
      .send({ statusChannelId: null })
      .expect(200);

    const after = await request(app).get('/api/settings').set('Cookie', admin).expect(200);
    expect(after.body.settings.statusChannelId).toBeNull();
    // ...without taking the control channel with it.
    expect(after.body.settings.controlChannelId).toBe(CONFIGURED.controlChannelId);
  });

  it('survives the two-step setup flow without losing the first step', async () => {
    // Mimics the real UI: pick a server, save, then pick channels/roles, save.
    const fresh = createHarness({ containers: [{ name: 'web' }] });
    const freshApp = createApp(fresh.ctx);
    fresh.settings.updateInternal({ ownerUserId: '412300000000000001' }, null);
    const owner = loginAs(fresh, 'admin', { id: '412300000000000001' });

    await request(freshApp)
      .put('/api/settings')
      .set('Cookie', owner)
      .send({ guildId: CONFIGURED.guildId })
      .expect(200);

    await request(freshApp)
      .put('/api/settings')
      .set('Cookie', owner)
      .send({
        controlChannelId: CONFIGURED.controlChannelId,
        adminRoleIds: CONFIGURED.adminRoleIds,
      })
      .expect(200);

    const after = await request(freshApp).get('/api/settings').set('Cookie', owner).expect(200);
    expect(after.body.settings.guildId).toBe(CONFIGURED.guildId);
    expect(after.body.settings.adminRoleIds).toEqual(CONFIGURED.adminRoleIds);
    expect(after.body.configured).toBe(true);

    fresh.close();
  });

  it('signs out other sessions when role mappings change', async () => {
    const admin = loginAs(harness, 'admin');
    const operator = loginAs(harness, 'operator');

    const response = await request(app)
      .put('/api/settings')
      .set('Cookie', admin)
      .send({ operatorRoleIds: ['200000000000000009'] })
      .expect(200);

    expect(response.body.signedOutOthers).toBe(1);
    await request(app).get('/api/me').set('Cookie', operator).expect(401);
    await request(app).get('/api/me').set('Cookie', admin).expect(200);
  });

  it('replaces the managed allowlist', async () => {
    const response = await request(app)
      .put('/api/settings/managed')
      .set('Cookie', loginAs(harness, 'admin'))
      .send({ names: ['web'] })
      .expect(200);

    expect(response.body.managed.map((entry: { name: string }) => entry.name)).toEqual(['web']);
  });

  it('will not add an unknown container to the allowlist', async () => {
    await request(app)
      .put('/api/settings/managed')
      .set('Cookie', loginAs(harness, 'admin'))
      .send({ names: ['ghost'] })
      .expect(400);
  });

  it('silently drops its own container from the allowlist', async () => {
    const response = await request(app)
      .put('/api/settings/managed')
      .set('Cookie', loginAs(harness, 'admin'))
      .send({ names: ['web', 'ddc'] })
      .expect(200);

    expect(response.body.managed.map((entry: { name: string }) => entry.name)).toEqual(['web']);
  });

  it('tests the Docker connection', async () => {
    const response = await request(app)
      .post('/api/settings/docker-test')
      .set('Cookie', loginAs(harness, 'admin'))
      .expect(200);

    expect(response.body).toMatchObject({ ok: true, version: '27.0.0', containers: 3 });
  });
});

describe('audit log', () => {
  it('records actions and is readable by admins', async () => {
    await request(app)
      .post('/api/containers/web/actions/start')
      .set('Cookie', loginAs(harness, 'operator'))
      .expect(200);

    const response = await request(app)
      .get('/api/audit')
      .set('Cookie', loginAs(harness, 'admin'))
      .expect(200);

    expect(response.body.entries[0]).toMatchObject({
      action: 'start',
      target: 'web',
      ok: true,
      source: 'web',
    });
  });

  it('is not readable by operators', async () => {
    await request(app).get('/api/audit').set('Cookie', loginAs(harness, 'operator')).expect(403);
  });
});

describe('setup claim', () => {
  it('refuses once the instance has an owner', async () => {
    harness.settings.updateInternal({ ownerUserId: '999999999999999999' }, null);

    const response = await request(app).get('/api/setup/claim?token=whatever').expect(400);
    expect(response.body.message).toMatch(/already been claimed/);
  });

  it('refuses an invalid token on an unclaimed instance', async () => {
    const response = await request(app).get('/api/setup/claim?token=wrong').expect(400);
    expect(response.body.message).toMatch(/not valid/);
  });

  it('refuses a wrong token even while a valid one is outstanding', async () => {
    // Regression: the check must validate *this* token, not merely that some
    // usable token exists.
    harness.db.createSetupToken(60_000);

    const response = await request(app).get('/api/setup/claim?token=wrong').expect(400);
    expect(response.body.message).toMatch(/not valid/);
  });

  it('does not consume the token just by starting the flow', async () => {
    const token = harness.db.createSetupToken(60_000);

    await request(app).get(`/api/setup/claim?token=${token}`).expect(302);
    // A failed Discord login must leave the link usable.
    await request(app).get(`/api/setup/claim?token=${token}`).expect(302);

    expect(harness.db.consumeSetupToken(token)).toBe(true);
    expect(harness.db.consumeSetupToken(token)).toBe(false);
  });

  it('redirects a valid token to Discord', async () => {
    const token = harness.db.createSetupToken(60_000);

    const response = await request(app).get(`/api/setup/claim?token=${token}`).expect(302);
    expect(response.headers.location).toContain('discord.com/oauth2/authorize');
  });
});

describe('hardening', () => {
  it('rejects a write that declares a foreign origin', async () => {
    await request(app)
      .post('/api/containers/web/actions/stop')
      .set('Cookie', loginAs(harness, 'operator'))
      .set('Origin', 'https://evil.example.com')
      .expect(403);

    expect(harness.dockerStub.calls).toEqual([]);
  });

  it('allows a write from its own origin', async () => {
    await request(app)
      .post('/api/containers/web/actions/stop')
      .set('Cookie', loginAs(harness, 'operator'))
      .set('Origin', 'http://localhost:9999')
      .expect(200);
  });

  it('returns JSON, not HTML, for an unknown API route', async () => {
    const response = await request(app)
      .get('/api/nope')
      .set('Cookie', loginAs(harness, 'admin'))
      .expect(404);

    expect(response.body.error).toBe('not_found');
  });

  it('does not let an anonymous caller enumerate endpoints', async () => {
    // 401 rather than 404: an unauthenticated client learns nothing about
    // which paths exist.
    await request(app).get('/api/nope').expect(401);
  });

  it('does not advertise the framework', async () => {
    const response = await request(app).get('/api/health');
    expect(response.headers['x-powered-by']).toBeUndefined();
  });
});
