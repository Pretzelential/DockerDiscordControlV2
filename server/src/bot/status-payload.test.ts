import { describe, expect, it } from 'vitest';

import { CONFIGURED, createHarness } from '../test/harness.js';

import { buildLiveStatusPayload, buildStatusReplyPayload, liveStatusContainers } from './status-payload.js';

/** Container names rendered into an embed description. */
function names(payload: { embeds: { data: { description?: string } }[] }): string[] {
  const description = payload.embeds[0]?.data.description ?? '';
  return [...description.matchAll(/\*\*([a-zA-Z0-9_.-]+)\*\*/g)].map((m) => m[1]!);
}

const setup = () =>
  createHarness({
    containers: [{ name: 'web' }, { name: 'db' }, { name: 'unmanaged' }, { name: 'ddc' }],
    managed: ['web', 'db'],
    settings: { ...CONFIGURED, selfContainerName: 'ddc' },
  });

describe('status payloads', () => {
  it('gives the /ddc status reply a Refresh button', async () => {
    const h = setup();
    const { payload } = await buildStatusReplyPayload(h.ctx);

    expect(payload.components).toHaveLength(1);
    expect(names(payload).sort()).toEqual(['db', 'web']);
    h.close();
  });

  it('renders the same containers on first reply and on refresh', async () => {
    // Regression: the initial reply showed every container to admins while the
    // Refresh button showed only managed ones, so refreshing changed the list.
    const h = setup();

    const first = await buildStatusReplyPayload(h.ctx);
    const refreshed = await buildStatusReplyPayload(h.ctx, null, true);

    expect(names(refreshed.payload)).toEqual(names(first.payload));
    h.close();
  });

  it('keeps title, footer and button on the live payload', async () => {
    // Regression: the Refresh handler used to edit the live message with a bare
    // embed, dropping its title, footer and the button that was just clicked.
    const h = setup();
    const payload = await buildLiveStatusPayload(h.ctx);

    expect(payload.embeds[0]!.data.title).toBe('Docker status');
    expect(payload.embeds[0]!.data.footer?.text).toMatch(/updates every \d+s/);
    expect(payload.components).toHaveLength(1);
    h.close();
  });

  it('honours an explicit status container selection', async () => {
    const h = createHarness({
      containers: [{ name: 'web' }, { name: 'db' }],
      managed: ['web', 'db'],
      settings: { ...CONFIGURED, statusContainers: ['web'] },
    });

    expect((await liveStatusContainers(h.ctx)).map((c) => c.name)).toEqual(['web']);
    h.close();
  });

  it('falls back to every managed container when no selection is made', async () => {
    const h = setup();
    expect((await liveStatusContainers(h.ctx)).map((c) => c.name).sort()).toEqual(['db', 'web']);
    h.close();
  });
});
