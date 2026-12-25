import path from "path";
import { copyFileSync, existsSync } from "fs";
import { createRequire } from "module";
import {
  ensureDirs,
  getLegacyVocalflowDbPath,
  resolveUserPaths,
} from "./paths";
import {
  currentUserScope,
  DEFAULT_SINGLE_SCOPE,
  type UserScope,
} from "./userContext";

// Server-only SQLite access. Prefers better-sqlite3 and falls back to the
// built-in node:sqlite module when the native binding is unavailable.

export interface RunResult {
  changes: number;
  lastInsertRowid: number;
}

export interface DbStatement {
  run(...params: unknown[]): RunResult;
  get(...params: unknown[]): Record<string, unknown> | undefined;
  all(...params: unknown[]): Record<string, unknown>[];
}

export interface DbHandle {
  prepare(sql: string): DbStatement;
  exec(sql: string): void;
  close(): void;
}

interface PoolEntry {
  key: string;
  userId: string;
  storageRoot: "legacy" | "users";
  dbPath: string;
  handle: DbHandle;
  engine: string;
  lastUsedAt: number;
  pins: number;
  closing: boolean;
}

interface DbPoolState {
  entries: Map<string, PoolEntry>;
  lastEngine: string;
  sweepTimer: ReturnType<typeof setInterval> | null;
  multiUserStrictGuard: (() => boolean) | null;
}

const DB_POOL_KEY = Symbol.for("voxshelf.dbPool");
const globalStore = globalThis as Record<symbol, DbPoolState | undefined>;

function getPool(): DbPoolState {
  let state = globalStore[DB_POOL_KEY];
  if (!state) {
    state = {
      entries: new Map<string, PoolEntry>(),
      lastEngine: "none",
      sweepTimer: null,
      multiUserStrictGuard: null,
    };
    globalStore[DB_POOL_KEY] = state;
  }
  return state;
}

function maxOpenUserDbs(): number {
  const parsed = Number.parseInt(process.env.MAX_OPEN_USER_DBS || "", 10);
  return Number.isFinite(parsed) && parsed >= 1 ? parsed : 32;
}

function idleDbTtlMs(): number {
  const parsed = Number.parseInt(process.env.IDLE_DB_TTL_MS || "", 10);
  return Number.isFinite(parsed) && parsed >= 1 ? parsed : 5 * 60_000;
}

// Indirect require keeps the optional native binding out of the bundler graph.
// Falls back to createRequire under native ESM (e.g. node --experimental-strip-types).
function tryRequire(name: string): unknown {
  try {
    const req = eval("require") as (n: string) => unknown;
    return req(name);
  } catch {
    try {
      const req = createRequire(path.join(process.cwd(), "package.json"));
      return req(name);
    } catch {
      return null;
    }
  }
}

function openBetterSqlite3(filePath: string): DbHandle | null {
  try {
    const Database = tryRequire("better-sqlite3") as (new (
      file: string,
    ) => {
      pragma(s: string): void;
      prepare(sql: string): {
        run(...p: unknown[]): { changes: unknown; lastInsertRowid: unknown };
        get(...p: unknown[]): Record<string, unknown> | undefined;
        all(...p: unknown[]): Record<string, unknown>[];
      };
      exec(sql: string): void;
      close(): void;
    }) | null;
    if (!Database) return null;
    const db = new Database(filePath);
    db.pragma("journal_mode = WAL");
    db.pragma("foreign_keys = ON");
    db.pragma("busy_timeout = 5000");
    return {
      prepare: (sql: string) => {
        const st = db.prepare(sql);
        return {
          run: (...p: unknown[]) => {
            const r = st.run(...p);
            return {
              changes: Number(r.changes ?? 0),
              lastInsertRowid: Number(r.lastInsertRowid ?? 0),
            };
          },
          get: (...p: unknown[]) => st.get(...p),
          all: (...p: unknown[]) => st.all(...p),
        };
      },
      exec: (sql: string) => db.exec(sql),
      close: () => db.close(),
    };
  } catch {
    return null;
  }
}

function openNodeSqlite(filePath: string): DbHandle | null {
  try {
    const mod = tryRequire("node:sqlite") as {
      DatabaseSync: new (file: string) => {
        exec(sql: string): void;
        close(): void;
        prepare(sql: string): {
          run(...p: unknown[]): { changes: unknown; lastInsertRowid: unknown };
          get(...p: unknown[]): Record<string, unknown> | undefined | null;
          all(...p: unknown[]): Record<string, unknown>[];
        };
      };
    } | null;
    if (!mod?.DatabaseSync) return null;
    const db = new mod.DatabaseSync(filePath);
    db.exec(
      "PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;",
    );
    return {
      prepare: (sql: string) => {
        const st = db.prepare(sql);
        return {
          run: (...p: unknown[]) => {
            const r = st.run(...p);
            return {
              changes: Number(r.changes ?? 0),
              lastInsertRowid: Number(r.lastInsertRowid ?? 0),
            };
          },
          get: (...p: unknown[]) => st.get(...p) ?? undefined,
          all: (...p: unknown[]) => st.all(...p),
        };
      },
      exec: (sql: string) => db.exec(sql),
      close: () => db.close(),
    };
  } catch {
    return null;
  }
}

export function openSqliteFile(filePath: string): {
  handle: DbHandle;
  engine: string;
} {
  const b3 = openBetterSqlite3(filePath);
  if (b3) return { handle: b3, engine: "better-sqlite3" };
  const ns = openNodeSqlite(filePath);
  if (ns) return { handle: ns, engine: "node:sqlite" };
  throw new Error(
    "No SQLite driver available (better-sqlite3 and node:sqlite both failed to load).",
  );
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  author TEXT,
  source_type TEXT NOT NULL DEFAULT 'paste',
  source_url TEXT,
  full_text TEXT NOT NULL DEFAULT '',
  total_chars INTEGER NOT NULL DEFAULT 0,
  word_count INTEGER NOT NULL DEFAULT 0,
  sentence_count INTEGER NOT NULL DEFAULT 0,
  voice TEXT NOT NULL DEFAULT 'Kore',
  style_prompt TEXT,
  speed REAL NOT NULL DEFAULT 1,
  tags TEXT NOT NULL DEFAULT '[]',
  progress_sentence_index INTEGER NOT NULL DEFAULT 0,
  progress_char_offset INTEGER NOT NULL DEFAULT 0,
  progress_updated_at TEXT,
  is_archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sentences (
  doc_id TEXT NOT NULL,
  idx INTEGER NOT NULL,
  text TEXT NOT NULL,
  char_start INTEGER NOT NULL DEFAULT 0,
  char_end INTEGER NOT NULL DEFAULT 0,
  is_paragraph_start INTEGER NOT NULL DEFAULT 0,
  audio_hash TEXT,
  audio_duration_ms INTEGER,
  PRIMARY KEY (doc_id, idx),
  FOREIGN KEY (doc_id) REFERENCES documents(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS audio_cache (
  hash TEXT PRIMARY KEY,
  voice TEXT NOT NULL,
  style_prompt TEXT NOT NULL DEFAULT '',
  text_preview TEXT NOT NULL DEFAULT '',
  chars INTEGER NOT NULL DEFAULT 0,
  file_path TEXT NOT NULL,
  bytes INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  last_used_at TEXT NOT NULL,
  use_count INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS bookmarks (
  id TEXT PRIMARY KEY,
  doc_id TEXT NOT NULL,
  sentence_idx INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (doc_id) REFERENCES documents(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS highlights (
  id TEXT PRIMARY KEY,
  doc_id TEXT NOT NULL,
  sentence_idx INTEGER NOT NULL DEFAULT 0,
  text TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT 'yellow',
  note TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (doc_id) REFERENCES documents(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS folders (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS podcasts (
  id TEXT PRIMARY KEY,
  doc_id TEXT NOT NULL,
  title TEXT NOT NULL,
  script TEXT NOT NULL DEFAULT '[]',
  audio_hash TEXT,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  FOREIGN KEY (doc_id) REFERENCES documents(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS _schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sentences_doc ON sentences(doc_id);
CREATE INDEX IF NOT EXISTS idx_bookmarks_doc ON bookmarks(doc_id);
CREATE INDEX IF NOT EXISTS idx_highlights_doc ON highlights(doc_id);
CREATE INDEX IF NOT EXISTS idx_podcasts_doc ON podcasts(doc_id);
CREATE INDEX IF NOT EXISTS idx_documents_updated ON documents(updated_at);
CREATE TABLE IF NOT EXISTS feeds (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  url TEXT NOT NULL UNIQUE,
  site_url TEXT,
  description TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS feed_items (
  id TEXT PRIMARY KEY,
  feed_id TEXT NOT NULL,
  guid TEXT,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  author TEXT,
  summary TEXT,
  published_at TEXT,
  is_read INTEGER NOT NULL DEFAULT 0,
  doc_id TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (feed_id) REFERENCES feeds(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_feed_items_feed ON feed_items(feed_id);
CREATE INDEX IF NOT EXISTS idx_feed_items_published ON feed_items(published_at);
CREATE TABLE IF NOT EXISTS _sync_tombstones (
  table_name TEXT NOT NULL,
  row_id TEXT NOT NULL,
  deleted_at TEXT NOT NULL,
  PRIMARY KEY (table_name, row_id)
);
CREATE TABLE IF NOT EXISTS _sync_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_tombstones_time ON _sync_tombstones(deleted_at);
`;

export function addColumnIfNotExists(
  db: DbHandle,
  table: string,
  column: string,
  definition: string,
): boolean {
  try {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as {
      name: string;
    }[];
    if (!cols.some((c) => c.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
      return true;
    }
  } catch {
    // Non-fatal fallback
  }
  return false;
}

interface Migration {
  version: number;
  name: string;
  up: (db: DbHandle) => void;
}

const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: "initial_schema",
    up: (db) => {
      db.exec(SCHEMA);
    },
  },
  {
    version: 2,
    name: "add_folder_id_to_documents",
    up: (db) => {
      addColumnIfNotExists(db, "documents", "folder_id", "TEXT");
      db.exec(
        "CREATE INDEX IF NOT EXISTS idx_documents_folder ON documents(folder_id);",
      );
    },
  },
  {
    version: 3,
    name: "add_extensible_metadata_json_columns",
    up: (db) => {
      addColumnIfNotExists(
        db,
        "documents",
        "metadata",
        "TEXT NOT NULL DEFAULT '{}'",
      );
      addColumnIfNotExists(
        db,
        "sentences",
        "metadata",
        "TEXT NOT NULL DEFAULT '{}'",
      );
      addColumnIfNotExists(
        db,
        "highlights",
        "metadata",
        "TEXT NOT NULL DEFAULT '{}'",
      );
      addColumnIfNotExists(
        db,
        "folders",
        "metadata",
        "TEXT NOT NULL DEFAULT '{}'",
      );
      addColumnIfNotExists(
        db,
        "podcasts",
        "metadata",
        "TEXT NOT NULL DEFAULT '{}'",
      );
    },
  },
  {
    version: 4,
    name: "add_pronunciation_dictionary_table",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS pronunciation_dictionary (
          id TEXT PRIMARY KEY,
          word TEXT NOT NULL UNIQUE,
          replacement TEXT NOT NULL,
          case_sensitive INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_pronunciation_word ON pronunciation_dictionary(word);
      `);
    },
  },
  {
    version: 5,
    name: "add_reading_sessions_and_stats_table",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS reading_sessions (
          id TEXT PRIMARY KEY,
          doc_id TEXT NOT NULL,
          duration_seconds INTEGER NOT NULL DEFAULT 0,
          words_read INTEGER NOT NULL DEFAULT 0,
          speed REAL NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          FOREIGN KEY(doc_id) REFERENCES documents(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_sessions_doc ON reading_sessions(doc_id);
        CREATE INDEX IF NOT EXISTS idx_sessions_date ON reading_sessions(created_at);
      `);
    },
  },
  {
    version: 6,
    name: "add_sync_support_columns_and_tables",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS _sync_tombstones (
          table_name TEXT NOT NULL,
          row_id TEXT NOT NULL,
          deleted_at TEXT NOT NULL,
          PRIMARY KEY (table_name, row_id)
        );
        CREATE TABLE IF NOT EXISTS _sync_meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_tombstones_time ON _sync_tombstones(deleted_at);
      `);
      for (const table of [
        "bookmarks",
        "highlights",
        "folders",
        "podcasts",
        "pronunciation_dictionary",
      ]) {
        if (addColumnIfNotExists(db, table, "updated_at", "TEXT NOT NULL DEFAULT ''")) {
          db.exec(
            `UPDATE ${table} SET updated_at = created_at WHERE updated_at = '';`,
          );
        }
      }
    },
  },
  {
    version: 7,
    name: "add_feeds_and_feed_items_tables",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS feeds (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          url TEXT NOT NULL UNIQUE,
          site_url TEXT,
          description TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS feed_items (
          id TEXT PRIMARY KEY,
          feed_id TEXT NOT NULL,
          guid TEXT,
          title TEXT NOT NULL,
          url TEXT NOT NULL,
          author TEXT,
          summary TEXT,
          published_at TEXT,
          is_read INTEGER NOT NULL DEFAULT 0,
          doc_id TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (feed_id) REFERENCES feeds(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_feed_items_feed ON feed_items(feed_id);
        CREATE INDEX IF NOT EXISTS idx_feed_items_published ON feed_items(published_at);
      `);
    },
  },
  {
    version: 8,
    name: "add_is_paragraph_start_and_feed_indexes",
    up: (db) => {
      addColumnIfNotExists(
        db,
        "sentences",
        "is_paragraph_start",
        "INTEGER NOT NULL DEFAULT 0",
      );
      db.exec(
        "CREATE INDEX IF NOT EXISTS idx_feed_items_feed_guid ON feed_items(feed_id, guid); CREATE INDEX IF NOT EXISTS idx_feed_items_feed_url ON feed_items(feed_id, url);",
      );
    },
  },
];

function runMigrations(db: DbHandle): void {
  db.exec(SCHEMA);

  const appliedRows = db
    .prepare("SELECT version FROM _schema_migrations")
    .all() as { version: number }[];
  const appliedSet = new Set(appliedRows.map((r) => r.version));

  for (const m of MIGRATIONS) {
    if (!appliedSet.has(m.version)) {
      try {
        m.up(db);
        const now = new Date().toISOString();
        db.prepare(
          "INSERT INTO _schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
        ).run(m.version, m.name, now);
      } catch (err) {
        console.error(`Migration ${m.version} (${m.name}) failed:`, err);
      }
    }
  }

  const latest = MIGRATIONS[MIGRATIONS.length - 1]?.version ?? 1;
  const now = new Date().toISOString();
  db.prepare(
    "INSERT INTO settings (key, value, updated_at) VALUES ('schema_version', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
  ).run(String(latest), now);
}

/** One-time upgrade: copy a pre-rename vocalflow.db (+WAL) to voxshelf.db. */
function migrateLegacyDb(targetDbPath: string, legacyDbPath: string): void {
  if (targetDbPath === legacyDbPath) return;
  try {
    if (existsSync(targetDbPath) || !existsSync(legacyDbPath)) return;
    for (const suffix of ["", "-wal", "-shm"]) {
      const src = legacyDbPath + suffix;
      if (existsSync(src)) copyFileSync(src, targetDbPath + suffix);
    }
    console.log(`Migrated legacy database ${legacyDbPath} to ${targetDbPath}.`);
  } catch (err) {
    console.error("Legacy database migration failed:", err);
  }
}

function closeEntry(entry: PoolEntry): void {
  if (entry.closing) return;
  entry.closing = true;
  const pool = getPool();
  pool.entries.delete(entry.key);
  try {
    entry.handle.exec("PRAGMA wal_checkpoint(TRUNCATE);");
  } catch {
    // Ignore checkpoint errors during teardown.
  }
  try {
    entry.handle.close();
  } catch {
    // Ignore close errors.
  }
}

function evictLruIfNeeded(): void {
  const pool = getPool();
  const limit = maxOpenUserDbs();
  while (pool.entries.size > limit) {
    let oldest: PoolEntry | null = null;
    for (const entry of pool.entries.values()) {
      if (entry.pins > 0 || entry.closing || entry.storageRoot === "legacy") {
        continue;
      }
      if (!oldest || entry.lastUsedAt < oldest.lastUsedAt) {
        oldest = entry;
      }
    }
    if (!oldest) break;
    closeEntry(oldest);
  }
}

export function sweepIdleUserDbs(now = Date.now()): number {
  const pool = getPool();
  const ttl = idleDbTtlMs();
  let evicted = 0;
  for (const entry of Array.from(pool.entries.values())) {
    if (entry.pins > 0 || entry.closing || entry.storageRoot === "legacy") {
      continue;
    }
    if (now - entry.lastUsedAt > ttl) {
      closeEntry(entry);
      evicted += 1;
    }
  }
  return evicted;
}

function ensureSweepTimer(): void {
  const pool = getPool();
  if (pool.sweepTimer) return;
  const timer = setInterval(() => {
    sweepIdleUserDbs();
  }, 60_000);
  timer.unref?.();
  pool.sweepTimer = timer;
}

export function setMultiUserStrictGuard(fn: (() => boolean) | null): void {
  getPool().multiUserStrictGuard = fn;
}

function resolveActiveScope(): Pick<UserScope, "userId" | "storageRoot"> {
  const scope = currentUserScope();
  if (scope) return scope;
  const guard = getPool().multiUserStrictGuard;
  if (guard && guard()) {
    throw new Error("Missing user scope in multi-user mode.");
  }
  return DEFAULT_SINGLE_SCOPE;
}

function getPoolEntry(
  scope: Pick<UserScope, "userId" | "storageRoot">,
): PoolEntry {
  const pool = getPool();
  const paths = resolveUserPaths(scope.userId, scope.storageRoot);
  const resolvedPath = path.resolve(paths.dbPath);
  const key = `${scope.userId}:${resolvedPath}`;

  const existing = pool.entries.get(key);
  if (existing && !existing.closing) {
    existing.lastUsedAt = Date.now();
    return existing;
  }

  ensureDirs(paths);
  if (scope.storageRoot === "legacy") {
    migrateLegacyDb(paths.dbPath, getLegacyVocalflowDbPath());
  }

  const { handle, engine } = openSqliteFile(paths.dbPath);
  runMigrations(handle);

  const entry: PoolEntry = {
    key,
    userId: scope.userId,
    storageRoot: scope.storageRoot,
    dbPath: resolvedPath,
    handle,
    engine,
    lastUsedAt: Date.now(),
    pins: 0,
    closing: false,
  };
  pool.entries.set(key, entry);
  pool.lastEngine = engine;
  ensureSweepTimer();
  evictLruIfNeeded();
  return entry;
}

export function dbEngine(): string {
  return getPool().lastEngine;
}

export function getOpenUserDbCount(): number {
  return getPool().entries.size;
}

export function getPooledDbIfOpen(
  userId: string,
  storageRoot: "legacy" | "users",
): DbHandle | null {
  const paths = resolveUserPaths(userId, storageRoot);
  const key = `${userId}:${path.resolve(paths.dbPath)}`;
  const entry = getPool().entries.get(key);
  if (!entry || entry.closing) return null;
  entry.lastUsedAt = Date.now();
  return entry.handle;
}

export function getDbForUser(
  scope: Pick<UserScope, "userId" | "storageRoot">,
): DbHandle {
  return getPoolEntry(scope).handle;
}

export function getDb(): DbHandle {
  return getPoolEntry(resolveActiveScope()).handle;
}

export function evictUserDb(userId: string): void {
  const pool = getPool();
  for (const entry of Array.from(pool.entries.values())) {
    if (entry.userId === userId) {
      closeEntry(entry);
    }
  }
}

export function closeAllUserDbs(): void {
  const pool = getPool();
  for (const entry of Array.from(pool.entries.values())) {
    closeEntry(entry);
  }
  if (pool.sweepTimer) {
    clearInterval(pool.sweepTimer);
    pool.sweepTimer = null;
  }
}

export function dbGet<T>(sql: string, ...params: unknown[]): T | undefined {
  return getDb().prepare(sql).get(...params) as T | undefined;
}

export function dbAll<T>(sql: string, ...params: unknown[]): T[] {
  return getDb().prepare(sql).all(...params) as T[];
}

export function dbRun(sql: string, ...params: unknown[]): RunResult {
  return getDb().prepare(sql).run(...params);
}

/**
 * Run `fn` inside a single SQLite transaction (all-or-nothing).
 * Pins the pooled DB handle so LRU eviction cannot close it mid-transaction.
 */
export function dbTransaction<T>(fn: () => T): T {
  const entry = getPoolEntry(resolveActiveScope());
  entry.pins += 1;
  entry.handle.exec("BEGIN IMMEDIATE");
  try {
    const out = fn();
    entry.handle.exec("COMMIT");
    return out;
  } catch (err) {
    try {
      entry.handle.exec("ROLLBACK");
    } catch {
      // Ignore rollback errors; the original error is what matters.
    }
    throw err;
  } finally {
    entry.pins = Math.max(0, entry.pins - 1);
    entry.lastUsedAt = Date.now();
  }
}

/**
 * Record a delete so two-way sync can propagate it. Keeps the newest
 * deleted_at per row; tombstones are never pruned automatically (see SYNC.md).
 */
export function recordTombstone(table: string, rowId: string): void {
  dbRun(
    `INSERT INTO _sync_tombstones (table_name, row_id, deleted_at) VALUES (?, ?, ?)
     ON CONFLICT(table_name, row_id) DO UPDATE SET deleted_at = excluded.deleted_at
     WHERE excluded.deleted_at > _sync_tombstones.deleted_at`,
    table,
    rowId,
    new Date().toISOString(),
  );
}

/** Device-local key/value store (server URL, sync cursors). Never synced. */
export function getSyncMeta(key: string, fallback = ""): string {
  try {
    const row = dbGet<{ value: string }>(
      "SELECT value FROM _sync_meta WHERE key = ?",
      key,
    );
    return row?.value ?? fallback;
  } catch {
    return fallback;
  }
}

export function setSyncMeta(key: string, value: string): void {
  dbRun(
    "INSERT INTO _sync_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    key,
    value,
  );
}
