import { toDiscordCodeBlock } from '../../docker/logs.js';
import { logsEmbed } from '../embeds.js';

import { containerOption, type DdcCommand } from './types.js';

const DEFAULT_LINES = 30;

export const logsCommand: DdcCommand = {
  name: 'logs',
  description: 'Show the tail of a container log (only you can see the reply)',
  permission: 'logs',
  // Log output can contain secrets, so this reply is never public.
  visibility: 'private',

  options: (sub) =>
    containerOption('Container to read', true)(sub).addIntegerOption((option) =>
      option
        .setName('lines')
        .setDescription(`How many lines (default ${DEFAULT_LINES})`)
        .setMinValue(1)
        .setMaxValue(500)
        .setRequired(false),
    ),

  async run(interaction, { app, caller }) {
    const name = interaction.options.getString('container', true);
    const lines = interaction.options.getInteger('lines') ?? DEFAULT_LINES;

    const output = await app.docker.logs(name, lines, caller.actor);
    await interaction.editReply({ embeds: [logsEmbed(name, toDiscordCodeBlock(output))] });
  },
};
