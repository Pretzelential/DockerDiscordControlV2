import {
  Client,
  Events,
  GatewayIntentBits,
  MessageFlags,
  REST,
  Routes,
  type AutocompleteInteraction,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type GuildMemberRoleManager,
  type Interaction,
  type RepliableInteraction,
  type StringSelectMenuInteraction,
} from 'discord.js';

import type { AppContext, BotBridge } from '../context.js';
import { isAppError, publicMessage } from '../core/errors.js';
import { allowedCommandChannels, can, channelAllowed, resolveRole } from '../core/permissions.js';
import type { ContainerAction, Permission } from '../types.js';

import { COMMANDS, buildCommands, findCommand } from './commands/index.js';
import type { Caller } from './commands/types.js';
import {
  ID,
  actionResultEmbed,
  containerActionRow,
  errorEmbed,
  parseActionId,
  statusEmbed,
} from './embeds.js';
import { buildStatusReplyPayload } from './status-payload.js';
import { StatusMessageManager } from './status-message.js';

type GuardResult = { ok: true; caller: Caller } | { ok: false; reason: string };

/** Works whether discord.js gives us a GuildMember or the raw API payload. */
function memberRoleIds(interaction: Interaction): string[] {
  const roles = (interaction.member as { roles?: unknown } | null)?.roles;
  if (Array.isArray(roles)) return roles as string[];
  if (roles && typeof roles === 'object' && 'cache' in roles) {
    return [...(roles as GuildMemberRoleManager).cache.keys()];
  }
  return [];
}

export class Bot implements BotBridge {
  private readonly client: Client;
  private readonly statusMessage: StatusMessageManager;
  private ready = false;

  constructor(private readonly ctx: AppContext) {
    // Guilds is all we need: slash commands arrive over the interaction
    // gateway, and we never read message content.
    this.client = new Client({ intents: [GatewayIntentBits.Guilds] });
    this.statusMessage = new StatusMessageManager(ctx, this.client);

    this.client.once(Events.ClientReady, () => {
      this.ready = true;
      ctx.log.info({ bot: this.identity() }, 'discord bot connected');
      void this.syncCommands().catch((error: unknown) => {
        ctx.log.error({ err: error }, 'initial command sync failed');
      });
      this.statusMessage.start();
    });

    this.client.on(Events.InteractionCreate, (interaction) => {
      void this.onInteraction(interaction).catch((error: unknown) => {
        ctx.log.error({ err: error }, 'interaction handler crashed');
      });
    });

    this.client.on(Events.Error, (error) => {
      ctx.log.error({ err: error }, 'discord client error');
    });
  }

  // ---- BotBridge -----------------------------------------------------------

  isReady(): boolean {
    return this.ready && this.client.isReady();
  }

  identity(): string | null {
    return this.client.user?.tag ?? null;
  }

  async refreshStatusMessage(): Promise<void> {
    await this.statusMessage.refresh();
  }

  /** Registered per guild so new commands appear instantly, not in an hour. */
  async syncCommands(): Promise<number> {
    const guildId = this.ctx.settings.get().guildId;
    if (!guildId) {
      this.ctx.log.info('no guild configured yet — skipping command registration');
      return 0;
    }

    const rest = new REST({ version: '10' }).setToken(this.ctx.config.DISCORD_BOT_TOKEN);
    await rest.put(Routes.applicationGuildCommands(this.ctx.config.DISCORD_CLIENT_ID, guildId), {
      body: buildCommands(),
    });

    this.ctx.log.info({ guildId, count: COMMANDS.length }, 'slash commands registered');
    return COMMANDS.length;
  }

  // ---- lifecycle -----------------------------------------------------------

  async start(): Promise<void> {
    await this.client.login(this.ctx.config.DISCORD_BOT_TOKEN);
  }

  async stop(): Promise<void> {
    this.statusMessage.stop();
    this.ready = false;
    await this.client.destroy();
  }

  // ---- guard ---------------------------------------------------------------

  /**
   * The single gate every interaction passes: right guild, allowed channel,
   * mapped role, sufficient permission. Nothing reaches the Docker service
   * without clearing this.
   */
  private guard(interaction: Interaction, needed: Permission): GuardResult {
    const settings = this.ctx.settings.get();

    if (!settings.guildId) {
      return {
        ok: false,
        reason: 'This instance is not set up yet — an admin needs to finish configuration in the web UI.',
      };
    }
    if (interaction.guildId !== settings.guildId) {
      return { ok: false, reason: 'This bot is configured for a different Discord server.' };
    }
    if (!channelAllowed(interaction.channelId, settings)) {
      const allowed = allowedCommandChannels(settings);
      return {
        ok: false,
        reason:
          allowed.length > 0
            ? `Commands only work in ${allowed.map((id) => `<#${id}>`).join(' or ')}.`
            : 'Commands are restricted to the configured control channel.',
      };
    }

    const role = resolveRole(interaction.user.id, memberRoleIds(interaction), settings);
    if (!role) {
      return { ok: false, reason: 'You do not have a role that grants access to this bot.' };
    }
    if (!can(role, needed)) {
      return { ok: false, reason: `Your role (${role}) cannot do that.` };
    }

    return {
      ok: true,
      caller: {
        role,
        actor: { id: interaction.user.id, name: interaction.user.username, source: 'discord' },
      },
    };
  }

  // ---- routing -------------------------------------------------------------

  private async onInteraction(interaction: Interaction): Promise<void> {
    if (interaction.isAutocomplete()) return this.onAutocomplete(interaction);
    if (interaction.isChatInputCommand()) return this.onCommand(interaction);
    if (interaction.isButton()) return this.onButton(interaction);
    if (interaction.isStringSelectMenu()) return this.onSelect(interaction);
  }

  private async onAutocomplete(interaction: AutocompleteInteraction): Promise<void> {
    // Silence, not an error: autocomplete has no way to show a refusal.
    const guard = this.guard(interaction, 'view');
    if (!guard.ok) {
      await interaction.respond([]);
      return;
    }

    const typed = interaction.options.getFocused().toLowerCase();
    const containers = await this.ctx.docker.list();

    await interaction.respond(
      containers
        .filter((container) => container.managed)
        .filter((container) => container.name.toLowerCase().includes(typed))
        .slice(0, 25)
        .map((container) => ({ name: container.name, value: container.name })),
    );
  }

  /**
   * Generic dispatch: permission, defer and error handling come from the
   * command's declaration, so handlers only contain their own logic.
   */
  private async onCommand(interaction: ChatInputCommandInteraction): Promise<void> {
    if (interaction.commandName !== 'ddc') return;

    const name = interaction.options.getSubcommand();
    const command = findCommand(name);
    if (!command) {
      await this.refuse(interaction, `Unknown subcommand: \`${name}\`.`);
      return;
    }

    const guard = this.guard(interaction, command.permission);
    if (!guard.ok) {
      await this.refuse(interaction, guard.reason);
      return;
    }

    await interaction.deferReply(
      command.visibility === 'private' ? { flags: MessageFlags.Ephemeral } : {},
    );

    try {
      await command.run(interaction, {
        app: this.ctx,
        caller: guard.caller,
        commands: COMMANDS,
      });
    } catch (error) {
      await interaction.editReply({ embeds: [errorEmbed(publicMessage(error))] });
      if (!isAppError(error)) {
        this.ctx.log.error({ err: error, command: name }, 'command failed');
      }
    }
  }

  private async onSelect(interaction: StringSelectMenuInteraction): Promise<void> {
    if (interaction.customId !== ID.pick) return;

    const guard = this.guard(interaction, 'action');
    if (!guard.ok) return this.refuse(interaction, guard.reason);

    const name = interaction.values[0];
    if (!name) return;

    const container = await this.ctx.docker.find(name);
    if (!container?.managed) {
      await interaction.reply({
        embeds: [errorEmbed(`\`${name}\` is no longer available.`)],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.reply({
      embeds: [statusEmbed([container], { title: container.name })],
      components: [containerActionRow(container)],
      flags: MessageFlags.Ephemeral,
    });
  }

  private async onButton(interaction: ButtonInteraction): Promise<void> {
    if (interaction.customId === ID.refresh) {
      const guard = this.guard(interaction, 'view');
      if (!guard.ok) return this.refuse(interaction, guard.reason);

      await interaction.deferUpdate();

      // The pinned live message belongs to StatusMessageManager. Let it rebuild
      // the whole payload; editing a partial one here stripped the title,
      // footer and the very button that was just clicked.
      if (interaction.message.id === this.ctx.settings.get().statusMessageId) {
        await this.statusMessage.refresh(true);
        return;
      }

      const { payload } = await buildStatusReplyPayload(this.ctx, null, true);
      await interaction.editReply(payload);
      return;
    }

    const parsed = parseActionId(interaction.customId);
    if (!parsed) return;

    const guard = this.guard(interaction, 'action');
    if (!guard.ok) return this.refuse(interaction, guard.reason);

    await interaction.deferUpdate();

    try {
      const result = await this.ctx.docker.act(
        parsed.name,
        parsed.action as ContainerAction,
        guard.caller.actor,
      );
      const container = await this.ctx.docker.find(parsed.name);

      await interaction.editReply({
        embeds: [actionResultEmbed(result)],
        components: container ? [containerActionRow(container)] : [],
      });
      void this.statusMessage.refresh();
    } catch (error) {
      await interaction.editReply({ embeds: [errorEmbed(publicMessage(error))] });
      if (!isAppError(error)) {
        this.ctx.log.error({ err: error, ...parsed }, 'button action failed');
      }
    }
  }

  /** Refusals are always private, so channels don't fill up with denials. */
  private async refuse(interaction: RepliableInteraction, reason: string): Promise<void> {
    const payload = { embeds: [errorEmbed(reason)], flags: MessageFlags.Ephemeral } as const;

    if (interaction.deferred || interaction.replied) {
      await interaction.followUp(payload);
      return;
    }
    await interaction.reply(payload);
  }
}
