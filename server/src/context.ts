import type { BootConfig } from './config.js';
import type { SlidingWindowLimiter } from './core/rate-limit.js';
import type { Db } from './db/index.js';
import type { DiscordRest } from './discord/rest.js';
import type { DockerService } from './docker/service.js';
import type { Logger } from './logger.js';
import type { SettingsStore } from './settings/store.js';

/**
 * What the HTTP layer needs from the bot, expressed as an interface so routes
 * never import the bot module (and the bot can be absent in tests).
 */
export interface BotBridge {
  isReady(): boolean;
  /** Bot user tag, once connected. */
  identity(): string | null;
  /** Re-render the live status message now, e.g. after a settings change. */
  refreshStatusMessage(): Promise<void>;
  /** Re-register slash commands against the configured guild. */
  syncCommands(): Promise<number>;
}

export interface AppContext {
  config: BootConfig;
  db: Db;
  settings: SettingsStore;
  docker: DockerService;
  discord: DiscordRest;
  limiter: SlidingWindowLimiter;
  log: Logger;
  bot: BotBridge | null;
}
