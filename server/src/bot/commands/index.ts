import { SlashCommandBuilder } from 'discord.js';

import { controlCommands } from './control.js';
import { helpCommand } from './help.js';
import { logsCommand } from './logs.js';
import { panelCommand } from './panel.js';
import { statusCommand } from './status.js';
import type { DdcCommand } from './types.js';

/**
 * The command registry — the single list to add to.
 *
 * Everything downstream is derived from it: the slash-command payload sent to
 * Discord, the permission gate, reply visibility, and `/ddc help`.
 */
export const COMMANDS: DdcCommand[] = [
  statusCommand,
  ...controlCommands,
  logsCommand,
  panelCommand,
  helpCommand,
];

const BY_NAME = new Map(COMMANDS.map((command) => [command.name, command]));

export function findCommand(name: string): DdcCommand | undefined {
  return BY_NAME.get(name);
}

/**
 * One namespaced command with subcommands rather than six top-level names —
 * `/ddc stop` is far less likely to collide with another bot than `/stop`.
 */
export function buildCommands() {
  const root = new SlashCommandBuilder()
    .setName('ddc')
    .setDescription('Monitor and control Docker containers');

  for (const command of COMMANDS) {
    root.addSubcommand((sub) => {
      sub.setName(command.name).setDescription(command.description);
      return command.options ? command.options(sub) : sub;
    });
  }

  return [root.toJSON()];
}

export type { DdcCommand } from './types.js';
