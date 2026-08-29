import { describe, expect, it } from 'vitest';

import { CONFIGURED, createHarness } from '../../test/harness.js';
import type { Role } from '../../types.js';

import { COMMANDS } from './index.js';
import { statusCommand } from './status.js';
import type { CommandContext } from './types.js';

/** Minimal stand-in for a deferred ChatInputCommandInteraction. */
function fakeInteraction(container?: string) {
  const replies: { embeds?: { data: { description?: string } }[] }[] = [];
  return {
    replies,
    interaction: {
      options: { getString: () => container ?? null },
      editReply: async (payload: unknown) => {
        replies.push(payload as (typeof replies)[number]);
      },
    },
  };
}

function contextFor(role: Role, harness: ReturnType<typeof createHarness>): CommandContext {
  return {
    app: harness.ctx,
    caller: { role, actor: { id: 'u1', name: 'tester', source: 'discord' } },
    commands: COMMANDS,
  };
}

/** Container names mentioned in the rendered embed description. */
function namesInReply(replies: ReturnType<typeof fakeInteraction>['replies']): string[] {
  const description = replies[0]?.embeds?.[0]?.data.description ?? '';
  return [...description.matchAll(/\*\*([a-zA-Z0-9_.-]+)\*\*/g)].map((match) => match[1]!);
}

describe('/ddc status', () => {
  const setup = () =>
    createHarness({
      containers: [{ name: 'web' }, { name: 'db' }, { name: 'secret-thing' }, { name: 'ddc' }],
      managed: ['web', 'db'],
      settings: { ...CONFIGURED, selfContainerName: 'ddc' },
    });

  it('shows only managed containers to an operator', async () => {
    const h = setup();
    const { interaction, replies } = fakeInteraction();

    await statusCommand.run(interaction as never, contextFor('operator', h));

    expect(namesInReply(replies).sort()).toEqual(['db', 'web']);
    h.close();
  });

  it('shows only managed containers to an ADMIN too', async () => {
    // Regression: admins used to see every container on the host in Discord,
    // which also disagreed with what the Refresh button rendered.
    const h = setup();
    const { interaction, replies } = fakeInteraction();

    await statusCommand.run(interaction as never, contextFor('admin', h));

    const names = namesInReply(replies);
    expect(names.sort()).toEqual(['db', 'web']);
    expect(names).not.toContain('secret-thing');
    expect(names).not.toContain('ddc');
    h.close();
  });

  it('never reveals its own container', async () => {
    const h = createHarness({
      containers: [{ name: 'web' }, { name: 'ddc' }],
      // Even if somebody forced it onto the allowlist.
      managed: ['web', 'ddc'],
      settings: { ...CONFIGURED, selfContainerName: 'ddc' },
    });
    const { interaction, replies } = fakeInteraction();

    await statusCommand.run(interaction as never, contextFor('admin', h));

    expect(namesInReply(replies)).toEqual(['web']);
    h.close();
  });

  it('refuses a named container that is not managed', async () => {
    const h = setup();
    const { interaction, replies } = fakeInteraction('secret-thing');

    await statusCommand.run(interaction as never, contextFor('admin', h));

    expect(replies[0]?.embeds?.[0]?.data.description).toMatch(/No container named/);
    h.close();
  });

  it('renders a single named container when it is managed', async () => {
    const h = setup();
    const { interaction, replies } = fakeInteraction('web');

    await statusCommand.run(interaction as never, contextFor('viewer', h));

    expect(namesInReply(replies)).toEqual(['web']);
    h.close();
  });
});
