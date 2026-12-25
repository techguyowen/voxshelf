import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, it } from "node:test";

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

const userContext = await import("../userContext");
const db = await import("../db");
const users = await import("../users");
const auth = await import("../auth");
const documents = await import("../documents");
const audioCache = await import("../audioCache");
const pronunciation = await import("../pronunciation");
const settings = await import("../settings");
const sync = await import("../sync");

const ENV_KEYS = [
  "DATA_DIR",
  "DB_PATH",
  "API_KEY",
  "GEMINI_API_KEY",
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

beforeEach(() => {
  savedEnv = {};
  for (const k of ENV_KEYS) {
    savedEnv[k] = process.env[k];
  }
  clearAuthEnv();
  tempDir = mkdtempSync(path.join(os.tmpdir(), "voxshelf-mu-iso-"));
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

function walkRouteFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) walkRouteFiles(full, out);
    else if (entry === "route.ts") out.push(full);
  }
  return out;
}

describe("static route-auth coverage audit", () => {
  it("requires withUser/withAdmin on every non-public route, no requireAuth, no public caching", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const apiRoot = path.resolve(here, "..", "..", "app", "api");
    const files = walkRouteFiles(apiRoot).sort();
    const publicRoutes = new Set([
      "health/route.ts",
      "auth/status/route.ts",
      "auth/login/route.ts",
      "auth/logout/route.ts",
      "auth/setup/route.ts",
      "auth/register/route.ts",
    ]);
    const rel = (f: string) => path.relative(apiRoot, f).split(path.sep).join("/");
    for (const expected of publicRoutes) {
      assert.ok(files.some((f) => rel(f) === expected), `missing public route ${expected}`);
    }
    assert.ok(files.length > publicRoutes.size, "expected protected routes to exist");
    for (const file of files) {
      const name = rel(file);
      if (publicRoutes.has(name)) continue;
      const src = readFileSync(file, "utf8");
      assert.ok(
        src.includes("withUser") || src.includes("withAdmin"),
        `${name} must use withUser or withAdmin`,
      );
      assert.ok(!src.includes("requireAuth"), `${name} must not use requireAuth`);
      for (const line of src.split("\n")) {
        assert.ok(
          !/Cache-Control.*public/.test(line),
          `${name} must not send public Cache-Control`,
        );
      }
    }
  });
});

describe("per-user domain isolation", () => {
  it("keeps documents, folders, annotations, rules, settings, and audio cache per user", async () => {
    process.env.GEMINI_API_KEY = "server-key-xyz";
    const admin = await users.setupFirstAdmin({
      username: "admin",
      password: "Password123!",
    });
    const member = await users.createUser({
      username: "bob",
      password: "Password123!",
    });
    assert.equal(member.allowServerGeminiKey, false);
    const scopeA = users.userRecordToScope(users.getUserRecordById(admin.id)!, "session");
    const scopeB = users.userRecordToScope(users.getUserRecordById(member.id)!, "session");

    const created = userContext.runWithUserScope(scopeA, () => {
      const doc = documents.createDocument({
        title: "ZebraQuux Private Doc",
        text: "ZebraQuux alpha bravo testing isolation.",
      });
      const folder = documents.createFolder("A Folder");
      const highlight = documents.addHighlight(doc.id, 0, "ZebraQuux marked passage");
      const bookmark = documents.addBookmark(doc.id, 0, "remember this");
      db.dbRun(
        "INSERT INTO pronunciation_dictionary (id, word, replacement, case_sensitive, created_at) VALUES (?, ?, ?, ?, ?)",
        randomUUID(),
        "quuxword",
        "quux replacement",
        0,
        new Date().toISOString(),
      );
      settings.setSetting("unit_test_marker", "a-value");
      const audio = audioCache.saveCachedAudio({
        hash: "abcdef0123456789",
        voice: "Kore",
        stylePrompt: "",
        textPreview: "ZebraQuux preview",
        chars: 10,
        wav: Buffer.from("wav-bytes-a"),
        durationMs: 100,
      });
      const rules = pronunciation.loadPronunciationRulesCached();
      return { doc, folder, highlight, bookmark, audio, rules };
    });

    assert.equal(created.rules.length, 1);
    assert.equal(created.rules[0]?.word, "quuxword");

    userContext.runWithUserScope(scopeB, () => {
      assert.deepEqual(documents.listDocuments(), []);
      assert.equal(documents.getDocumentDetail(created.doc.id), null);
      assert.deepEqual(documents.listFolders(), []);
      assert.deepEqual(documents.searchLibraryFullText("ZebraQuux"), []);
      assert.equal(audioCache.getCachedAudio(created.audio.hash), null);
      assert.deepEqual(pronunciation.loadPronunciationRulesCached(), []);
      assert.equal(settings.getSetting("unit_test_marker", ""), "");
      assert.equal(settings.resolveApiKey(), "");
      settings.setSetting("gemini_api_key", "b-personal-key");
      assert.equal(settings.resolveApiKey(), "b-personal-key");
      settings.setSetting("gemini_api_key", "");
    });

    userContext.runWithUserScope(scopeA, () => {
      assert.equal(documents.listDocuments().length, 1);
      assert.equal(settings.getSetting("unit_test_marker", ""), "a-value");
      assert.equal(settings.resolveApiKey(), "server-key-xyz");
      assert.ok(documents.searchLibraryFullText("ZebraQuux").length > 0);
    });

    await users.updateUser(member.id, { allowServerGeminiKey: true });
    const scopeB2 = users.userRecordToScope(users.getUserRecordById(member.id)!, "session");
    userContext.runWithUserScope(scopeB2, () => {
      assert.equal(settings.resolveApiKey(), "server-key-xyz");
    });

    const cleared = userContext.runWithUserScope(scopeB, () => audioCache.clearCache());
    assert.equal(cleared.removed, 0);
    assert.equal(existsSync(created.audio.filePath), true);
    userContext.runWithUserScope(scopeA, () => {
      assert.equal(db.dbAll<{ hash: string }>("SELECT hash FROM audio_cache").length, 1);
      assert.ok(audioCache.getCachedAudio(created.audio.hash));
    });
  });

  it("strips originalAudioPath on import", async () => {
    await users.setupFirstAdmin({
      username: "admin",
      password: "Password123!",
    });
    const member = await users.createUser({
      username: "bob",
      password: "Password123!",
    });
    const scopeB = users.userRecordToScope(users.getUserRecordById(member.id)!, "session");
    const now = new Date().toISOString();
    userContext.runWithUserScope(scopeB, () => {
      const result = documents.importAllData({
        version: 1,
        exportedAt: now,
        documents: [
          {
            id: "import-evil-1",
            title: "Evil Import",
            author: null,
            sourceType: "paste",
            sourceUrl: null,
            totalChars: 11,
            wordCount: 2,
            sentenceCount: 1,
            voice: documents.DEFAULT_VOICE,
            speed: 1,
            folderId: null,
            tags: [],
            progressSentenceIndex: 0,
            progressCharOffset: 0,
            progressUpdatedAt: null,
            isArchived: false,
            createdAt: now,
            updatedAt: now,
            audioNotes: {
              originalAudioPath: "/etc/passwd",
              originalFilename: "note.wav",
            },
            dialogueActing: null,
            stylePrompt: null,
            sentences: [
              {
                idx: 0,
                text: "hello world",
                charStart: 0,
                charEnd: 11,
                audioHash: null,
                audioDurationMs: null,
              },
            ],
            bookmarks: [],
            highlights: [],
          },
        ],
      });
      assert.equal(result.imported, 1);
      const detail = documents.getDocumentDetail("import-evil-1");
      assert.ok(detail);
      assert.equal(detail.audioNotes?.originalAudioPath, undefined);
      assert.equal(detail.audioNotes?.originalFilename, "note.wav");
    });
  });
});

describe("sync library isolation", () => {
  it("returns only the active user's documents, folders, and tombstones", async () => {
    const admin = await users.setupFirstAdmin({
      username: "admin",
      password: "Password123!",
    });
    const member = await users.createUser({
      username: "bob",
      password: "Password123!",
    });
    const scopeA = users.userRecordToScope(users.getUserRecordById(admin.id)!, "session");
    const scopeB = users.userRecordToScope(users.getUserRecordById(member.id)!, "session");

    const ids = userContext.runWithUserScope(scopeA, () => {
      const folderA = documents.createFolder("A Folder");
      const docA = documents.createDocument({
        title: "A Doc",
        text: "Sync apple banana cherry isolation.",
      });
      assert.equal(documents.deleteDocument(docA.id), true);
      return { folderA: folderA.id, docA: docA.id };
    });
    userContext.runWithUserScope(scopeB, () => {
      const folderB = documents.createFolder("B Folder");
      const docB = documents.createDocument({
        title: "B Doc",
        text: "Sync delta echo foxtrot isolation.",
      });
      return { folderB: folderB.id, docB: docB.id };
    });

    const libA = userContext.runWithUserScope(scopeA, () => sync.collectLibrary());
    assert.deepEqual(libA.documents.map((d) => d.id), []);
    assert.deepEqual(libA.folders.map((f) => f.id), [ids.folderA]);

    const libB = userContext.runWithUserScope(scopeB, () => sync.collectLibrary());
    assert.equal(libB.documents.length, 1);
    assert.equal(libB.documents[0]?.title, "B Doc");
    assert.equal(libB.folders.length, 1);
    assert.equal(libB.folders[0]?.name, "B Folder");

    const changesA = userContext.runWithUserScope(scopeA, () =>
      sync.collectChanges(sync.emptyCursors()),
    );
    assert.deepEqual(changesA.changes.documents.map((d) => d.id), []);
    assert.deepEqual(changesA.changes.folders.map((f) => f.id), [ids.folderA]);
    assert.ok(
      changesA.tombstones.some((t) => t.table === "documents" && t.rowId === ids.docA),
      "expected tombstone for deleted doc",
    );

    const changesB = userContext.runWithUserScope(scopeB, () =>
      sync.collectChanges(sync.emptyCursors()),
    );
    assert.equal(changesB.changes.documents.length, 1);
    assert.equal(changesB.changes.documents[0]?.id, libB.documents[0]?.id);
    assert.ok(
      !changesB.tombstones.some((t) => t.rowId === ids.docA),
      "other user's tombstone leaked",
    );
    assert.deepEqual(changesB.tombstones, []);
  });
});
