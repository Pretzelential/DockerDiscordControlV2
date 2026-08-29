import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

import Database from 'better-sqlite3';

import type { AuditEntry, Role } from '../types.js';

/** Never store a raw bearer token; a leaked DB must not grant access. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function newToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

/** Constant-time compare for equal-length hex digests. */
export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  json       TEXT    NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash   TEXT    PRIMARY KEY,
  user_id      TEXT    NOT NULL,
  username     TEXT    NOT NULL,
  display_name TEXT    NOT NULL,
  avatar_url   TEXT,
  role         TEXT    NOT NULL,
  created_at   INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions (expires_at);

CREATE TABLE IF NOT EXISTS managed_containers (
  name     TEXT    PRIMARY KEY,
  added_at INTEGER NOT NULL,
  added_by TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  ts         INTEGER NOT NULL,
  actor_id   TEXT    NOT NULL,
  actor_name TEXT    NOT NULL,
  source     TEXT    NOT NULL,
  action     TEXT    NOT NULL,
  target     TEXT,
  ok         INTEGER NOT NULL,
  detail     TEXT
);
CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_log (ts DESC);

CREATE TABLE IF NOT EXISTS setup_tokens (
  token_hash TEXT    PRIMARY KEY,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at    INTEGER
);
`;

export interface StoredSession {
  tokenHash: string;
  userId: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  role: Role;
  createdAt: number;
  expiresAt: number;
}

export interface ManagedContainer {
  name: string;
  addedAt: number;
  addedBy: string;
}

export interface AuditInput {
  actorId: string;
  actorName: string;
  source: AuditEntry['source'];
  action: string;
  target?: string | null;
  ok: boolean;
  detail?: string | null;
}

/** Rows older than this are trimmed so the audit log cannot grow unbounded. */
const AUDIT_MAX_ROWS = 20_000;

export class Db {
  private readonly sqlite: Database.Database;

  constructor(path: string) {
    try {
      if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
      this.sqlite = new Database(path);
    } catch (error) {
      // "unable to open database file" on its own tells an operator nothing.
      // This is nearly always a read-only root filesystem with no volume
      // mounted at DATA_DIR, or a bind mount owned by the wrong uid.
      throw new Error(
        `Cannot open the database at ${path}.\n` +
          `  ${error instanceof Error ? error.message : String(error)}\n\n` +
          `  ${dirname(path)} must exist and be writable by uid ${process.getuid?.() ?? '?'}.\n` +
          '  With Docker, mount a volume there (compose.yaml does this as "ddc-data:/data").\n' +
          '  For a bind mount, fix ownership on the host: chown -R 1000:1000 <dir>',
      );
    }

    this.sqlite.pragma('journal_mode = WAL');
    this.sqlite.pragma('synchronous = NORMAL');
    this.sqlite.pragma('foreign_keys = ON');
    this.sqlite.pragma('busy_timeout = 5000');
    this.sqlite.exec(SCHEMA);
  }

  close(): void {
    this.sqlite.close();
  }

  // ---- settings ------------------------------------------------------------

  readSettingsJson(): string | null {
    const row = this.sqlite.prepare('SELECT json FROM settings WHERE id = 1').get() as
      | { json: string }
      | undefined;
    return row?.json ?? null;
  }

  writeSettingsJson(json: string, updatedBy: string | null): void {
    this.sqlite
      .prepare(
        `INSERT INTO settings (id, json, updated_at, updated_by) VALUES (1, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET json = excluded.json,
                                        updated_at = excluded.updated_at,
                                        updated_by = excluded.updated_by`,
      )
      .run(json, Date.now(), updatedBy);
  }

  // ---- sessions ------------------------------------------------------------

  createSession(session: StoredSession): void {
    this.sqlite
      .prepare(
        `INSERT INTO sessions
           (token_hash, user_id, username, display_name, avatar_url, role, created_at, expires_at)
         VALUES (@tokenHash, @userId, @username, @displayName, @avatarUrl, @role, @createdAt, @expiresAt)`,
      )
      .run(session);
  }

  getSession(tokenHash: string, now = Date.now()): StoredSession | null {
    const row = this.sqlite
      .prepare('SELECT * FROM sessions WHERE token_hash = ? AND expires_at > ?')
      .get(tokenHash, now) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      tokenHash: row.token_hash as string,
      userId: row.user_id as string,
      username: row.username as string,
      displayName: row.display_name as string,
      avatarUrl: (row.avatar_url as string | null) ?? null,
      role: row.role as Role,
      createdAt: row.created_at as number,
      expiresAt: row.expires_at as number,
    };
  }

  deleteSession(tokenHash: string): void {
    this.sqlite.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
  }

  /** Called after a role/permission change so stale sessions cannot outlive it. */
  deleteSessionsForUser(userId: string): void {
    this.sqlite.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  }

  deleteAllSessions(): void {
    this.sqlite.prepare('DELETE FROM sessions').run();
  }

  /**
   * Signs everyone else out. Used after a role-mapping change so nobody keeps a
   * session minted under the old rules, while the admin making the change stays
   * logged in to finish configuring.
   */
  deleteSessionsExcept(tokenHash: string): number {
    return this.sqlite.prepare('DELETE FROM sessions WHERE token_hash != ?').run(tokenHash).changes;
  }

  purgeExpiredSessions(now = Date.now()): number {
    return this.sqlite.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now).changes;
  }

  // ---- managed containers --------------------------------------------------

  listManaged(): ManagedContainer[] {
    const rows = this.sqlite
      .prepare('SELECT name, added_at, added_by FROM managed_containers ORDER BY name')
      .all() as { name: string; added_at: number; added_by: string }[];
    return rows.map((row) => ({ name: row.name, addedAt: row.added_at, addedBy: row.added_by }));
  }

  managedNames(): Set<string> {
    return new Set(this.listManaged().map((entry) => entry.name));
  }

  /** Replaces the whole allowlist in one transaction. */
  setManaged(names: string[], actorId: string): void {
    const replace = this.sqlite.transaction((next: string[]) => {
      this.sqlite.prepare('DELETE FROM managed_containers').run();
      const insert = this.sqlite.prepare(
        'INSERT OR IGNORE INTO managed_containers (name, added_at, added_by) VALUES (?, ?, ?)',
      );
      const now = Date.now();
      for (const name of next) insert.run(name, now, actorId);
    });
    replace([...new Set(names)]);
  }

  // ---- audit ---------------------------------------------------------------

  audit(entry: AuditInput): void {
    this.sqlite
      .prepare(
        `INSERT INTO audit_log (ts, actor_id, actor_name, source, action, target, ok, detail)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        Date.now(),
        entry.actorId,
        entry.actorName,
        entry.source,
        entry.action,
        entry.target ?? null,
        entry.ok ? 1 : 0,
        entry.detail ?? null,
      );
  }

  listAudit(limit = 100, before?: number): AuditEntry[] {
    const rows = (
      before
        ? this.sqlite
            .prepare('SELECT * FROM audit_log WHERE id < ? ORDER BY id DESC LIMIT ?')
            .all(before, limit)
        : this.sqlite.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?').all(limit)
    ) as Record<string, unknown>[];

    return rows.map((row) => ({
      id: row.id as number,
      ts: row.ts as number,
      actorId: row.actor_id as string,
      actorName: row.actor_name as string,
      source: row.source as AuditEntry['source'],
      action: row.action as string,
      target: (row.target as string | null) ?? null,
      ok: row.ok === 1,
      detail: (row.detail as string | null) ?? null,
    }));
  }

  trimAudit(): number {
    return this.sqlite
      .prepare(
        `DELETE FROM audit_log WHERE id <= (
           SELECT MAX(id) - ? FROM audit_log
         )`,
      )
      .run(AUDIT_MAX_ROWS).changes;
  }

  // ---- setup tokens --------------------------------------------------------

  createSetupToken(ttlMs: number): string {
    const token = newToken();
    const now = Date.now();
    this.sqlite.prepare('DELETE FROM setup_tokens WHERE used_at IS NOT NULL OR expires_at <= ?').run(now);
    this.sqlite
      .prepare('INSERT INTO setup_tokens (token_hash, created_at, expires_at) VALUES (?, ?, ?)')
      .run(hashToken(token), now, now + ttlMs);
    return token;
  }

  /**
   * Atomically consumes a setup token. Returns true only for the first caller,
   * so two concurrent claim attempts cannot both succeed.
   */
  consumeSetupToken(token: string, now = Date.now()): boolean {
    const result = this.sqlite
      .prepare(
        `UPDATE setup_tokens SET used_at = ?
         WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?`,
      )
      .run(now, hashToken(token), now);
    return result.changes === 1;
  }

  /**
   * Checks *this specific* token without consuming it, so a failed Discord
   * login does not burn a valid setup link. The actual claim still goes through
   * `consumeSetupToken`, which is atomic.
   */
  isSetupTokenUsable(token: string, now = Date.now()): boolean {
    const row = this.sqlite
      .prepare(
        `SELECT 1 AS ok FROM setup_tokens
         WHERE token_hash = ? AND used_at IS NULL AND expires_at > ? LIMIT 1`,
      )
      .get(hashToken(token), now) as { ok: number } | undefined;
    return row !== undefined;
  }

  invalidateSetupTokens(): void {
    this.sqlite.prepare('DELETE FROM setup_tokens').run();
  }
}
