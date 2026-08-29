import type {
  ChatInputCommandInteraction,
  SlashCommandSubcommandBuilder,
} from 'discord.js';

import type { AppContext } from '../../context.js';
import type { Actor } from '../../docker/service.js';
import type { Permission, Role } from '../../types.js';

export interface Caller {
  role: Role;
  actor: Actor;
}

export interface CommandContext {
  app: AppContext;
  caller: Caller;
  /**
   * The full registry, handed in rather than imported, so a command that wants
   * to describe the others (`/ddc help`) creates no import cycle.
   */
  commands: readonly DdcCommand[];
}

/**
 * A `/ddc <name>` subcommand.
 *
 * Adding a command is one file plus one entry in `commands/index.ts` — the
 * slash registration, permission check and reply visibility are all derived
 * from these fields, so there is no switch statement to remember to update.
 */
export interface DdcCommand {
  name: string;
  description: string;
  /** Checked before `run` is called; the bot replies with a refusal if unmet. */
  permission: Permission;
  /**
   * `public` replies are visible to the channel (useful as an action trail);
   * `private` replies are ephemeral. Log output is always private.
   */
  visibility: 'public' | 'private';
  /** Declare slash options here; also drives autocomplete availability. */
  options?: (sub: SlashCommandSubcommandBuilder) => SlashCommandSubcommandBuilder;
  /** The interaction is already deferred according to `visibility`. */
  run: (interaction: ChatInputCommandInteraction, ctx: CommandContext) => Promise<void>;
}

/** Shared `container` option with autocomplete, used by most commands. */
export function containerOption(description: string, required: boolean) {
  return (sub: SlashCommandSubcommandBuilder): SlashCommandSubcommandBuilder =>
    sub.addStringOption((option) =>
      option
        .setName('container')
        .setDescription(description)
        .setAutocomplete(true)
        .setRequired(required),
    );
}
