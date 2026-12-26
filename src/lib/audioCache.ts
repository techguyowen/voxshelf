import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync } from "fs";
import path from "path";
import {
  addSharedAudioRef,
  assertUserQuota,
  countSharedAudioRefs,
  isMultiUserActive as isMultiUser,
  isSharedAudioCacheEnabled,
  removeAllUserSharedAudioRefs,
} from "./users";
import { currentPaths, ensureDirs, getSharedAudioDir, sharedAudioFilePath } from "./paths";
import { audioFilePath } from "./audio";
import { dbAll, dbGet, dbRun } from "./db";
import { estimateTtsCostUsd } from "./pricing";
import type { CacheStats } from "./types";
import { currentUserId, currentUserScope } from "./userContext";

export interface CachedAudio {
  hash: string;
  filePath: string;
  bytes: number;
  durationMs: number;
  voice: string;
  useCount: number;
}

interface AudioCacheRow {
  hash: string;
  voice: string;
  style_prompt: string;
  chars: number;
  bytes: number;
  duration_ms: number;
  use_count: number;
}

const HASH_RE = /^[0-9a-f]{8,128}$/i;

export function getCachedAudio(hash: string): CachedAudio | null {
  if (!HASH_RE.test(hash)) return null;
  const row = dbGet<AudioCacheRow>(
    "SELECT hash, voice, style_prompt, chars, bytes, duration_ms, use_count FROM audio_cache WHERE hash = ?",
    hash,
  );
  if (!row) return null;
  const localPath = audioFilePath(hash);
  let filePath: string | null = null;
  if (existsSync(localPath)) {
    filePath = localPath;
  } else if (isMultiUser() && isSharedAudioCacheEnabled()) {
    const sharedPath = sharedAudioFilePath(path.basename(hash));
    if (existsSync(sharedPath)) filePath = sharedPath;
  }
  if (!filePath) {
    dbRun("DELETE FROM audio_cache WHERE hash = ?", hash);
    return null;
  }
  const ts = new Date().toISOString();
  dbRun(
    "UPDATE audio_cache SET last_used_at = ?, use_count = use_count + 1 WHERE hash = ?",
    ts,
    hash,
  );
  return {
    hash,
    filePath,
    bytes: row.bytes,
    durationMs: row.duration_ms,
    voice: row.voice,
    useCount: row.use_count + 1,
  };
}

export function saveCachedAudio(entry: {
  hash: string;
  voice: string;
  stylePrompt: string;
  textPreview: string;
  chars: number;
  wav: Buffer;
  durationMs: number;
}): CachedAudio {
  ensureDirs(currentPaths());
  const uid = currentUserId();
  if (isMultiUser() && isSharedAudioCacheEnabled()) {
    mkdirSync(getSharedAudioDir(), { recursive: true });
    const sharedPath = sharedAudioFilePath(path.basename(entry.hash));
    if (!existsSync(sharedPath)) {
      assertUserQuota(uid, entry.wav.length);
      writeFileSync(sharedPath, entry.wav);
    }
    addSharedAudioRef(entry.hash, uid);
    const ts = new Date().toISOString();
    dbRun(
      `INSERT INTO audio_cache (hash, voice, style_prompt, text_preview, chars, file_path, bytes, duration_ms, created_at, last_used_at, use_count)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
     ON CONFLICT(hash) DO UPDATE SET voice = excluded.voice, style_prompt = excluded.style_prompt,
       text_preview = excluded.text_preview, chars = excluded.chars, file_path = excluded.file_path,
       bytes = excluded.bytes, duration_ms = excluded.duration_ms, last_used_at = excluded.last_used_at,
       use_count = audio_cache.use_count + 1`,
      entry.hash,
      entry.voice,
      entry.stylePrompt,
      entry.textPreview.slice(0, 200),
      entry.chars,
      sharedPath,
      entry.wav.length,
      entry.durationMs,
      ts,
      ts,
    );
    const row = dbGet<AudioCacheRow>(
      "SELECT hash, voice, style_prompt, chars, bytes, duration_ms, use_count FROM audio_cache WHERE hash = ?",
      entry.hash,
    );
    return {
      hash: entry.hash,
      filePath: sharedPath,
      bytes: entry.wav.length,
      durationMs: entry.durationMs,
      voice: entry.voice,
      useCount: row?.use_count ?? 1,
    };
  }
  const filePath = audioFilePath(entry.hash);
  if (isMultiUser()) {
    if (!existsSync(filePath)) {
      assertUserQuota(uid, entry.wav.length);
    } else {
      try {
        const oldBytes = statSync(filePath).size;
        const delta = Math.max(0, entry.wav.length - oldBytes);
        if (delta > 0) assertUserQuota(uid, delta);
      } catch {
        assertUserQuota(uid, entry.wav.length);
      }
    }
  }
  writeFileSync(filePath, entry.wav);
  const ts = new Date().toISOString();
  dbRun(
    `INSERT INTO audio_cache (hash, voice, style_prompt, text_preview, chars, file_path, bytes, duration_ms, created_at, last_used_at, use_count)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
     ON CONFLICT(hash) DO UPDATE SET voice = excluded.voice, style_prompt = excluded.style_prompt,
       text_preview = excluded.text_preview, chars = excluded.chars, file_path = excluded.file_path,
       bytes = excluded.bytes, duration_ms = excluded.duration_ms, last_used_at = excluded.last_used_at,
       use_count = audio_cache.use_count + 1`,
    entry.hash,
    entry.voice,
    entry.stylePrompt,
    entry.textPreview.slice(0, 200),
    entry.chars,
    filePath,
    entry.wav.length,
    entry.durationMs,
    ts,
    ts,
  );
  const row = dbGet<AudioCacheRow>(
    "SELECT hash, voice, style_prompt, chars, bytes, duration_ms, use_count FROM audio_cache WHERE hash = ?",
    entry.hash,
  );
  return {
    hash: entry.hash,
    filePath,
    bytes: entry.wav.length,
    durationMs: entry.durationMs,
    voice: entry.voice,
    useCount: row?.use_count ?? 1,
  };
}

export function cacheStats(): CacheStats {
  const row = dbGet<{
    entries: number;
    bytes: number;
    chars: number;
    servedChars: number;
  }>(
    `SELECT COUNT(*) AS entries, COALESCE(SUM(bytes), 0) AS bytes,
            COALESCE(SUM(chars), 0) AS chars,
            COALESCE(SUM(chars * use_count), 0) AS servedChars
     FROM audio_cache`,
  );
  const audioDir = currentPaths().audioDir;
  let files = 0;
  try {
    files = readdirSync(audioDir).filter((f) => f.endsWith(".wav")).length;
  } catch {
    files = 0;
  }
  const chars = row?.chars ?? 0;
  const servedChars = row?.servedChars ?? 0;
  const estimatedCostUsd = estimateTtsCostUsd(chars);
  const estimatedSavedUsd = estimateTtsCostUsd(Math.max(0, servedChars - chars));
  const exposeAudioDir = !isMultiUser() || currentUserScope()?.role === "admin";
  return {
    entries: row?.entries ?? 0,
    bytes: row?.bytes ?? 0,
    files,
    audioDir: exposeAudioDir ? audioDir : "",
    chars,
    servedChars,
    estimatedCostUsd,
    estimatedSavedUsd,
  };
}

export function clearCache(): { removed: number; bytes: number } {
  const audioDir = currentPaths().audioDir;
  if (isMultiUser()) {
    try {
      const orphaned = removeAllUserSharedAudioRefs(currentUserId());
      for (const h of orphaned) {
        if (countSharedAudioRefs(h) !== 0) continue;
        try {
          unlinkSync(sharedAudioFilePath(path.basename(h)));
        } catch {
          // Already gone.
        }
      }
    } catch {
      // Shared cleanup is best-effort; per-user rows still clear below.
    }
  }
  const rows = dbAll<{ hash: string; bytes: number }>(
    "SELECT hash, bytes FROM audio_cache",
  );
  let removed = 0;
  let bytes = 0;
  for (const r of rows) {
    try {
      unlinkSync(audioFilePath(r.hash));
    } catch {
      // File already gone; still drop the row.
    }
    removed += 1;
    bytes += r.bytes;
  }
  try {
    for (const f of readdirSync(audioDir)) {
      if (f.endsWith(".wav")) {
        try {
          unlinkSync(path.join(audioDir, f));
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // ignore
  }
  dbRun("DELETE FROM audio_cache");
  dbRun("UPDATE sentences SET audio_hash = NULL, audio_duration_ms = NULL");
  return { removed, bytes };
}
