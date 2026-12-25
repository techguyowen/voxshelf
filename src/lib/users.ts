import path from "path";
import { existsSync, rmSync } from "fs";
import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from "crypto";
import {
  evictUserDb,
  getPooledDbIfOpen,
  openSqliteFile,
  setMultiUserStrictGuard,
  type DbHandle,
} from "./db";
import {
  ensureAuthDir,
  ensureDirs,
  getAuthDbPath,
  getLegacyTargetDbPath,
  getLegacyVocalflowDbPath,
  getUsersDir,
  isPathInside,
  resolveUserPaths,
} from "./paths";
import type { UserScope } from "./userContext";
import type {
  AdminUserSummary,
  ApiTokenSummary,
  PublicUser,
  UserAuthSource,
  UserRole,
} from "./types";

export class UserAuthError extends Error {
  status: number;
  code: string;

  constructor(message: string, status = 400, code = "BAD_REQUEST") {
    super(message);
    this.name = "UserAuthError";
    this.status = status;
    this.code = code;
  }
}

export interface UserRecord extends PublicUser {
  passwordHash: string | null;
  storageRoot: "legacy" | "users";
  updatedAt: string;
}

interface AuthDbState {
  path: string;
  handle: DbHandle;
}

const AUTH_DB_KEY = Symbol.for("voxshelf.authDb");
const globalStore = globalThis as Record<symbol, AuthDbState | undefined>;

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;
const SCRYPT_MAXMEM = 32 * 1024 * 1024;

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const TOUCH_THROTTLE_MS = 5 * 60 * 1000;

const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{1,31}$/;

// Dummy hash used to equalize timing when a username does not exist.
const DUMMY_SCRYPT_SALT = Buffer.from("voxshelf-dummy-salt");

const AUTH_SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  password_hash TEXT,
  role TEXT NOT NULL DEFAULT 'user',
  auth_source TEXT NOT NULL DEFAULT 'local',
  is_disabled INTEGER NOT NULL DEFAULT 0,
  allow_server_gemini_key INTEGER NOT NULL DEFAULT 0,
  storage_root TEXT NOT NULL DEFAULT 'users',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_login_at TEXT
);
CREATE TABLE IF NOT EXISTS user_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  user_agent TEXT,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS api_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  label TEXT NOT NULL,
  token_prefix TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  scopes TEXT NOT NULL DEFAULT '["sync"]',
  last_used_at TEXT,
  expires_at TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS server_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_user_sessions_expires ON user_sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_api_tokens_user ON api_tokens(user_id);
`;

function sha256Hex(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

function scryptAsync(
  password: string,
  salt: Buffer,
  keylen: number,
  N: number,
  r: number,
  p: number,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(
      password,
      salt,
      keylen,
      { N, r, p, maxmem: SCRYPT_MAXMEM },
      (err, derivedKey) => {
        if (err) reject(err);
        else resolve(derivedKey);
      },
    );
  });
}

export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase();
}

export function validateUsername(raw: string): string {
  const normalized = normalizeUsername(raw);
  if (!USERNAME_RE.test(normalized)) {
    throw new UserAuthError(
      "Username must be 2–32 characters using letters, numbers, '.', '_' or '-', starting with a letter or number.",
      400,
      "INVALID_USERNAME",
    );
  }
  return normalized;
}

export function validatePassword(password: string): void {
  if (
    typeof password !== "string" ||
    password.length < 8 ||
    password.length > 128
  ) {
    throw new UserAuthError(
      "Password must be between 8 and 128 characters.",
      400,
      "INVALID_PASSWORD",
    );
  }
}

export function sanitizeProxyUsername(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  if (USERNAME_RE.test(trimmed)) return trimmed;
  let cleaned = trimmed
    .replace(/[^a-z0-9._-]+/g, "_")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/_+/g, "_");
  if (cleaned.length < 2) {
    const suffix = sha256Hex(trimmed || raw).slice(0, 8);
    cleaned = `u_${suffix}`;
  }
  if (cleaned.length > 32) {
    const suffix = sha256Hex(trimmed).slice(0, 6);
    cleaned = `${cleaned.slice(0, 25)}_${suffix}`;
  }
  return cleaned;
}

export async function hashPassword(password: string): Promise<string> {
  validatePassword(password);
  const salt = randomBytes(16);
  const derived = await scryptAsync(
    password,
    salt,
    SCRYPT_KEYLEN,
    SCRYPT_N,
    SCRYPT_R,
    SCRYPT_P,
  );
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString("base64url")}$${derived.toString("base64url")}`;
}

export async function verifyPassword(
  password: string,
  storedHash: string | null | undefined,
): Promise<boolean> {
  if (!storedHash || typeof password !== "string" || password.length === 0) {
    return false;
  }
  const parts = storedHash.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const N = Number.parseInt(parts[1], 10);
  const r = Number.parseInt(parts[2], 10);
  const p = Number.parseInt(parts[3], 10);
  if (
    !Number.isFinite(N) ||
    !Number.isFinite(r) ||
    !Number.isFinite(p) ||
    N < 1024 ||
    N > 131072 ||
    r < 1 ||
    r > 32 ||
    p < 1 ||
    p > 16
  ) {
    return false;
  }
  const salt = Buffer.from(parts[4], "base64url");
  const expected = Buffer.from(parts[5], "base64url");
  if (salt.length === 0 || expected.length === 0) return false;
  try {
    const derived = await scryptAsync(password, salt, expected.length, N, r, p);
    if (derived.length !== expected.length) return false;
    return timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function hasAuthDbFile(): boolean {
  return existsSync(getAuthDbPath());
}

export function closeAuthDb(): void {
  const existing = globalStore[AUTH_DB_KEY];
  if (!existing) return;
  delete globalStore[AUTH_DB_KEY];
  try {
    existing.handle.exec("PRAGMA wal_checkpoint(TRUNCATE);");
  } catch {
    // Ignore checkpoint errors during teardown.
  }
  try {
    existing.handle.close();
  } catch {
    // Ignore close errors.
  }
}

export function getAuthDb(): DbHandle {
  const targetPath = path.resolve(getAuthDbPath());
  const existing = globalStore[AUTH_DB_KEY];
  if (existing) {
    if (existing.path === targetPath) return existing.handle;
    closeAuthDb();
  }
  ensureAuthDir();
  const { handle } = openSqliteFile(targetPath);
  handle.exec(AUTH_SCHEMA);
  globalStore[AUTH_DB_KEY] = { path: targetPath, handle };
  return handle;
}

function authTransaction<T>(fn: (db: DbHandle) => T): T {
  const db = getAuthDb();
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = fn(db);
    db.exec("COMMIT");
    return out;
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // Preserve original error.
    }
    throw err;
  }
}

export function getServerMeta(key: string): string | null {
  if (!hasAuthDbFile()) return null;
  const row = getAuthDb()
    .prepare("SELECT value FROM server_meta WHERE key = ?")
    .get(key) as { value?: string } | undefined;
  return row?.value ?? null;
}

export function setServerMeta(key: string, value: string): void {
  const now = new Date().toISOString();
  getAuthDb()
    .prepare(
      "INSERT INTO server_meta (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    )
    .run(key, value, now);
}

export function countUsers(): number {
  if (!hasAuthDbFile()) return 0;
  const row = getAuthDb()
    .prepare("SELECT COUNT(*) AS c FROM users")
    .get() as { c?: number } | undefined;
  return Number(row?.c ?? 0);
}

export function countActiveAdmins(): number {
  if (!hasAuthDbFile()) return 0;
  const row = getAuthDb()
    .prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'admin' AND is_disabled = 0")
    .get() as { c?: number } | undefined;
  return Number(row?.c ?? 0);
}

export function isMultiUserActive(): boolean {
  const envFlag = (process.env.MULTI_USER || "").trim().toLowerCase();
  if (envFlag === "1" || envFlag === "true") return true;
  if ((process.env.TRUSTED_AUTH_HEADER || "").trim().length > 0) return true;
  if (!hasAuthDbFile()) return false;
  if (getServerMeta("multi_user_enabled") === "1") return true;
  return countUsers() > 0;
}

// Register strict DB guard so un-scoped DB access fails closed in multi-user mode.
setMultiUserStrictGuard(() => isMultiUserActive());

export function isRegistrationOpen(): boolean {
  const stored = getServerMeta("registration_open");
  if (stored === "1") return true;
  if (stored === "0") return false;
  return (process.env.ALLOW_SIGNUP || "").trim() === "1";
}

export function setRegistrationOpen(open: boolean): void {
  setServerMeta("registration_open", open ? "1" : "0");
}

export function getAllowServerGeminiKeyDefault(): boolean {
  const stored = getServerMeta("allow_server_gemini_key_default");
  if (stored === "1") return true;
  if (stored === "0") return false;
  return (process.env.ALLOW_SHARED_GEMINI_KEY || "").trim() === "1";
}

export function setAllowServerGeminiKeyDefault(allow: boolean): void {
  setServerMeta("allow_server_gemini_key_default", allow ? "1" : "0");
}

function rowToUserRecord(row: Record<string, unknown>): UserRecord {
  return {
    id: String(row.id),
    username: String(row.username),
    displayName: String(row.display_name),
    passwordHash: row.password_hash ? String(row.password_hash) : null,
    role: row.role === "admin" ? "admin" : "user",
    authSource: row.auth_source === "proxy" ? "proxy" : "local",
    disabled: Boolean(row.is_disabled),
    allowServerGeminiKey: Boolean(row.allow_server_gemini_key),
    storageRoot: row.storage_root === "legacy" ? "legacy" : "users",
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    lastLoginAt: row.last_login_at ? String(row.last_login_at) : null,
  };
}

export function toPublicUser(user: UserRecord): PublicUser {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
    authSource: user.authSource,
    disabled: user.disabled,
    allowServerGeminiKey: user.allowServerGeminiKey,
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt,
  };
}

export function userRecordToScope(
  user: UserRecord,
  authMethod: UserScope["authMethod"],
  tokenScopes?: ReadonlyArray<"sync" | "api">,
): UserScope {
  return {
    userId: user.id,
    username: user.username,
    role: user.role,
    authMode: "multi-user",
    storageRoot: user.storageRoot,
    allowServerGeminiKey: user.allowServerGeminiKey,
    authMethod,
    tokenScopes,
  };
}

export function getUserRecordById(userId: string): UserRecord | null {
  if (!hasAuthDbFile()) return null;
  const row = getAuthDb()
    .prepare("SELECT * FROM users WHERE id = ?")
    .get(userId);
  return row ? rowToUserRecord(row) : null;
}

export function getUserRecordByUsername(username: string): UserRecord | null {
  if (!hasAuthDbFile()) return null;
  const row = getAuthDb()
    .prepare("SELECT * FROM users WHERE username = ? COLLATE NOCASE")
    .get(normalizeUsername(username));
  return row ? rowToUserRecord(row) : null;
}

function hasLegacyDbOnDisk(): boolean {
  return (
    existsSync(getLegacyTargetDbPath()) ||
    existsSync(getLegacyVocalflowDbPath())
  );
}

export async function setupFirstAdmin(input: {
  username: string;
  displayName?: string;
  password: string;
}): Promise<PublicUser> {
  const username = validateUsername(input.username);
  validatePassword(input.password);
  if (countUsers() > 0) {
    throw new UserAuthError(
      "Initial admin account is already configured.",
      409,
      "ALREADY_SETUP",
    );
  }
  const passwordHash = await hashPassword(input.password);
  const displayName = (input.displayName || "").trim() || username;
  const now = new Date().toISOString();

  const created = authTransaction((db) => {
    const existingCount = Number(
      (db.prepare("SELECT COUNT(*) AS c FROM users").get() as { c?: number })
        ?.c ?? 0,
    );
    if (existingCount > 0) {
      throw new UserAuthError(
        "Initial admin account is already configured.",
        409,
        "ALREADY_SETUP",
      );
    }
    const useLegacy = hasLegacyDbOnDisk();
    const id = useLegacy ? "default" : `usr_${randomUUID()}`;
    const storageRoot: "legacy" | "users" = useLegacy ? "legacy" : "users";

    db.prepare(
      `INSERT INTO users (
        id, username, display_name, password_hash, role, auth_source,
        is_disabled, allow_server_gemini_key, storage_root, created_at, updated_at, last_login_at
      ) VALUES (?, ?, ?, ?, 'admin', 'local', 0, 1, ?, ?, ?, NULL)`,
    ).run(id, username, displayName, passwordHash, storageRoot, now, now);

    db.prepare(
      "INSERT INTO server_meta (key, value, updated_at) VALUES ('multi_user_enabled', '1', ?) ON CONFLICT(key) DO UPDATE SET value = '1', updated_at = excluded.updated_at",
    ).run(now);

    const row = db.prepare("SELECT * FROM users WHERE id = ?").get(id);
    return rowToUserRecord(row!);
  });

  ensureDirs(resolveUserPaths(created.id, created.storageRoot));
  return toPublicUser(created);
}

export async function createUser(input: {
  username: string;
  displayName?: string;
  password?: string;
  role?: UserRole;
  authSource?: UserAuthSource;
  allowServerGeminiKey?: boolean;
  storageRoot?: "legacy" | "users";
}): Promise<PublicUser> {
  const username = validateUsername(input.username);
  const authSource: UserAuthSource = input.authSource ?? "local";
  let passwordHash: string | null = null;
  if (authSource === "local") {
    if (!input.password) {
      throw new UserAuthError("Password is required.", 400, "INVALID_PASSWORD");
    }
    passwordHash = await hashPassword(input.password);
  } else if (input.password) {
    passwordHash = await hashPassword(input.password);
  }

  const role: UserRole = input.role ?? "user";
  const allowServerGeminiKey =
    input.allowServerGeminiKey ??
    (role === "admin" ? true : getAllowServerGeminiKeyDefault());
  const storageRoot: "legacy" | "users" = input.storageRoot ?? "users";
  const id = storageRoot === "legacy" ? "default" : `usr_${randomUUID()}`;
  const displayName = (input.displayName || "").trim() || username;
  const now = new Date().toISOString();

  let created: UserRecord;
  try {
    created = authTransaction((db) => {
      db.prepare(
        `INSERT INTO users (
          id, username, display_name, password_hash, role, auth_source,
          is_disabled, allow_server_gemini_key, storage_root, created_at, updated_at, last_login_at
        ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, NULL)`,
      ).run(
        id,
        username,
        displayName,
        passwordHash,
        role,
        authSource,
        allowServerGeminiKey ? 1 : 0,
        storageRoot,
        now,
        now,
      );
      const row = db.prepare("SELECT * FROM users WHERE id = ?").get(id);
      return rowToUserRecord(row!);
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    if (/UNIQUE|constraint/i.test(msg)) {
      throw new UserAuthError(
        "Username is already taken.",
        409,
        "USERNAME_TAKEN",
      );
    }
    throw err;
  }

  ensureDirs(resolveUserPaths(created.id, created.storageRoot));
  return toPublicUser(created);
}

export async function authenticateLocalUser(
  username: string,
  password: string,
): Promise<UserRecord | null> {
  const user = getUserRecordByUsername(username);
  if (!user || user.authSource !== "local" || !user.passwordHash) {
    await scryptAsync(
      password || "invalid",
      DUMMY_SCRYPT_SALT,
      SCRYPT_KEYLEN,
      SCRYPT_N,
      SCRYPT_R,
      SCRYPT_P,
    ).catch(() => {});
    return null;
  }
  const ok = await verifyPassword(password, user.passwordHash);
  if (!ok) return null;
  if (user.disabled) {
    throw new UserAuthError("Account is disabled.", 403, "ACCOUNT_DISABLED");
  }
  const now = new Date().toISOString();
  getAuthDb()
    .prepare("UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?")
    .run(now, now, user.id);
  return { ...user, lastLoginAt: now, updatedAt: now };
}

export async function changeUserPassword(
  userId: string,
  newPassword: string,
  keepSessionId?: string,
): Promise<void> {
  const existing = getUserRecordById(userId);
  if (!existing) {
    throw new UserAuthError("User not found.", 404, "USER_NOT_FOUND");
  }
  const passwordHash = await hashPassword(newPassword);
  const now = new Date().toISOString();
  authTransaction((db) => {
    db.prepare(
      "UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?",
    ).run(passwordHash, now, userId);
    if (keepSessionId) {
      db.prepare(
        "DELETE FROM user_sessions WHERE user_id = ? AND id != ?",
      ).run(userId, keepSessionId);
    }
  });
}

export async function updateUser(
  userId: string,
  patch: {
    displayName?: string;
    role?: UserRole;
    disabled?: boolean;
    allowServerGeminiKey?: boolean;
    password?: string;
  },
): Promise<PublicUser> {
  const existing = getUserRecordById(userId);
  if (!existing) {
    throw new UserAuthError("User not found.", 404, "USER_NOT_FOUND");
  }

  let newPasswordHash: string | undefined;
  if (patch.password !== undefined) {
    newPasswordHash = await hashPassword(patch.password);
  }

  const now = new Date().toISOString();
  const updated = authTransaction((db) => {
    const currentRow = db
      .prepare("SELECT * FROM users WHERE id = ?")
      .get(userId);
    if (!currentRow) {
      throw new UserAuthError("User not found.", 404, "USER_NOT_FOUND");
    }
    const current = rowToUserRecord(currentRow);
    const nextRole: UserRole = patch.role ?? current.role;
    const nextDisabled: boolean = patch.disabled ?? current.disabled;

    const currentlyActiveAdmin = current.role === "admin" && !current.disabled;
    const losingAdmin = nextRole !== "admin" || nextDisabled;
    if (currentlyActiveAdmin && losingAdmin) {
      const adminCount = Number(
        (
          db
            .prepare(
              "SELECT COUNT(*) AS c FROM users WHERE role = 'admin' AND is_disabled = 0",
            )
            .get() as { c?: number }
        )?.c ?? 0,
      );
      if (adminCount <= 1) {
        throw new UserAuthError(
          "Cannot demote or disable the last active admin.",
          409,
          "LAST_ADMIN",
        );
      }
    }

    const nextDisplayName =
      patch.displayName !== undefined
        ? patch.displayName.trim() || current.username
        : current.displayName;
    const nextAllowKey =
      patch.allowServerGeminiKey ?? current.allowServerGeminiKey;
    const nextPasswordHash =
      newPasswordHash !== undefined ? newPasswordHash : current.passwordHash;

    db.prepare(
      `UPDATE users
       SET display_name = ?, role = ?, is_disabled = ?, allow_server_gemini_key = ?,
           password_hash = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      nextDisplayName,
      nextRole,
      nextDisabled ? 1 : 0,
      nextAllowKey ? 1 : 0,
      nextPasswordHash,
      now,
      userId,
    );

    if (nextDisabled) {
      db.prepare("DELETE FROM user_sessions WHERE user_id = ?").run(userId);
      db.prepare(
        "UPDATE api_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL",
      ).run(now, userId);
    }

    const refreshed = db
      .prepare("SELECT * FROM users WHERE id = ?")
      .get(userId);
    return rowToUserRecord(refreshed!);
  });

  return toPublicUser(updated);
}

export function deleteUser(userId: string, actorUserId?: string): void {
  if (actorUserId && userId === actorUserId) {
    throw new UserAuthError(
      "Cannot delete your own account.",
      400,
      "CANNOT_DELETE_SELF",
    );
  }
  const now = new Date().toISOString();
  const target = authTransaction((db) => {
    const row = db.prepare("SELECT * FROM users WHERE id = ?").get(userId);
    if (!row) {
      throw new UserAuthError("User not found.", 404, "USER_NOT_FOUND");
    }
    const user = rowToUserRecord(row);
    if (user.role === "admin" && !user.disabled) {
      const adminCount = Number(
        (
          db
            .prepare(
              "SELECT COUNT(*) AS c FROM users WHERE role = 'admin' AND is_disabled = 0",
            )
            .get() as { c?: number }
        )?.c ?? 0,
      );
      if (adminCount <= 1) {
        throw new UserAuthError(
          "Cannot delete the last active admin.",
          409,
          "LAST_ADMIN",
        );
      }
    }

    db.prepare(
      "UPDATE users SET is_disabled = 1, updated_at = ? WHERE id = ?",
    ).run(now, userId);
    db.prepare("DELETE FROM user_sessions WHERE user_id = ?").run(userId);
    db.prepare(
      "UPDATE api_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL",
    ).run(now, userId);
    return user;
  });

  evictUserDb(userId);
  getAuthDb().prepare("DELETE FROM users WHERE id = ?").run(userId);

  if (target.storageRoot === "users") {
    const userDir = resolveUserPaths(userId, "users").baseDir;
    if (isPathInside(getUsersDir(), userDir)) {
      rmSync(userDir, { recursive: true, force: true });
    }
  }
}

export function getUserDocCount(
  userId: string,
  storageRoot: "legacy" | "users",
): number {
  const paths = resolveUserPaths(userId, storageRoot);
  if (!existsSync(paths.dbPath)) return 0;

  const pooled = getPooledDbIfOpen(userId, storageRoot);
  if (pooled) {
    try {
      const row = pooled
        .prepare("SELECT COUNT(*) AS c FROM documents")
        .get() as { c?: number } | undefined;
      return Number(row?.c ?? 0);
    } catch {
      return 0;
    }
  }

  let tempHandle: DbHandle | null = null;
  try {
    tempHandle = openSqliteFile(paths.dbPath).handle;
    const row = tempHandle
      .prepare("SELECT COUNT(*) AS c FROM documents")
      .get() as { c?: number } | undefined;
    return Number(row?.c ?? 0);
  } catch {
    return 0;
  } finally {
    try {
      tempHandle?.close();
    } catch {
      // Ignore close error.
    }
  }
}

export function listAdminUsers(): AdminUserSummary[] {
  if (!hasAuthDbFile()) return [];
  const rows = getAuthDb()
    .prepare("SELECT * FROM users ORDER BY created_at ASC")
    .all();
  return rows.map((row) => {
    const rec = rowToUserRecord(row);
    return {
      ...toPublicUser(rec),
      docCount: getUserDocCount(rec.id, rec.storageRoot),
      storageRoot: rec.storageRoot,
    };
  });
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

export function createSession(
  userId: string,
  userAgent?: string | null,
  ttlMs = SESSION_TTL_MS,
): { sessionId: string; rawToken: string; expiresAt: string } {
  const rawToken = randomBytes(32).toString("base64url");
  const sessionId = `ses_${randomUUID()}`;
  const tokenHash = sha256Hex(rawToken);
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + ttlMs).toISOString();
  const ua = userAgent ? userAgent.slice(0, 256) : null;

  authTransaction((db) => {
    db.prepare(
      `INSERT INTO user_sessions (id, user_id, token_hash, user_agent, created_at, last_seen_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(sessionId, userId, tokenHash, ua, now, now, expiresAt);
    db.prepare("UPDATE users SET last_login_at = ? WHERE id = ?").run(
      now,
      userId,
    );
  });

  return { sessionId, rawToken, expiresAt };
}

export function resolveSession(
  rawToken: string,
): { sessionId: string; user: UserRecord; expiresAt: string } | null {
  if (!rawToken || !hasAuthDbFile()) return null;
  const db = getAuthDb();
  const tokenHash = sha256Hex(rawToken);
  const row = db
    .prepare(
      `SELECT
        s.id AS session_id,
        s.last_seen_at AS session_last_seen_at,
        s.expires_at AS session_expires_at,
        u.*
       FROM user_sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`,
    )
    .get(tokenHash);
  if (!row) return null;

  const sessionId = String(row.session_id);
  const expiresAt = String(row.session_expires_at);
  const nowMs = Date.now();
  if (Date.parse(expiresAt) <= nowMs) {
    db.prepare("DELETE FROM user_sessions WHERE id = ?").run(sessionId);
    return null;
  }

  const user = rowToUserRecord(row);
  if (user.disabled) return null;

  const lastSeenMs = Date.parse(String(row.session_last_seen_at));
  if (!Number.isFinite(lastSeenMs) || nowMs - lastSeenMs > TOUCH_THROTTLE_MS) {
    db.prepare("UPDATE user_sessions SET last_seen_at = ? WHERE id = ?").run(
      new Date(nowMs).toISOString(),
      sessionId,
    );
  }

  return { sessionId, user, expiresAt };
}

export function revokeSession(rawTokenOrId: string): boolean {
  if (!rawTokenOrId || !hasAuthDbFile()) return false;
  const db = getAuthDb();
  const byHash = db
    .prepare("DELETE FROM user_sessions WHERE token_hash = ?")
    .run(sha256Hex(rawTokenOrId));
  if (byHash.changes > 0) return true;
  const byId = db
    .prepare("DELETE FROM user_sessions WHERE id = ?")
    .run(rawTokenOrId);
  return byId.changes > 0;
}

export function revokeOtherSessions(
  userId: string,
  keepSessionId: string,
): number {
  if (!hasAuthDbFile()) return 0;
  return getAuthDb()
    .prepare("DELETE FROM user_sessions WHERE user_id = ? AND id != ?")
    .run(userId, keepSessionId).changes;
}

export function revokeAllUserSessions(userId: string): number {
  if (!hasAuthDbFile()) return 0;
  return getAuthDb()
    .prepare("DELETE FROM user_sessions WHERE user_id = ?")
    .run(userId).changes;
}

export function countUserSessions(userId: string): number {
  if (!hasAuthDbFile()) return 0;
  const now = new Date().toISOString();
  const row = getAuthDb()
    .prepare(
      "SELECT COUNT(*) AS c FROM user_sessions WHERE user_id = ? AND expires_at > ?",
    )
    .get(userId, now) as { c?: number } | undefined;
  return Number(row?.c ?? 0);
}

export function pruneExpiredSessions(): number {
  if (!hasAuthDbFile()) return 0;
  const now = new Date().toISOString();
  return getAuthDb()
    .prepare("DELETE FROM user_sessions WHERE expires_at <= ?")
    .run(now).changes;
}

// ---------------------------------------------------------------------------
// API Tokens (vxs_...)
// ---------------------------------------------------------------------------

function parseScopes(raw: unknown): ("sync" | "api")[] {
  try {
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!Array.isArray(parsed)) return ["sync"];
    const valid = parsed.filter(
      (s): s is "sync" | "api" => s === "sync" || s === "api",
    );
    return valid.length > 0 ? valid : ["sync"];
  } catch {
    return ["sync"];
  }
}

function rowToTokenSummary(row: Record<string, unknown>): ApiTokenSummary {
  return {
    id: String(row.id),
    label: String(row.label),
    tokenPrefix: String(row.token_prefix),
    scopes: parseScopes(row.scopes),
    lastUsedAt: row.last_used_at ? String(row.last_used_at) : null,
    expiresAt: row.expires_at ? String(row.expires_at) : null,
    revokedAt: row.revoked_at ? String(row.revoked_at) : null,
    createdAt: String(row.created_at),
  };
}

export function createApiToken(
  userId: string,
  opts: {
    label: string;
    scopes?: ("sync" | "api")[];
    expiresAt?: string | null;
  },
): { rawToken: string; token: ApiTokenSummary } {
  const label = opts.label.trim();
  if (!label || label.length > 100) {
    throw new UserAuthError(
      "Token label must be between 1 and 100 characters.",
      400,
      "INVALID_TOKEN_LABEL",
    );
  }
  const scopes = opts.scopes
    ? Array.from(
        new Set(
          opts.scopes.filter(
            (s): s is "sync" | "api" => s === "sync" || s === "api",
          ),
        ),
      )
    : (["sync", "api"] as ("sync" | "api")[]);
  if (scopes.length === 0) {
    throw new UserAuthError(
      "At least one valid scope ('sync' or 'api') is required.",
      400,
      "INVALID_TOKEN_SCOPES",
    );
  }

  const id = `tok_${randomUUID()}`;
  const rawToken = `vxs_${randomBytes(32).toString("base64url")}`;
  const tokenPrefix = rawToken.slice(0, 12);
  const tokenHash = sha256Hex(rawToken);
  const now = new Date().toISOString();
  const expiresAt = opts.expiresAt ?? null;

  getAuthDb()
    .prepare(
      `INSERT INTO api_tokens (
        id, user_id, label, token_prefix, token_hash, scopes, last_used_at, expires_at, revoked_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, NULL, ?)`,
    )
    .run(
      id,
      userId,
      label,
      tokenPrefix,
      tokenHash,
      JSON.stringify(scopes),
      expiresAt,
      now,
    );

  return {
    rawToken,
    token: {
      id,
      label,
      tokenPrefix,
      scopes,
      lastUsedAt: null,
      expiresAt,
      revokedAt: null,
      createdAt: now,
    },
  };
}

export function resolveApiToken(
  rawToken: string,
): { tokenId: string; scopes: ("sync" | "api")[]; user: UserRecord } | null {
  if (!rawToken || !rawToken.startsWith("vxs_") || !hasAuthDbFile()) {
    return null;
  }
  const db = getAuthDb();
  const tokenHash = sha256Hex(rawToken);
  const row = db
    .prepare(
      `SELECT
        t.id AS token_id,
        t.scopes AS token_scopes,
        t.last_used_at AS token_last_used_at,
        t.expires_at AS token_expires_at,
        t.revoked_at AS token_revoked_at,
        u.*
       FROM api_tokens t
       JOIN users u ON u.id = t.user_id
       WHERE t.token_hash = ?`,
    )
    .get(tokenHash);
  if (!row) return null;

  if (row.token_revoked_at) return null;
  const nowMs = Date.now();
  if (row.token_expires_at && Date.parse(String(row.token_expires_at)) <= nowMs) {
    return null;
  }

  const user = rowToUserRecord(row);
  if (user.disabled) return null;

  const tokenId = String(row.token_id);
  const lastUsedMs = row.token_last_used_at
    ? Date.parse(String(row.token_last_used_at))
    : 0;
  if (!lastUsedMs || nowMs - lastUsedMs > TOUCH_THROTTLE_MS) {
    db.prepare("UPDATE api_tokens SET last_used_at = ? WHERE id = ?").run(
      new Date(nowMs).toISOString(),
      tokenId,
    );
  }

  return {
    tokenId,
    scopes: parseScopes(row.token_scopes),
    user,
  };
}

export function listApiTokens(userId: string): ApiTokenSummary[] {
  if (!hasAuthDbFile()) return [];
  const rows = getAuthDb()
    .prepare(
      "SELECT * FROM api_tokens WHERE user_id = ? ORDER BY created_at DESC",
    )
    .all(userId);
  return rows.map(rowToTokenSummary);
}

export function revokeApiToken(userId: string, tokenId: string): boolean {
  if (!hasAuthDbFile()) return false;
  const now = new Date().toISOString();
  const res = getAuthDb()
    .prepare(
      "UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL",
    )
    .run(now, tokenId, userId);
  return res.changes > 0;
}

// ---------------------------------------------------------------------------
// Reverse-Proxy Auto-Provisioning
// ---------------------------------------------------------------------------

function proxyAdminMatch(
  normalizedUsername: string,
  rawUsername: string,
  groups?: string[],
): boolean {
  const adminUsers = (process.env.TRUSTED_AUTH_ADMIN_USERS || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (
    adminUsers.includes(normalizedUsername) ||
    adminUsers.includes(rawUsername.trim().toLowerCase())
  ) {
    return true;
  }
  const adminGroup = (process.env.TRUSTED_AUTH_ADMIN_GROUP || "")
    .trim()
    .toLowerCase();
  if (adminGroup && groups && groups.length > 0) {
    return groups.some((g) => g.trim().toLowerCase() === adminGroup);
  }
  return false;
}

export function resolveOrProvisionProxyUser(input: {
  username: string;
  displayName?: string | null;
  groups?: string[];
}):
  | { ok: true; user: UserRecord; created: boolean }
  | { ok: false; error: string; status: number } {
  const raw = (input.username || "").trim();
  if (!raw) {
    return { ok: false, error: "Missing proxy user header.", status: 401 };
  }
  const username = sanitizeProxyUsername(raw);
  const requestedDisplayName = (input.displayName || "").trim();
  const now = new Date().toISOString();
  const nowMs = Date.now();

  const existing = getUserRecordByUsername(username);
  if (existing) {
    if (existing.disabled) {
      return { ok: false, error: "Account disabled.", status: 403 };
    }
    const nextDisplayName =
      requestedDisplayName && requestedDisplayName !== existing.displayName
        ? requestedDisplayName
        : existing.displayName;
    const lastLoginMs = existing.lastLoginAt
      ? Date.parse(existing.lastLoginAt)
      : 0;
    const shouldTouchLogin =
      !lastLoginMs || nowMs - lastLoginMs > TOUCH_THROTTLE_MS;
    if (nextDisplayName !== existing.displayName || shouldTouchLogin) {
      getAuthDb()
        .prepare(
          "UPDATE users SET display_name = ?, last_login_at = ?, updated_at = ? WHERE id = ?",
        )
        .run(
          nextDisplayName,
          shouldTouchLogin ? now : existing.lastLoginAt,
          now,
          existing.id,
        );
      return {
        ok: true,
        user: {
          ...existing,
          displayName: nextDisplayName,
          lastLoginAt: shouldTouchLogin ? now : existing.lastLoginAt,
          updatedAt: now,
        },
        created: false,
      };
    }
    return { ok: true, user: existing, created: false };
  }

  const outcome = authTransaction((db) => {
    const raced = db
      .prepare("SELECT * FROM users WHERE username = ? COLLATE NOCASE")
      .get(username);
    if (raced) {
      const rec = rowToUserRecord(raced);
      if (rec.disabled) {
        return { ok: false as const, error: "Account disabled.", status: 403 };
      }
      return { ok: true as const, user: rec, created: false };
    }

    const totalUsers = Number(
      (db.prepare("SELECT COUNT(*) AS c FROM users").get() as { c?: number })
        ?.c ?? 0,
    );
    const isFirst = totalUsers === 0;
    const role: UserRole =
      isFirst || proxyAdminMatch(username, raw, input.groups)
        ? "admin"
        : "user";
    const useLegacy = isFirst && hasLegacyDbOnDisk();
    const id = useLegacy ? "default" : `usr_${randomUUID()}`;
    const storageRoot: "legacy" | "users" = useLegacy ? "legacy" : "users";
    const allowKey =
      role === "admin" ? true : getAllowServerGeminiKeyDefault();
    const displayName = requestedDisplayName || raw;

    db.prepare(
      `INSERT INTO users (
        id, username, display_name, password_hash, role, auth_source,
        is_disabled, allow_server_gemini_key, storage_root, created_at, updated_at, last_login_at
      ) VALUES (?, ?, ?, NULL, ?, 'proxy', 0, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      username,
      displayName,
      role,
      allowKey ? 1 : 0,
      storageRoot,
      now,
      now,
      now,
    );

    db.prepare(
      "INSERT INTO server_meta (key, value, updated_at) VALUES ('multi_user_enabled', '1', ?) ON CONFLICT(key) DO UPDATE SET value = '1', updated_at = excluded.updated_at",
    ).run(now);

    const row = db.prepare("SELECT * FROM users WHERE id = ?").get(id);
    return {
      ok: true as const,
      user: rowToUserRecord(row!),
      created: true,
    };
  });

  if (outcome.ok && outcome.created) {
    ensureDirs(resolveUserPaths(outcome.user.id, outcome.user.storageRoot));
  }
  return outcome;
}
