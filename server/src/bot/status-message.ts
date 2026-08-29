import type { Client } from 'discord.js';

import type { AppContext } from '../context.js';
import { buildLiveStatusPayload } from './status-payload.js';

/**
 * Keeps one auto-updating embed in the configured status channel. Editing a
 * single message rather than posting new ones means the channel stays readable
 * and we never rate-limit ourselves.
 */
export class StatusMessageManager {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly ctx: AppContext,
    private readonly client: Client,
  ) {
    this.ctx.settings.onChange((next, previous) => {
      const retimed =
        next.statusMessageEnabled !== previous.statusMessageEnabled ||
        next.statusRefreshSeconds !== previous.statusRefreshSeconds ||
        next.statusChannelId !== previous.statusChannelId;

      if (!retimed) return;
      this.reschedule();
      void this.refresh();
    });
  }

  start(): void {
    this.reschedule();
    void this.refresh();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private reschedule(): void {
    this.stop();
    const settings = this.ctx.settings.get();
    if (!settings.statusMessageEnabled || !settings.statusChannelId) return;

    this.timer = setInterval(() => {
      void this.refresh();
    }, settings.statusRefreshSeconds * 1000);
    // Don't hold the process open just for the status tick.
    this.timer.unref?.();
  }

  /** `force` bypasses the container cache, for a user-clicked refresh. */
  async refresh(force = false): Promise<void> {
    const settings = this.ctx.settings.get();
    if (!settings.statusMessageEnabled || !settings.statusChannelId) return;
    if (!this.client.isReady()) return;

    // Overlapping refreshes would fight over the same message.
    if (this.running) return;
    this.running = true;

    try {
      const channel = await this.client.channels.fetch(settings.statusChannelId);
      if (!channel || !channel.isTextBased() || !('send' in channel)) {
        this.ctx.log.warn(
          { channelId: settings.statusChannelId },
          'status channel is not a text channel the bot can post in',
        );
        return;
      }

      const payload = await buildLiveStatusPayload(this.ctx, force);

      if (settings.statusMessageId) {
        try {
          const existing = await channel.messages.fetch(settings.statusMessageId);
          await existing.edit(payload);
          return;
        } catch {
          // Message was deleted or is in another channel now — post a fresh one.
          this.ctx.log.debug('status message missing; posting a new one');
        }
      }

      const sent = await channel.send(payload);
      this.ctx.settings.updateInternal({ statusMessageId: sent.id }, null);
    } catch (error) {
      this.ctx.log.error({ err: error }, 'status message refresh failed');
    } finally {
      this.running = false;
    }
  }
}
