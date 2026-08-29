import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
} from 'discord.js';

import type { ActionResult } from '../docker/service.js';
import type { ContainerSummary } from '../types.js';

const COLOUR = {
  ok: 0x3ba55d,
  warn: 0xe3a008,
  bad: 0xed4245,
  neutral: 0x4f545c,
  info: 0x5865f2,
} as const;

/** Custom id namespace, so we can ignore interactions that aren't ours. */
export const ID = {
  refresh: 'ddc:refresh',
  pick: 'ddc:pick',
  action: (action: string, name: string) => `ddc:act:${action}:${name}`,
} as const;

export function parseActionId(customId: string): { action: string; name: string } | null {
  const match = /^ddc:act:(start|stop|restart):(.+)$/.exec(customId);
  return match ? { action: match[1]!, name: match[2]! } : null;
}

function stateIcon(container: ContainerSummary): string {
  if (container.state === 'running') {
    if (container.health === 'unhealthy') return '🟠';
    if (container.health === 'starting') return '🔵';
    return '🟢';
  }
  if (container.state === 'restarting') return '🔵';
  if (container.state === 'paused') return '🟡';
  if (container.state === 'dead') return '⛔';
  // Stopped/exited/created: down is a problem, so it reads red like the others.
  return '🔴';
}

function overallColour(containers: ContainerSummary[]): number {
  if (containers.length === 0) return COLOUR.neutral;
  if (containers.some((c) => c.health === 'unhealthy' || c.state === 'dead')) return COLOUR.bad;
  if (containers.some((c) => c.state !== 'running')) return COLOUR.warn;
  return COLOUR.ok;
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** One line per container, kept inside the 4096-char description budget. */
export function statusEmbed(
  containers: ContainerSummary[],
  options: { title?: string; footer?: string } = {},
): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setTitle(options.title ?? 'Container status')
    .setColor(overallColour(containers))
    .setTimestamp(new Date());

  if (containers.length === 0) {
    embed.setDescription(
      'No managed containers yet.\nAn admin can add them in the web UI under **Settings → Containers**.',
    );
    return embed;
  }

  const lines: string[] = [];
  let used = 0;
  let omitted = 0;

  for (const container of containers) {
    const health =
      container.health !== 'none' && container.health !== 'healthy'
        ? ` · ${container.health}`
        : '';
    const line = `${stateIcon(container)} **${truncate(container.name, 60)}** — ${truncate(
      container.status || container.state,
      70,
    )}${health}`;

    if (used + line.length + 1 > 3900) {
      omitted += 1;
      continue;
    }
    lines.push(line);
    used += line.length + 1;
  }

  if (omitted > 0) lines.push(`\n_…and ${omitted} more (see the web UI)_`);
  embed.setDescription(lines.join('\n'));

  const running = containers.filter((c) => c.state === 'running').length;
  embed.setFooter({
    text: options.footer ?? `${running}/${containers.length} running`,
  });

  return embed;
}

export function actionResultEmbed(result: ActionResult): EmbedBuilder {
  return new EmbedBuilder()
    .setColor(result.changed ? COLOUR.ok : COLOUR.warn)
    .setDescription(`${result.changed ? '✅' : 'ℹ️'} ${result.message}`)
    .setTimestamp(new Date());
}

export function errorEmbed(message: string): EmbedBuilder {
  return new EmbedBuilder().setColor(COLOUR.bad).setDescription(`⚠️ ${message}`);
}

export function infoEmbed(title: string, description: string): EmbedBuilder {
  return new EmbedBuilder().setColor(COLOUR.info).setTitle(title).setDescription(description);
}

export function logsEmbed(container: string, body: string): EmbedBuilder {
  return new EmbedBuilder()
    .setColor(COLOUR.info)
    .setTitle(`Logs — ${truncate(container, 240)}`)
    .setDescription(body)
    .setTimestamp(new Date());
}

export function refreshRow(): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(ID.refresh).setLabel('Refresh').setStyle(ButtonStyle.Secondary).setEmoji('🔄'),
  );
}

/**
 * Control panel: a picker rather than a wall of buttons, so it works with any
 * number of containers (Discord allows 25 select options and only 5 rows).
 */
export function panelComponents(
  containers: ContainerSummary[],
): ActionRowBuilder<StringSelectMenuBuilder | ButtonBuilder>[] {
  const options = containers.slice(0, 25).map((container) =>
    new StringSelectMenuOptionBuilder()
      .setLabel(truncate(container.name, 100))
      .setValue(container.name)
      .setDescription(truncate(container.status || container.state, 100))
      .setEmoji(stateIcon(container)),
  );

  const select = new StringSelectMenuBuilder()
    .setCustomId(ID.pick)
    .setPlaceholder(
      containers.length === 0 ? 'No managed containers' : 'Choose a container to control',
    )
    .setDisabled(containers.length === 0)
    .addOptions(
      options.length > 0
        ? options
        : [new StringSelectMenuOptionBuilder().setLabel('none').setValue('none')],
    );

  return [
    new ActionRowBuilder<StringSelectMenuBuilder | ButtonBuilder>().addComponents(select),
    new ActionRowBuilder<StringSelectMenuBuilder | ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(ID.refresh)
        .setLabel('Refresh')
        .setStyle(ButtonStyle.Secondary)
        .setEmoji('🔄'),
    ),
  ];
}

/** Buttons shown after a container is picked from the panel. */
export function containerActionRow(container: ContainerSummary): ActionRowBuilder<ButtonBuilder> {
  const running = container.state === 'running';

  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(ID.action('start', container.name))
      .setLabel('Start')
      .setStyle(ButtonStyle.Success)
      .setDisabled(running),
    new ButtonBuilder()
      .setCustomId(ID.action('stop', container.name))
      .setLabel('Stop')
      .setStyle(ButtonStyle.Danger)
      .setDisabled(!running),
    new ButtonBuilder()
      .setCustomId(ID.action('restart', container.name))
      .setLabel('Restart')
      .setStyle(ButtonStyle.Primary)
      .setDisabled(!running),
  );
}
