import { Bot } from './bot/index.js';
import { loadBootConfig } from './config.js';
import type { AppContext } from './context.js';
import { SlidingWindowLimiter } from './core/rate-limit.js';
import { Db } from './db/index.js';
import { DiscordRest } from './discord/rest.js';
import { DockerService } from './docker/service.js';
import { createApp } from './http/app.js';
import { createLogger } from './logger.js';
import { SettingsStore } from './settings/store.js';

const SETUP_TOKEN_TTL_MS = 30 * 60 * 1000;
const MAINTENANCE_INTERVAL_MS = 60 * 60 * 1000;

/**
 * Printed plainly rather than as structured JSON — its whole purpose is to be
 * read by a human running `docker compose logs ddc`.
 *
 * The redirect URI is shown *above* the claim link on purpose: a missing or
 * mismatched redirect is the single most common setup failure, and Discord
 * reports it only as "Invalid OAuth2 redirect_uri" after the link is clicked.
 */
function printClaimBanner(options: {
  claimUrl: string;
  redirectUri: string;
  /** True when PUBLIC_URL was left empty and we guessed localhost. */
  derivedPublicUrl: boolean;
}): void {
  const line = '═'.repeat(74);

  const addressHint = options.derivedPublicUrl
    ? [
        '',
        '  PUBLIC_URL is not set, so the address above was derived as localhost.',
        '  If you reach this app at any other address — a LAN IP, a hostname, or',
        '  through a reverse proxy — set PUBLIC_URL in .env to that address and',
        '  restart, then register the matching redirect instead.',
      ]
    : [];

  process.stdout.write(
    [
      '',
      line,
      '  DockerDiscordControl is not configured yet. Two steps:',
      '',
      '  STEP 1 — register this exact OAuth2 redirect in the Discord developer',
      '  portal, under your application -> OAuth2 -> Redirects, and press Save:',
      '',
      `    ${options.redirectUri}`,
      '',
      '  Discord compares it character for character. Without it, STEP 2 fails',
      '  with "Invalid OAuth2 redirect_uri".',
      ...addressHint,
      '',
      '  STEP 2 — open this link to claim the instance and finish setup in the',
      '  web UI. It works once and expires in 30 minutes:',
      '',
      `    ${options.claimUrl}`,
      '',
      '  Everything else — Discord server, status channel, control channel,',
      '  roles and managed containers — is configured there, not in .env.',
      line,
      '',
    ].join('\n'),
  );
}

async function main(): Promise<void> {
  const config = loadBootConfig();
  const log = createLogger(config.LOG_LEVEL, !config.isProduction);

  const db = new Db(config.databasePath);
  const settings = new SettingsStore(db, log, {
    selfContainerName: config.DDC_SELF_CONTAINER_NAME,
    logLevel: config.LOG_LEVEL,
  });

  // Runtime log level is a setting, so it can be changed without a restart.
  log.level = settings.get().logLevel;
  settings.onChange((next, previous) => {
    if (next.logLevel !== previous.logLevel) {
      log.level = next.logLevel;
      log.info({ level: next.logLevel }, 'log level changed');
    }
  });

  const limiter = new SlidingWindowLimiter();
  const docker = new DockerService(config.dockerTarget, db, settings, limiter, log);
  const discord = new DiscordRest(config.DISCORD_BOT_TOKEN, log);

  const ctx: AppContext = { config, db, settings, docker, discord, limiter, log, bot: null };

  const bot = new Bot(ctx);
  ctx.bot = bot;

  // Fail loudly but keep serving: the settings page can diagnose Docker, and
  // the admin may still need the UI to fix DOCKER_HOST.
  try {
    const info = await docker.ping();
    log.info(
      { version: info.version, apiVersion: info.apiVersion, containers: info.containers },
      'connected to Docker',
    );
  } catch (error) {
    log.error(
      { err: error, dockerHost: config.DOCKER_HOST },
      'could not reach Docker — the UI will start, but container control will fail',
    );
  }

  const app = createApp(ctx);
  const server = app.listen(config.PORT, config.HOST, () => {
    log.info(
      { url: config.publicUrl, port: config.PORT, host: config.HOST },
      'web interface listening',
    );
  });

  // A fresh install (or one whose claim link expired) gets a new single-use link.
  if (settings.get().ownerUserId === null) {
    const token = db.createSetupToken(SETUP_TOKEN_TTL_MS);
    printClaimBanner({
      claimUrl: `${config.publicUrl}/api/setup/claim?token=${token}`,
      redirectUri: config.oauthRedirectUri,
      derivedPublicUrl: config.PUBLIC_URL === '',
    });
    log.warn('instance unclaimed — a one-time setup link was printed above');
  } else if (!settings.isConfigured()) {
    log.warn('instance claimed but not fully configured — finish setup in the web UI');
  }

  try {
    await bot.start();
  } catch (error) {
    log.error(
      { err: error },
      'discord login failed — check DISCORD_BOT_TOKEN. The web UI stays available.',
    );
  }

  const maintenance = setInterval(() => {
    const purged = db.purgeExpiredSessions();
    const trimmed = db.trimAudit();
    if (purged > 0 || trimmed > 0) log.debug({ purged, trimmed }, 'maintenance');
  }, MAINTENANCE_INTERVAL_MS);
  maintenance.unref();

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info({ signal }, 'shutting down');

    clearInterval(maintenance);
    server.close(() => {
      void bot
        .stop()
        .catch(() => undefined)
        .finally(() => {
          db.close();
          process.exit(0);
        });
    });

    // Don't hang forever on a stuck connection.
    setTimeout(() => process.exit(1), 10_000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  process.on('unhandledRejection', (reason) => {
    log.error({ err: reason }, 'unhandled promise rejection');
  });
}

main().catch((error: unknown) => {
  // Config errors arrive here; they are written for humans, so print them raw.
  process.stderr.write(`\n${error instanceof Error ? error.message : String(error)}\n\n`);
  process.exit(1);
});
