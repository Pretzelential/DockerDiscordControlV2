import { panelComponents, statusEmbed } from '../embeds.js';

import type { DdcCommand } from './types.js';

export const panelCommand: DdcCommand = {
  name: 'panel',
  description: 'Open an interactive control panel',
  permission: 'action',
  // Each operator gets their own panel rather than sharing one message.
  visibility: 'private',

  async run(interaction, { app }) {
    const containers = (await app.docker.list()).filter((container) => container.managed);

    await interaction.editReply({
      embeds: [statusEmbed(containers, { title: 'Control panel' })],
      components: panelComponents(containers),
    });
  },
};
