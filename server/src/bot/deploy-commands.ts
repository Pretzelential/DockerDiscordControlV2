import { REST, Routes } from 'discord.js';

import { loadBootConfig } from '../config.js';
import { Db } from '../db/index.js';
import { createLogger } from '../logger.js';
import { SettingsStore } from '../settings/store.js';

import { buildCommands } from './commands/index.js';

/**
 * Manual command registration: `npm run commands:deploy`.
 *
 * The running bot already does this on connect and whenever the guild changes,
 * so this exists for the case where you need to force it — for example after
 * Discord drops commands, or to clear them before decommissioning.
 *
 * Pass --clear to remove all guild commands instead of registering them.
 */
async function main(): Promise<void> {
  const config = loadBootConfig();
  const log = createLogger(config.LOG_LEVEL, !config.isProduction);

  const db = new Db(config.databasePath);
  const settings = new SettingsStore(db, log);
  const guildId = settings.get().guildId;

  if (!guildId) {
    throw new Error(
      'No Discord server is configured yet. Finish setup in the web UI first — ' +
        'commands are registered per guild.',
    );
  }

  const clear = process.argv.includes('--clear');
  const commands = clear ? [] : buildCommands();

  const rest = new REST({ version: '10' }).setToken(config.DISCORD_BOT_TOKEN);
  await rest.put(Routes.applicationGuildCommands(config.DISCORD_CLIENT_ID, guildId), {
    body: commands,
  });

  log.info(
    { guildId, count: commands.length },
    clear ? 'guild commands cleared' : 'guild commands registered',
  );
  db.close();
}

main().catch((error: unknown) => {
  process.stderr.write(`\n${error instanceof Error ? error.message : String(error)}\n\n`);
  process.exit(1);
});
