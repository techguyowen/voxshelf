import path from "path";
import { mkdirSync } from "fs";
import { currentUserScope } from "./userContext";

/** Root data directory for the sqlite db + audio cache (persisted volume). */
export const DATA_DIR: string =
  process.env.DATA_DIR || path.join(process.cwd(), "data");

export const DB_PATH: string =
  process.env.DB_PATH || path.join(DATA_DIR, "voxshelf.db");

/** Pre-rename database filename, auto-migrated on first boot (see db.ts). */
export const LEGACY_DB_PATH: string = path.join(DATA_DIR, "vocalflow.db");

export const AUDIO_DIR: string = path.join(DATA_DIR, "audio");

export const UPLOAD_DIR: string = path.join(DATA_DIR, "uploads");

export const RECORDINGS_DIR: string = path.join(DATA_DIR, "recordings");

export interface UserPaths {
  userId: string;
  baseDir: string;
  dbPath: string;
  audioDir: string;
  uploadDir: string;
  recordingsDir: string;
}

const USER_ID_RE = /^(default|usr_[0-9a-f-]{36})$/;

export function getDataDir(): string {
  return process.env.DATA_DIR || DATA_DIR;
}

export function getLegacyTargetDbPath(): string {
  return process.env.DB_PATH || path.join(getDataDir(), "voxshelf.db");
}

export function getLegacyVocalflowDbPath(): string {
  return path.join(getDataDir(), "vocalflow.db");
}

export function getAuthDbPath(): string {
  return path.join(getDataDir(), "auth.db");
}

export function getUsersDir(): string {
  return path.join(getDataDir(), "users");
}

export function isValidUserId(id: string): boolean {
  return USER_ID_RE.test(id);
}

export function resolveUserPaths(
  userId: string,
  storageRoot?: "legacy" | "users",
): UserPaths {
  if (!isValidUserId(userId)) {
    throw new Error(`Invalid userId: ${userId}`);
  }
  const root = storageRoot ?? (userId === "default" ? "legacy" : "users");
  if (root === "legacy") {
    const baseDir = getDataDir();
    return {
      userId,
      baseDir,
      dbPath: getLegacyTargetDbPath(),
      audioDir: path.join(baseDir, "audio"),
      uploadDir: path.join(baseDir, "uploads"),
      recordingsDir: path.join(baseDir, "recordings"),
    };
  }
  const baseDir = path.join(getUsersDir(), userId);
  return {
    userId,
    baseDir,
    dbPath: path.join(baseDir, "voxshelf.db"),
    audioDir: path.join(baseDir, "audio"),
    uploadDir: path.join(baseDir, "uploads"),
    recordingsDir: path.join(baseDir, "recordings"),
  };
}

export function currentPaths(): UserPaths {
  const scope = currentUserScope();
  if (scope) {
    return resolveUserPaths(scope.userId, scope.storageRoot);
  }
  return resolveUserPaths("default", "legacy");
}

export function ensureDirs(paths?: UserPaths): void {
  const p = paths ?? currentPaths();
  mkdirSync(p.baseDir, { recursive: true });
  mkdirSync(p.audioDir, { recursive: true });
  mkdirSync(p.uploadDir, { recursive: true });
  mkdirSync(p.recordingsDir, { recursive: true });
}

export function ensureAuthDir(): void {
  mkdirSync(path.dirname(getAuthDbPath()), { recursive: true });
}

export function getSharedAudioDir(): string {
  return path.join(getDataDir(), "shared-audio");
}

export function sharedAudioFilePath(hash: string): string {
  return path.join(getSharedAudioDir(), `${path.basename(hash)}.wav`);
}

export function isPathInside(parentDir: string, candidatePath: string): boolean {
  const parent = path.resolve(parentDir);
  const candidate = path.resolve(candidatePath);
  const prefix = parent.endsWith(path.sep) ? parent : parent + path.sep;
  return candidate.startsWith(prefix);
}
