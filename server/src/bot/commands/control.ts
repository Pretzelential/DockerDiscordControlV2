import type { ContainerAction } from '../../types.js';
import { actionResultEmbed } from '../embeds.js';

import { containerOption, type DdcCommand } from './types.js';

const VERB: Record<ContainerAction, string> = {
  start: 'Start',
  stop: 'Stop',
  restart: 'Restart',
};

/**
 * start / stop / restart differ only in the verb, so they are generated rather
 * than written three times. A new lifecycle action is one entry in `ACTIONS`.
 */
function controlCommand(action: ContainerAction): DdcCommand {
  return {
    name: action,
    description: `${VERB[action]} a managed container`,
    permission: 'action',
    // Public on purpose: a control channel should show who did what.
    visibility: 'public',
    options: containerOption(`Container to ${action}`, true),

    async run(interaction, { app, caller }) {
      const name = interaction.options.getString('container', true);
      const result = await app.docker.act(name, action, caller.actor);

      await interaction.editReply({ embeds: [actionResultEmbed(result)] });
      void app.bot?.refreshStatusMessage().catch(() => undefined);
    },
  };
}

const ACTIONS: ContainerAction[] = ['start', 'stop', 'restart'];

export const controlCommands: DdcCommand[] = ACTIONS.map(controlCommand);
