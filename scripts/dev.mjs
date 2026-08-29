#!/usr/bin/env node
/**
 * Runs both workspaces in watch mode: `npm run dev`.
 *
 * Deliberately dependency-free — no concurrently/npm-run-all — so a dev shell
 * needs nothing the production image doesn't already have.
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

if (!existsSync(join(ROOT, '.env'))) {
  process.stderr.write(
    '\nNo .env found. Create one first:\n  npm run setup      (interactive)\n  cp .env.example .env\n\n',
  );
  process.exit(1);
}

const COLOURS = { server: '\u001b[36m', web: '\u001b[35m' };
const RESET = '\u001b[0m';

const children = [];
let shuttingDown = false;

function run(name, args, env = {}) {
  const child = spawn('npm', args, {
    cwd: ROOT,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const prefix = `${COLOURS[name] ?? ''}[${name}]${RESET} `;

  // Prefix every line so interleaved output stays readable.
  const forward = (stream, sink) => {
    let buffer = '';
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) sink.write(`${prefix}${line}\n`);
    });
  };

  forward(child.stdout, process.stdout);
  forward(child.stderr, process.stderr);

  child.on('exit', (code, signal) => {
    if (shuttingDown) return;
    process.stderr.write(`${prefix}exited (${signal ?? code}) — stopping the other process\n`);
    shutdown(typeof code === 'number' ? code : 1);
  });

  children.push(child);
  return child;
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;

  for (const child of children) child.kill('SIGTERM');
  setTimeout(() => {
    for (const child of children) child.kill('SIGKILL');
    process.exit(code);
  }, 3000).unref();
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

// The API talks to a local Docker socket in dev; compose's proxy isn't running.
run('server', ['run', 'dev', '-w', 'server'], {
  NODE_ENV: 'development',
  DOCKER_HOST: process.env.DOCKER_HOST ?? '/var/run/docker.sock',
  DATA_DIR: process.env.DATA_DIR ?? join(ROOT, 'data'),
  WEB_DIST_DIR: process.env.WEB_DIST_DIR ?? join(ROOT, 'web', 'dist'),
});

run('web', ['run', 'dev', '-w', 'web']);

process.stdout.write(
  '\nDev servers starting.\n' +
    `  web UI  http://localhost:${process.env.WEB_DEV_PORT ?? 5173}  (proxies /api)\n` +
    `  API     http://localhost:${process.env.PORT ?? 8080}\n\n` +
    'Open the web UI. The API prints a one-time setup link on first run.\n\n',
);
