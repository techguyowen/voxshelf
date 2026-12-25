import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { NextRequest as NextRequestType } from "next/server";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "next/server") {
      return nextResolve("next/server.js", context);
    }
    if (specifier.startsWith("./") || specifier.startsWith("../")) {
      try {
        return nextResolve(specifier + ".ts", context);
      } catch {
        // Fall through to default resolution.
      }
    }
    return nextResolve(specifier, context);
  },
});

const { NextRequest } = await import("next/server");
const userContext = await import("../userContext");
const paths = await import("../paths");
const db = await import("../db");
const users = await import("../users");
const auth = await import("../auth");

const ENV_KEYS = [
  "DATA_DIR",
  "DB_PATH",
  "API_KEY",
  "MULTI_USER",
  "ALLOW_SIGNUP",
  "ALLOW_SHARED_GEMINI_KEY",
  "TRUSTED_AUTH_HEADER",
  "TRUSTED_AUTH_NAME_HEADER",
  "TRUSTED_AUTH_GROUPS_HEADER",
  "TRUSTED_AUTH_ADMIN_USERS",
  "TRUSTED_AUTH_ADMIN_GROUP",
  "TRUSTED_AUTH_FALLBACK_LOCAL",
  "MAX_OPEN_USER_DBS",
  "IDLE_DB_TTL_MS",
] as const;

let tempDir = "";
let savedEnv: Record<string, string | undefined> = {};

function clearAuthEnv(): void {
  for (const k of ENV_KEYS) {
    if (k !== "DATA_DIR") delete process.env[k];
  }
}

function makeRequest(
  url: string,
  opts?: {
    method?: string;
    headers?: Record<string, string>;
    cookies?: Record<string, string>;
  },
): NextRequestType {
  const headers = new Headers(opts?.headers);
  if (opts?.cookies) {
    const cookieHeader = Object.entries(opts.cookies)
      .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
      .join("; ");
    headers.set("cookie", cookieHeader);
  }
  return new NextRequest(url, {
    method: opts?.method ?? "GET",
    headers,
  });
}

beforeEach(() => {
  savedEnv = {};
  for (const k of ENV_KEYS) {
    savedEnv[k] = process.env[k];
  }
  clearAuthEnv();
  tempDir = mkdtempSync(path.join(os.tmpdir(), "voxshelf-mu-"));
  process.env.DATA_DIR = tempDir;
  auth.resetAuthRateLimits();
});

afterEach(() => {
  db.closeAllUserDbs();
  users.closeAuthDb();
  auth.resetAuthRateLimits();
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  if (tempDir && existsSync(tempDir)) {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

describe("userContext", () => {
  it("falls back to default scope when not multi-user and throws when strict", () => {
    assert.equal(userContext.currentUserScope(), null);
    assert.equal(userContext.currentUserId(), "default");
    assert.equal(userContext.requireUserScope(false).userId, "default");
    assert.throws(
      () => userContext.requireUserScope(true),
      /Missing user scope/,
    );
  });

  it("isolates concurrent async flows via AsyncLocalStorage", async () => {
    const scopeA = {
      ...userContext.DEFAULT_SINGLE_SCOPE,
      userId: "usr_11111111-1111-4111-8111-111111111111",
      username: "alice",
      storageRoot: "users" as const,
      authMode: "multi-user" as const,
      authMethod: "session" as const,
    };
    const scopeB = {
      ...userContext.DEFAULT_SINGLE_SCOPE,
      userId: "usr_22222222-2222-4222-8222-222222222222",
      username: "bob",
      storageRoot: "users" as const,
      authMode: "multi-user" as const,
      authMethod: "session" as const,
    };

    const [resA, resB] = await Promise.all([
      userContext.runWithUserScope(scopeA, async () => {
        await new Promise((r) => setTimeout(r, 15));
        return userContext.currentUserId();
      }),
      userContext.runWithUserScope(scopeB, async () => {
        await new Promise((r) => setTimeout(r, 5));
        return userContext.currentUserId();
      }),
    ]);

    assert.equal(resA, scopeA.userId);
    assert.equal(resB, scopeB.userId);
    assert.equal(userContext.currentUserScope(), null);
  });
});

describe("paths", () => {
  it("validates user IDs and blocks traversal", () => {
    assert.equal(paths.isValidUserId("default"), true);
    assert.equal(
      paths.isValidUserId("usr_12345678-1234-4123-8123-123456789abc"),
      true,
    );
    assert.equal(paths.isValidUserId("../etc"), false);
    assert.equal(paths.isValidUserId("usr_short"), false);
    assert.equal(paths.isValidUserId("usr_12345678-1234-4123-8123-123456789ABC"), false);
    assert.throws(() => paths.resolveUserPaths("../escape"));
  });

  it("resolves legacy and per-user paths and tracks active UserScope", () => {
    const legacy = paths.resolveUserPaths("default", "legacy");
    assert.equal(legacy.baseDir, tempDir);
    assert.equal(legacy.dbPath, path.join(tempDir, "voxshelf.db"));

    const uid = "usr_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const userP = paths.resolveUserPaths(uid, "users");
    assert.equal(userP.baseDir, path.join(tempDir, "users", uid));
    assert.equal(userP.dbPath, path.join(tempDir, "users", uid, "voxshelf.db"));
    assert.equal(userP.audioDir, path.join(tempDir, "users", uid, "audio"));

    const inside = userContext.runWithUserScope(
      {
        ...userContext.DEFAULT_SINGLE_SCOPE,
        userId: uid,
        storageRoot: "users",
        authMode: "multi-user",
        authMethod: "session",
      },
      () => paths.currentPaths(),
    );
    assert.equal(inside.dbPath, userP.dbPath);
  });

  it("isPathInside rejects traversal and sibling prefix overlap", () => {
    const recDir = path.join(tempDir, "recordings");
    assert.equal(paths.isPathInside(recDir, path.join(recDir, "clip.wav")), true);
    assert.equal(paths.isPathInside(recDir, recDir), false);
    assert.equal(
      paths.isPathInside(recDir, path.join(tempDir, "recordings2", "clip.wav")),
      false,
    );
    assert.equal(
      paths.isPathInside(recDir, path.join(recDir, "..", "auth.db")),
      false,
    );
  });
});

describe("db handle pool & isolation", () => {
  it("isolates per-user SQLite databases and enforces strict multi-user scope guard", async () => {
    const admin = await users.setupFirstAdmin({
      username: "admin",
      password: "Password123!",
    });
    const alice = await users.createUser({
      username: "alice",
      password: "Password123!",
    });

    // Unscoped getDb() fails closed when multi-user is active.
    assert.throws(() => db.getDb(), /Missing user scope/);

    const adminRec = users.getUserRecordById(admin.id)!;
    const aliceRec = users.getUserRecordById(alice.id)!;
    const now = new Date().toISOString();

    userContext.runWithUserScope(
      users.userRecordToScope(adminRec, "session"),
      () => {
        db.dbRun(
          "INSERT INTO documents (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)",
          "doc-admin",
          "Admin Private Doc",
          now,
          now,
        );
      },
    );

    userContext.runWithUserScope(
      users.userRecordToScope(aliceRec, "session"),
      () => {
        db.dbRun(
          "INSERT INTO documents (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)",
          "doc-alice",
          "Alice Private Doc",
          now,
          now,
        );
      },
    );

    const adminDocs = userContext.runWithUserScope(
      users.userRecordToScope(adminRec, "session"),
      () => db.dbAll<{ id: string }>("SELECT id FROM documents"),
    );
    const aliceDocs = userContext.runWithUserScope(
      users.userRecordToScope(aliceRec, "session"),
      () => db.dbAll<{ id: string }>("SELECT id FROM documents"),
    );

    assert.deepEqual(
      adminDocs.map((d) => d.id),
      ["doc-admin"],
    );
    assert.deepEqual(
      aliceDocs.map((d) => d.id),
      ["doc-alice"],
    );
  });

  it("evicts LRU user DBs above MAX_OPEN_USER_DBS and supports idle sweep & transaction pinning", async () => {
    process.env.MAX_OPEN_USER_DBS = "2";
    process.env.IDLE_DB_TTL_MS = "100";

    const u1 = "usr_11111111-1111-4111-8111-111111111111";
    const u2 = "usr_22222222-2222-4222-8222-222222222222";
    const u3 = "usr_33333333-3333-4333-8333-333333333333";

    db.getDbForUser({ userId: u1, storageRoot: "users" });
    db.getDbForUser({ userId: u2, storageRoot: "users" });
    assert.equal(db.getOpenUserDbCount(), 2);

    // Opening a 3rd evicts one unpinned handle.
    db.getDbForUser({ userId: u3, storageRoot: "users" });
    assert.equal(db.getOpenUserDbCount(), 2);

    // Transaction rollback & pinning check.
    const scope3 = {
      ...userContext.DEFAULT_SINGLE_SCOPE,
      userId: u3,
      storageRoot: "users" as const,
    };
    userContext.runWithUserScope(scope3, () => {
      assert.throws(() => {
        db.dbTransaction(() => {
          db.dbRun(
            "INSERT INTO settings (key, value, updated_at) VALUES ('k', 'v', ?)",
            new Date().toISOString(),
          );
          // Opening another user DB mid-transaction must not evict pinned u3.
          db.getDbForUser({ userId: u1, storageRoot: "users" });
          throw new Error("force rollback");
        });
      }, /force rollback/);
      const row = db.dbGet<{ value: string }>(
        "SELECT value FROM settings WHERE key = 'k'",
      );
      assert.equal(row, undefined);
    });

    // Idle sweep evicts entries older than TTL.
    const evicted = db.sweepIdleUserDbs(Date.now() + 500);
    assert.ok(evicted >= 1);
    assert.equal(db.getOpenUserDbCount(), 0);
  });

  it("migrates legacy vocalflow.db on first legacy open", () => {
    const legacyPath = paths.getLegacyVocalflowDbPath();
    const { handle } = db.openSqliteFile(legacyPath);
    handle.exec(
      "CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL);",
    );
    handle
      .prepare(
        "INSERT INTO settings (key, value, updated_at) VALUES ('migrated_marker', 'yes', ?)",
      )
      .run(new Date().toISOString());
    handle.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    handle.close();

    const row = db.dbGet<{ value: string }>(
      "SELECT value FROM settings WHERE key = 'migrated_marker'",
    );
    assert.equal(row?.value, "yes");
    assert.equal(existsSync(paths.getLegacyTargetDbPath()), true);
  });
});

describe("users & auth.db", () => {
  it("does not create auth.db on read-only checks in single-user mode", () => {
    assert.equal(users.hasAuthDbFile(), false);
    assert.equal(users.isMultiUserActive(), false);
    assert.equal(auth.getAuthMode(), "open");
    assert.equal(users.countUsers(), 0);
    assert.equal(users.getServerMeta("multi_user_enabled"), null);
    assert.equal(users.hasAuthDbFile(), false);
  });

  it("hashes and verifies passwords with scrypt and validates usernames/passwords", async () => {
    const hash = await users.hashPassword("CorrectHorseBattery99!");
    assert.match(hash, /^scrypt\$16384\$8\$1\$/);
    assert.equal(await users.verifyPassword("CorrectHorseBattery99!", hash), true);
    assert.equal(await users.verifyPassword("WrongPassword123!", hash), false);
    assert.equal(await users.verifyPassword("CorrectHorseBattery99!", "bad$hash"), false);

    await assert.rejects(() => users.hashPassword("short"), /8 and 128/);
    assert.throws(() => users.validateUsername("a"), /Username/);
    assert.throws(() => users.validateUsername("../bad"), /Username/);
    assert.equal(users.validateUsername("  Alice.Doe_1  "), "alice.doe_1");
  });

  it("setupFirstAdmin inherits legacy DB when present and rejects duplicate setup", async () => {
    // Seed a legacy DB file before enabling multi-user.
    db.getDb();
    db.closeAllUserDbs();

    const admin = await users.setupFirstAdmin({
      username: "owner",
      displayName: "Site Owner",
      password: "OwnerPassword123!",
    });
    assert.equal(admin.id, "default");
    assert.equal(admin.role, "admin");
    assert.equal(admin.allowServerGeminiKey, true);
    assert.equal(users.getUserRecordById(admin.id)?.storageRoot, "legacy");
    assert.equal(users.isMultiUserActive(), true);

    await assert.rejects(
      () =>
        users.setupFirstAdmin({
          username: "second",
          password: "AnotherPassword123!",
        }),
      /already configured/,
    );
  });

  it("enforces last-admin invariant, revokes credentials on disable, and cleans up deleted user data", async () => {
    const admin1 = await users.setupFirstAdmin({
      username: "admin1",
      password: "Password123!",
    });
    const bob = await users.createUser({
      username: "bob",
      password: "Password123!",
    });

    // Cannot demote, disable, or delete last active admin.
    await assert.rejects(
      () => users.updateUser(admin1.id, { role: "user" }),
      /last active admin/,
    );
    await assert.rejects(
      () => users.updateUser(admin1.id, { disabled: true }),
      /last active admin/,
    );
    assert.throws(() => users.deleteUser(admin1.id), /last active admin/);
    assert.throws(
      () => users.deleteUser(admin1.id, admin1.id),
      /own account/,
    );

    // Bob's session and API token must be revoked immediately when disabled.
    const bobSess = users.createSession(bob.id, "TestAgent");
    const bobTok = users.createApiToken(bob.id, { label: "Laptop Sync" });
    assert.ok(users.resolveSession(bobSess.rawToken));
    assert.ok(users.resolveApiToken(bobTok.rawToken));

    await users.updateUser(bob.id, { disabled: true });
    assert.equal(users.resolveSession(bobSess.rawToken), null);
    assert.equal(users.resolveApiToken(bobTok.rawToken), null);
    await assert.rejects(
      () => users.authenticateLocalUser("bob", "Password123!"),
      /disabled/,
    );

    // Write a doc into Bob's DB, check listAdminUsers docCount, then delete Bob.
    const bobRec = users.getUserRecordById(bob.id)!;
    const bobDir = paths.resolveUserPaths(bob.id, "users").baseDir;
    const now = new Date().toISOString();
    userContext.runWithUserScope(users.userRecordToScope(bobRec, "session"), () => {
      db.dbRun(
        "INSERT INTO documents (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)",
        "bob-doc",
        "Bob Doc",
        now,
        now,
      );
    });

    const summary = users.listAdminUsers();
    const bobSummary = summary.find((u) => u.id === bob.id);
    const adminSummary = summary.find((u) => u.id === admin1.id);
    assert.equal(bobSummary?.docCount, 1);
    assert.equal(adminSummary?.docCount, 0);
    // Admin DB should not have been created just to count docs.
    assert.equal(
      existsSync(paths.resolveUserPaths(admin1.id, "users").dbPath),
      false,
    );

    users.deleteUser(bob.id, admin1.id);
    assert.equal(users.getUserRecordById(bob.id), null);
    assert.equal(existsSync(bobDir), false);
  });

  it("manages server_meta flags for registration and default shared Gemini key", async () => {
    assert.equal(users.isRegistrationOpen(), false);
    assert.equal(users.getAllowServerGeminiKeyDefault(), false);

    process.env.ALLOW_SIGNUP = "1";
    process.env.ALLOW_SHARED_GEMINI_KEY = "1";
    assert.equal(users.isRegistrationOpen(), true);
    assert.equal(users.getAllowServerGeminiKeyDefault(), true);

    users.setRegistrationOpen(false);
    users.setAllowServerGeminiKeyDefault(false);
    assert.equal(users.isRegistrationOpen(), false);
    assert.equal(users.getAllowServerGeminiKeyDefault(), false);

    users.setAllowServerGeminiKeyDefault(true);
    const u = await users.createUser({
      username: "sharedkeyuser",
      password: "Password123!",
    });
    assert.equal(u.allowServerGeminiKey, true);
  });

  it("manages sessions and vxs_ API tokens cleanly", async () => {
    const admin = await users.setupFirstAdmin({
      username: "admin",
      password: "Password123!",
    });

    const s1 = users.createSession(admin.id, "Browser 1");
    const s2 = users.createSession(admin.id, "Browser 2");
    const expired = users.createSession(admin.id, "Old", -1000);

    assert.equal(users.countUserSessions(admin.id), 2);
    assert.equal(users.resolveSession(expired.rawToken), null);
    assert.equal(users.revokeOtherSessions(admin.id, s1.sessionId), 1);
    assert.equal(users.resolveSession(s2.rawToken), null);
    assert.ok(users.resolveSession(s1.rawToken));
    assert.equal(users.revokeSession(s1.rawToken), true);
    assert.equal(users.resolveSession(s1.rawToken), null);

    const { rawToken, token } = users.createApiToken(admin.id, {
      label: "Desktop Sync",
      scopes: ["sync"],
    });
    assert.ok(rawToken.startsWith("vxs_"));
    assert.equal(token.tokenPrefix, rawToken.slice(0, 12));
    assert.deepEqual(token.scopes, ["sync"]);

    const resolved = users.resolveApiToken(rawToken);
    assert.equal(resolved?.user.id, admin.id);
    assert.deepEqual(resolved?.scopes, ["sync"]);
    assert.equal(users.listApiTokens(admin.id).length, 1);

    assert.equal(users.revokeApiToken(admin.id, token.id), true);
    assert.equal(users.resolveApiToken(rawToken), null);
  });

  it("auto-provisions reverse-proxy users with admin promotion and disabled rejection", async () => {
    process.env.TRUSTED_AUTH_ADMIN_USERS = "ops_admin";
    process.env.TRUSTED_AUTH_ADMIN_GROUP = "voxshelf-admins";

    // First proxy user becomes admin automatically.
    const first = users.resolveOrProvisionProxyUser({
      username: "Alice@Example.com",
      displayName: "Alice",
    });
    assert.equal(first.ok, true);
    if (!first.ok) return;
    assert.equal(first.created, true);
    assert.equal(first.user.role, "admin");
    assert.equal(first.user.authSource, "proxy");

    // Second regular proxy user gets user role.
    const second = users.resolveOrProvisionProxyUser({
      username: "charlie",
      displayName: "Charlie",
      groups: ["readers"],
    });
    assert.equal(second.ok, true);
    if (!second.ok) return;
    assert.equal(second.user.role, "user");

    // Group-matched proxy user gets admin role.
    const third = users.resolveOrProvisionProxyUser({
      username: "dana",
      groups: ["users", "voxshelf-admins"],
    });
    assert.equal(third.ok, true);
    if (!third.ok) return;
    assert.equal(third.user.role, "admin");

    // Disabled proxy user gets 403.
    await users.updateUser(second.user.id, { disabled: true });
    const denied = users.resolveOrProvisionProxyUser({ username: "charlie" });
    assert.equal(denied.ok, false);
    if (!denied.ok) {
      assert.equal(denied.status, 403);
    }
  });
});

describe("auth resolution, CSRF, cookies, rate limits, and wrappers", () => {
  it("reports accurate AuthStatus across open, api-key, and multi-user states", async () => {
    const baseReq = makeRequest("http://localhost:48291/api/auth/status");

    // 1. open mode
    const openStatus = auth.getAuthStatusForRequest(baseReq);
    assert.equal(openStatus.mode, "open");
    assert.equal(openStatus.authed, true);
    assert.equal(openStatus.canEnableMultiUser, true);

    // 2. api-key mode
    process.env.API_KEY = "super-secret-key";
    const lockedUnauthed = auth.getAuthStatusForRequest(baseReq);
    assert.equal(lockedUnauthed.mode, "api-key");
    assert.equal(lockedUnauthed.authed, false);
    assert.equal(lockedUnauthed.canEnableMultiUser, false);

    const authedKeyReq = makeRequest("http://localhost:48291/api/auth/status", {
      cookies: { [auth.AUTH_COOKIE]: "super-secret-key" },
    });
    const lockedAuthed = auth.getAuthStatusForRequest(authedKeyReq);
    assert.equal(lockedAuthed.mode, "api-key");
    assert.equal(lockedAuthed.authed, true);
    assert.equal(lockedAuthed.canEnableMultiUser, true);

    // 3. multi-user setup-required
    process.env.MULTI_USER = "1";
    const setupStatus = auth.getAuthStatusForRequest(baseReq);
    assert.equal(setupStatus.mode, "multi-user");
    if (setupStatus.mode === "multi-user") {
      assert.equal(setupStatus.state, "setup-required");
    }

    // 4. multi-user unauthenticated & authenticated via session
    const admin = await users.setupFirstAdmin({
      username: "admin",
      password: "Password123!",
    });
    const unauthedMu = auth.getAuthStatusForRequest(baseReq);
    assert.equal(unauthedMu.mode, "multi-user");
    if (unauthedMu.mode === "multi-user") {
      assert.equal(unauthedMu.state, "unauthenticated");
    }

    const sess = users.createSession(admin.id);
    const sessReq = makeRequest("http://localhost:48291/api/auth/status", {
      cookies: { [auth.SESSION_COOKIE]: sess.rawToken },
    });
    const authedMu = auth.getAuthStatusForRequest(sessReq);
    assert.equal(authedMu.mode, "multi-user");
    if (authedMu.mode === "multi-user" && authedMu.state === "authenticated") {
      assert.equal(authedMu.via, "session");
      assert.equal(authedMu.user.id, admin.id);
    } else {
      assert.fail("Expected authenticated session status");
    }
  });

  it("resolves session, API token scopes, proxy headers, withUser, withAdmin, and fail-closed requireAuth", async () => {
    const admin = await users.setupFirstAdmin({
      username: "admin",
      password: "Password123!",
    });
    const member = await users.createUser({
      username: "member",
      password: "Password123!",
      role: "user",
    });

    // Legacy requireAuth fails closed with 500 outside withUser in multi-user mode.
    const unmigrated = auth.requireAuth(
      makeRequest("http://localhost:48291/api/documents"),
    );
    assert.equal(unmigrated?.status, 500);

    // API token scope enforcement
    const syncOnly = users.createApiToken(member.id, {
      label: "Sync only",
      scopes: ["sync"],
    });
    const syncReq = makeRequest("http://localhost:48291/api/sync/pull", {
      headers: { authorization: `Bearer ${syncOnly.rawToken}` },
    });
    const syncHandler = auth.withUser(
      async (_req, _ctx, scope) =>
        new Response(JSON.stringify({ uid: scope.userId }), { status: 200 }),
      { requiredScope: "sync" },
    );
    const apiHandler = auth.withUser(
      async () => new Response("ok", { status: 200 }),
      { requiredScope: "api" },
    );
    const adminHandler = auth.withAdmin(
      async (_req, _ctx, scope) =>
        new Response(JSON.stringify({ uid: scope.userId }), { status: 200 }),
    );

    const okSync = await syncHandler(syncReq, undefined);
    assert.equal(okSync.status, 200);
    assert.deepEqual(await okSync.json(), { uid: member.id });

    const forbiddenApi = await apiHandler(syncReq, undefined);
    assert.equal(forbiddenApi.status, 403);

    const forbiddenAdmin = await adminHandler(syncReq, undefined);
    assert.equal(forbiddenAdmin.status, 403);

    // Admin session succeeds on withAdmin and binds ALS for getDb()
    const adminSess = users.createSession(admin.id);
    const adminReq = makeRequest("http://localhost:48291/api/admin/users", {
      cookies: { [auth.SESSION_COOKIE]: adminSess.rawToken },
    });
    const okAdmin = await adminHandler(adminReq, undefined);
    assert.equal(okAdmin.status, 200);
    assert.deepEqual(await okAdmin.json(), { uid: admin.id });

    // Proxy header auth & proxy-only enforcement
    process.env.TRUSTED_AUTH_HEADER = "Remote-User";
    const noProxyHeaderReq = makeRequest("http://localhost:48291/api/documents", {
      cookies: { [auth.SESSION_COOKIE]: adminSess.rawToken },
    });
    const proxyBlocked = auth.resolveRequestAuth(noProxyHeaderReq);
    assert.equal(proxyBlocked.ok, false);

    const withProxyHeaderReq = makeRequest("http://localhost:48291/api/documents", {
      headers: { "Remote-User": "proxy_bob" },
    });
    const proxyAllowed = auth.resolveRequestAuth(withProxyHeaderReq);
    assert.equal(proxyAllowed.ok, true);
    if (proxyAllowed.ok) {
      assert.equal(proxyAllowed.scope.authMethod, "proxy-header");
      assert.equal(proxyAllowed.scope.username, "proxy_bob");
    }
  });

  it("sets dynamic Secure cookie attribute and enforces Origin CSRF check", () => {
    const httpReq = makeRequest("http://192.168.1.10:48291/api/auth/login", {
      method: "POST",
      headers: {
        host: "192.168.1.10:48291",
        origin: "http://192.168.1.10:48291",
      },
    });
    const httpsReq = makeRequest("https://voxshelf.example.com/api/auth/login", {
      method: "POST",
      headers: {
        host: "voxshelf.example.com",
        origin: "https://voxshelf.example.com",
      },
    });
    const proxiedHttpsReq = makeRequest("http://127.0.0.1:48291/api/auth/login", {
      method: "POST",
      headers: {
        host: "127.0.0.1:48291",
        "x-forwarded-host": "tts.home.arpa",
        "x-forwarded-proto": "https",
        origin: "https://tts.home.arpa",
      },
    });
    const evilOriginReq = makeRequest("https://voxshelf.example.com/api/documents", {
      method: "DELETE",
      headers: {
        host: "voxshelf.example.com",
        origin: "https://evil.example.net",
      },
    });

    assert.equal(auth.sessionCookieHeader("tok", httpReq).includes("; Secure"), false);
    assert.equal(auth.sessionCookieHeader("tok", httpsReq).includes("; Secure"), true);
    assert.equal(
      auth.sessionCookieHeader("tok", proxiedHttpsReq).includes("; Secure"),
      true,
    );

    assert.equal(auth.checkOriginCsrf(httpReq), null);
    assert.equal(auth.checkOriginCsrf(proxiedHttpsReq), null);
    assert.equal(auth.checkOriginCsrf(evilOriginReq)?.status, 403);
  });

  it("enforces sliding-window auth failure rate limits per key and per IP", () => {
    const t0 = 1_700_000_000_000;
    const ip = "203.0.113.5";

    for (let i = 0; i < 10; i++) {
      assert.equal(auth.checkAuthRateLimit(ip, "alice", t0 + i).allowed, true);
      auth.recordAuthFailure(ip, "alice", t0 + i);
    }
    const blockedKey = auth.checkAuthRateLimit(ip, "alice", t0 + 1000);
    assert.equal(blockedKey.allowed, false);
    assert.ok(blockedKey.retryAfterSec > 0);

    // Clearing key resets that key's bucket.
    auth.clearAuthRateLimit(ip, "alice");
    assert.equal(auth.checkAuthRateLimit(ip, "alice", t0 + 1000).allowed, true);

    // Exhausting IP bucket (30 total failures across keys) blocks any key from that IP.
    for (let i = 0; i < 20; i++) {
      auth.recordAuthFailure(ip, `user${i}`, t0 + 2000 + i);
    }
    const blockedIp = auth.checkAuthRateLimit(ip, "freshuser", t0 + 3000);
    assert.equal(blockedIp.allowed, false);
    assert.ok(blockedIp.retryAfterSec > 0);

    // After 15-minute window expires, requests are allowed again.
    const afterWindow = auth.checkAuthRateLimit(
      ip,
      "freshuser",
      t0 + 16 * 60_000,
    );
    assert.equal(afterWindow.allowed, true);
  });
});

// Ensure legacy export constants remain exported from paths.ts.
describe("paths legacy constants", () => {
  it("preserves legacy module-level exports", () => {
    assert.equal(typeof paths.DATA_DIR, "string");
    assert.equal(typeof paths.DB_PATH, "string");
    assert.equal(typeof paths.LEGACY_DB_PATH, "string");
    assert.equal(typeof paths.AUDIO_DIR, "string");
    assert.equal(typeof paths.UPLOAD_DIR, "string");
    assert.equal(typeof paths.RECORDINGS_DIR, "string");
    // Ensure a test file in tempDir wasn't polluted unexpectedly.
    writeFileSync(path.join(tempDir, ".ok"), "1");
    assert.equal(existsSync(path.join(tempDir, ".ok")), true);
  });
});
