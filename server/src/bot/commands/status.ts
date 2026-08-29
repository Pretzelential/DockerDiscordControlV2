import { errorEmbed } from '../embeds.js';
import { buildStatusReplyPayload } from '../status-payload.js';

import { containerOption, type DdcCommand } from './types.js';

export const statusCommand: DdcCommand = {
  name: 'status',
  description: 'Show container status',
  permission: 'view',
  visibility: 'public',
  options: containerOption('Limit to one container', false),

  async run(interaction, { app }) {
    const requested = interaction.options.getString('container');

    // Shared with the Refresh button, so the two can never disagree.
    const { containers, payload } = await buildStatusReplyPayload(app, requested);

    if (requested && containers.length === 0) {
      await interaction.editReply({
        embeds: [errorEmbed(`No container named \`${requested}\` is managed.`)],
      });
      return;
    }

    await interaction.editReply(payload);
  },
};
