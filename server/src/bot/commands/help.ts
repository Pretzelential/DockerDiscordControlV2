import { allowedCommandChannels, can } from '../../core/permissions.js';
import { infoEmbed } from '../embeds.js';

import type { DdcCommand } from './types.js';

export const helpCommand: DdcCommand = {
  name: 'help',
  description: 'What this bot can do and what your role allows',
  permission: 'view',
  visibility: 'private',

  async run(interaction, { app, caller, commands }) {
    // Built from the registry, so a new command documents itself here.
    const lines = commands.map((command) => {
      const allowed = can(caller.role, command.permission);
      const marker = allowed ? '✅' : '🚫';
      return `${marker} **\`/ddc ${command.name}\`** — ${command.description}`;
    });

    const settings = app.settings.get();
    const channels = allowedCommandChannels(settings);
    lines.push(
      '',
      `Your role: **${caller.role}**`,
      channels.length > 0
        ? `Usable in: ${channels.map((id) => `<#${id}>`).join(', ')}`
        : 'No control channel configured yet, so commands work anywhere.',
      '',
      'Only containers an admin added to the managed list can be controlled.',
      'DockerDiscordControl can never stop its own container.',
    );

    await interaction.editReply({
      embeds: [infoEmbed('DockerDiscordControl', lines.join('\n'))],
    });
  },
};
