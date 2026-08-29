import type { AppContext } from '../context.js';
import type { ContainerSummary } from '../types.js';

import { refreshRow, statusEmbed } from './embeds.js';

/**
 * Every status rendering goes through here.
 *
 * Previously `/ddc status`, the Refresh button and the live status message each
 * built their own payload, so they disagreed about which containers to show and
 * the Refresh handler edited a partial payload over the live message, dropping
 * its title, footer and button.
 */

export interface StatusPayload {
  embeds: ReturnType<typeof statusEmbed>[];
  components: ReturnType<typeof refreshRow>[];
}

/** Containers the pinned live embed should show. */
export async function liveStatusContainers(
  ctx: AppContext,
  force = false,
): Promise<ContainerSummary[]> {
  const all = await ctx.docker.list(force);
  const selected = ctx.settings.get().statusContainers;

  // An explicit selection wins; otherwise show everything managed.
  return selected.length > 0
    ? all.filter((container) => selected.includes(container.name))
    : all.filter((container) => container.managed);
}

/** The pinned, auto-updating status message in the status channel. */
export async function buildLiveStatusPayload(
  ctx: AppContext,
  force = false,
): Promise<StatusPayload> {
  const containers = await liveStatusContainers(ctx, force);
  const running = containers.filter((container) => container.state === 'running').length;
  const seconds = ctx.settings.get().statusRefreshSeconds;

  return {
    embeds: [
      statusEmbed(containers, {
        title: 'Docker status',
        footer: `${running}/${containers.length} running · updates every ${seconds}s`,
      }),
    ],
    components: [refreshRow()],
  };
}

/**
 * A `/ddc status` reply, and its Refresh button. Discord only ever shows the
 * managed allowlist — choosing what is managed is a web-UI job.
 */
export async function buildStatusReplyPayload(
  ctx: AppContext,
  only?: string | null,
  force = false,
): Promise<{ containers: ContainerSummary[]; payload: StatusPayload }> {
  const managed = (await ctx.docker.list(force)).filter((container) => container.managed);
  const containers = only ? managed.filter((container) => container.name === only) : managed;

  return {
    containers,
    payload: { embeds: [statusEmbed(containers)], components: [refreshRow()] },
  };
}
