import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { DocumentDetail } from "../types";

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
const audio = await import("../audio");
const audiobookExport = await import("../audiobookExport");
const paths = await import("../paths");
const { default: JSZip } = await import("jszip");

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
  tempDir = mkdtempSync(path.join(os.tmpdir(), "voxshelf-mu-extra-"));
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

function expectUserAuthError(fn: () => unknown, status: number, code: string): void {
  try {
    fn();
  } catch (err) {
    assert.ok(err instanceof users.UserAuthError);
    assert.equal(err.status, status);
    assert.equal(err.code, code);
    return;
  }
  assert.fail("Expected UserAuthError to be thrown.");
}

const SAMPLE_RATE = 24000;

function tonePcm(seconds: number, sample = 1000): Buffer {
  const pcm = Buffer.alloc(SAMPLE_RATE * seconds * 2);
  for (let i = 0; i < pcm.length; i += 2) pcm.writeInt16LE(sample, i);
  return pcm;
}

describe("invite codes", () => {
  it("creates a single-use invite that consumes once", async () => {
    const admin = await users.setupFirstAdmin({
      username: "admin",
      password: "Password123!",
    });
    const { invite, code } = users.createInvite(admin.id, { role: "user" });
    assert.equal(invite.role, "user");
    assert.ok(
      users
        .listInvites()
        .some((i) => i.id === invite.id && i.codePrefix === invite.codePrefix),
    );
    assert.equal(users.consumeInviteCode(code).role, "user");
    expectUserAuthError(() => users.consumeInviteCode(code), 403, "INVALID_INVITE");
  });

  it("rejects consume of a revoked invite", async () => {
    const admin = await users.setupFirstAdmin({
      username: "admin",
      password: "Password123!",
    });
    const { invite, code } = users.createInvite(admin.id, { role: "user" });
    assert.equal(users.revokeInvite(invite.id), true);
    expectUserAuthError(() => users.consumeInviteCode(code), 403, "INVALID_INVITE");
  });

  it("honors maxUses for multi-use invites", async () => {
    const admin = await users.setupFirstAdmin({
      username: "admin",
      password: "Password123!",
    });
    const { code } = users.createInvite(admin.id, { role: "admin", maxUses: 2 });
    assert.equal(users.consumeInviteCode(code).role, "admin");
    assert.equal(users.consumeInviteCode(code).role, "admin");
    expectUserAuthError(() => users.consumeInviteCode(code), 403, "INVALID_INVITE");
  });
});

describe("per-user disk quotas", () => {
  it("enforces quota on checks and document creation, and reports usage", async () => {
    await users.setupFirstAdmin({
      username: "admin",
      password: "Password123!",
    });
    const bob = await users.createUser({
      username: "bob",
      password: "Password123!",
    });
    const rec = users.getUserRecordById(bob.id);
    assert.ok(rec);
    const quota = users.getUserStorageBytes(bob.id, rec.storageRoot) + 100;
    await users.updateUser(bob.id, { quotaBytes: quota });
    users.assertUserQuota(bob.id, 50);
    expectUserAuthError(() => users.assertUserQuota(bob.id, 101), 507, "QUOTA_EXCEEDED");
    const scoped = users.getUserRecordById(bob.id);
    assert.ok(scoped);
    const scopeB = users.userRecordToScope(scoped, "session");
    userContext.runWithUserScope(scopeB, () => {
      expectUserAuthError(
        () => documents.createDocument({ title: "Too big", text: "x".repeat(5000) }),
        507,
        "QUOTA_EXCEEDED",
      );
    });
    const entry = users.listAdminUsers().find((u) => u.username === "bob");
    assert.ok(entry);
    assert.equal(typeof entry.storageBytes, "number");
    assert.equal(entry.quotaBytes, quota);
  });
});

describe("shared documents", () => {
  it("shares by username and wildcard, blocks unrelated viewers, cleans up on delete", async () => {
    const admin = await users.setupFirstAdmin({
      username: "admin",
      password: "Password123!",
    });
    const bob = await users.createUser({
      username: "bob",
      password: "Password123!",
    });
    const carol = await users.createUser({
      username: "carol",
      password: "Password123!",
    });
    const recA = users.getUserRecordById(admin.id);
    assert.ok(recA);
    const scopeA = users.userRecordToScope(recA, "session");
    const docs = userContext.runWithUserScope(scopeA, () => ({
      one: documents.createDocument({
        title: "Shelf One",
        text: "Shared shelf one alpha beta gamma.",
      }),
      two: documents.createDocument({
        title: "Shelf Two",
        text: "Shared shelf two delta epsilon zeta.",
      }),
    }));
    const targeted = users.shareDocument({
      ownerId: admin.id,
      docId: docs.one.id,
      target: "bob",
      title: docs.one.title,
      author: docs.one.author,
      wordCount: docs.one.wordCount,
      sentenceCount: docs.one.sentenceCount,
    });
    const everyone = users.shareDocument({
      ownerId: admin.id,
      docId: docs.two.id,
      target: "*",
      title: docs.two.title,
      author: docs.two.author,
      wordCount: docs.two.wordCount,
      sentenceCount: docs.two.sentenceCount,
    });
    const forBob = users.listSharedWithMe(bob.id);
    assert.equal(forBob.length, 2);
    assert.ok(forBob.some((s) => s.docId === docs.one.id));
    assert.ok(forBob.some((s) => s.docId === docs.two.id));
    assert.deepEqual(users.listSharedWithMe(admin.id), []);
    assert.equal(users.getSharedDocumentRecord(targeted.id, carol.id), null);
    assert.ok(users.getSharedDocumentRecord(everyone.id, carol.id));
    userContext.runWithUserScope(scopeA, () => {
      assert.equal(documents.deleteDocument(docs.one.id), true);
    });
    const remaining = users.listSharedWithMe(bob.id);
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0]?.docId, docs.two.id);
  });
});

describe("shared deduplicated audio cache", () => {
  it("dedupes blobs across users and refcounts clearCache", async () => {
    const admin = await users.setupFirstAdmin({
      username: "admin",
      password: "Password123!",
    });
    const bob = await users.createUser({
      username: "bob",
      password: "Password123!",
    });
    users.setSharedAudioCacheEnabled(true);
    const recA = users.getUserRecordById(admin.id);
    assert.ok(recA);
    const recB = users.getUserRecordById(bob.id);
    assert.ok(recB);
    const scopeA = users.userRecordToScope(recA, "session");
    const scopeB = users.userRecordToScope(recB, "session");
    const hash1 = "abcdef0123456789";
    const wav = audio.pcmToWav(tonePcm(1), SAMPLE_RATE);
    const durationMs = audio.wavDurationMs(wav);
    const sharedFile = path.join(paths.getSharedAudioDir(), `${hash1}.wav`);
    userContext.runWithUserScope(scopeA, () => {
      audioCache.saveCachedAudio({
        hash: hash1,
        voice: "Kore",
        stylePrompt: "",
        textPreview: "shared line",
        chars: 11,
        wav,
        durationMs,
      });
    });
    assert.equal(existsSync(sharedFile), true);
    userContext.runWithUserScope(scopeB, () => {
      assert.equal(audioCache.getCachedAudio(hash1), null);
      audioCache.saveCachedAudio({
        hash: hash1,
        voice: "Kore",
        stylePrompt: "",
        textPreview: "shared line",
        chars: 11,
        wav,
        durationMs,
      });
    });
    assert.equal(users.countSharedAudioRefs(hash1), 2);
    userContext.runWithUserScope(scopeB, () => {
      audioCache.clearCache();
    });
    assert.equal(users.countSharedAudioRefs(hash1), 1);
    assert.equal(existsSync(sharedFile), true);
    const stillThere = userContext.runWithUserScope(scopeA, () =>
      audioCache.getCachedAudio(hash1),
    );
    assert.ok(stillThere);
    userContext.runWithUserScope(scopeA, () => {
      audioCache.clearCache();
    });
    assert.equal(users.countSharedAudioRefs(hash1), 0);
    assert.equal(existsSync(sharedFile), false);
  });
});

describe("password reset CLI", () => {
  it("lists users and resets a password with session revocation", async () => {
    const admin = await users.setupFirstAdmin({
      username: "admin",
      password: "Password123!",
    });
    const bob = await users.createUser({
      username: "bob",
      password: "OldPassword123!",
    });
    const sess = users.createSession(bob.id);
    assert.ok(users.resolveSession(sess.rawToken));
    db.closeAllUserDbs();
    users.closeAuthDb();
    const here = path.dirname(fileURLToPath(import.meta.url));
    const script = path.join(
      path.resolve(here, "..", "..", ".."),
      "scripts",
      "reset-password.mjs",
    );
    const env = { ...process.env, DATA_DIR: tempDir };
    const listOut = execFileSync(process.execPath, [script, "--list"], {
      encoding: "utf8",
      env,
    });
    assert.match(listOut, new RegExp(admin.username));
    assert.match(listOut, new RegExp(bob.username));
    execFileSync(process.execPath, [script, "bob", "NewSecretPass99"], {
      encoding: "utf8",
      env,
    });
    const renewed = await users.authenticateLocalUser("bob", "NewSecretPass99");
    assert.ok(renewed);
    assert.equal(renewed.username, "bob");
    assert.equal(await users.authenticateLocalUser("bob", "OldPassword123!"), null);
    assert.equal(users.resolveSession(sess.rawToken), null);
  });
});

describe("combined audiobook export", () => {
  it("exports one wav longer than each doc and a chapter zip bundle", async () => {
    const admin = await users.setupFirstAdmin({
      username: "admin",
      password: "Password123!",
    });
    const rec = users.getUserRecordById(admin.id);
    assert.ok(rec);
    const scope = users.userRecordToScope(rec, "session");
    const seeds = userContext.runWithUserScope(scope, () => ({
      d1: documents.createDocument({
        title: "First Book",
        text: "First book opening line. First book closing line.",
        voice: "Kore",
      }),
      d2: documents.createDocument({
        title: "Second Book",
        text: "Second book opening line. Second book closing line.",
        voice: "Kore",
      }),
    }));
    let n = 0;
    const details = userContext.runWithUserScope(scope, () => {
      const out: DocumentDetail[] = [];
      for (const seed of [seeds.d1, seeds.d2]) {
        const detail = documents.getDocumentDetail(seed.id);
        assert.ok(detail);
        for (const s of detail.sentences) {
          n += 1;
          const hash = `c0ffee${n.toString(16).padStart(6, "0")}`;
          const wav = audio.pcmToWav(tonePcm(1), SAMPLE_RATE);
          const durationMs = audio.wavDurationMs(wav);
          audioCache.saveCachedAudio({
            hash,
            voice: detail.voice,
            stylePrompt: "",
            textPreview: s.text.slice(0, 50),
            chars: s.text.length,
            wav,
            durationMs,
          });
          documents.updateSentenceAudio(seed.id, s.idx, hash, durationMs);
        }
        const refetched = documents.getDocumentDetail(seed.id);
        assert.ok(refetched);
        out.push(refetched);
      }
      return out;
    });
    const first = details[0];
    assert.ok(first);
    const wavRes = await userContext.runWithUserScope(scope, () =>
      audiobookExport.exportCombinedAudiobook(details, {
        title: "Anthology",
        voice: first.voice,
        style: "",
        format: "wav",
      }),
    );
    assert.equal(wavRes.mime, "audio/wav");
    assert.equal(wavRes.ext, "wav");
    assert.equal(wavRes.buffer.subarray(0, 4).toString("ascii"), "RIFF");
    assert.ok(audio.wavDurationMs(wavRes.buffer) > 2000);
    const zipRes = await userContext.runWithUserScope(scope, () =>
      audiobookExport.exportCombinedAudiobook(details, {
        title: "Anthology",
        voice: first.voice,
        style: "",
        format: "chapter-zip",
      }),
    );
    assert.equal(zipRes.mime, "application/zip");
    const zip = await JSZip.loadAsync(zipRes.buffer);
    for (const name of ["Anthology.wav", "Anthology.cue", "ffmetadata.txt", "chapters.json"]) {
      assert.ok(zip.files[name], `missing ${name}`);
    }
    const chaptersFile = zip.files["chapters.json"];
    assert.ok(chaptersFile);
    const chapters = JSON.parse(await chaptersFile.async("string")) as {
      title: string;
    }[];
    const titles = chapters.map((c) => c.title);
    assert.ok(titles.some((t) => t.includes("First Book")));
    assert.ok(titles.some((t) => t.includes("Second Book")));
    const innerWavFile = zip.files["Anthology.wav"];
    assert.ok(innerWavFile);
    const innerWav = Buffer.from(await innerWavFile.async("uint8array"));
    assert.equal(innerWav.subarray(0, 4).toString("ascii"), "RIFF");
  });
});

describe("health engine helper", () => {
  it("reports the active sqlite engine once auth.db is open", async () => {
    await users.setupFirstAdmin({
      username: "admin",
      password: "Password123!",
    });
    const engine = users.getAuthDbEngine();
    assert.ok(
      engine === "better-sqlite3" || engine === "node:sqlite",
      `unexpected engine: ${engine}`,
    );
  });
});
