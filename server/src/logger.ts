import { pino, type Logger } from 'pino';

const REDACT = [
  'DISCORD_BOT_TOKEN',
  'DISCORD_CLIENT_SECRET',
  'SESSION_SECRET',
  'req.headers.cookie',
  'req.headers.authorization',
  'token',
  'access_token',
  'refresh_token',
];

export function createLogger(level: string, pretty: boolean): Logger {
  return pino({
    level,
    redact: { paths: REDACT, censor: '[redacted]' },
    base: undefined,
    timestamp: pino.stdTimeFunctions.isoTime,
    ...(pretty
      ? {
          transport: {
            target: 'pino-pretty',
            options: { colorize: true, translateTime: 'HH:MM:ss', ignore: 'pid,hostname' },
          },
        }
      : {}),
  });
}

export type { Logger };
