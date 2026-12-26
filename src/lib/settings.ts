import { isMultiUserActive as isMultiUser, isSharedAudioCacheEnabled } from "./users";
import { dbGet, dbRun } from "./db";
import type { PublicSettings } from "./types";
import { currentUserScope } from "./userContext";
import { DEFAULT_VOICE, isValidVoice } from "./voices";

export const DEFAULT_TTS_MODEL = "gemini-3.1-flash-tts-preview";
export const DEFAULT_TEXT_MODEL = "gemini-3.8-flash";

export function getSetting(key: string, fallback = ""): string {
  try {
    const row = dbGet<{ value: string }>(
      "SELECT value FROM settings WHERE key = ?",
      key,
    );
    return row?.value ?? fallback;
  } catch {
    return fallback;
  }
}

export function setSetting(key: string, value: string): void {
  dbRun(
    "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    key,
    value,
    new Date().toISOString(),
  );
}

/** Resolution order: explicit request key -> stored setting -> environment (if allowed). */
export function resolveApiKey(explicit?: string | null): string {
  if (explicit && explicit.trim()) return explicit.trim();
  const stored = getSetting("gemini_api_key", "").trim();
  if (stored) return stored;
  if (!isMultiUser() || currentUserScope()?.allowServerGeminiKey === true) {
    return (process.env.GEMINI_API_KEY || "").trim();
  }
  return "";
}

export function getDefaultVoice(): string {
  const v = getSetting("default_voice", DEFAULT_VOICE).trim() || DEFAULT_VOICE;
  return isValidVoice(v) ? v : DEFAULT_VOICE;
}

export function getDefaultSpeed(): number {
  const raw = Number(getSetting("default_speed", "1"));
  if (!Number.isFinite(raw)) return 1;
  return Math.min(4.5, Math.max(0.5, raw));
}

export function getTtsModel(): string {
  return (
    getSetting("tts_model", "").trim() ||
    process.env.GEMINI_TTS_MODEL?.trim() ||
    DEFAULT_TTS_MODEL
  );
}

export function getTextModel(): string {
  return (
    getSetting("text_model", "").trim() ||
    process.env.GEMINI_TEXT_MODEL?.trim() ||
    DEFAULT_TEXT_MODEL
  );
}

export const DEFAULT_OLLAMA_URL = process.env.OLLAMA_HOST || "http://127.0.0.1:11434";
export const DEFAULT_LOCAL_LLM_URL = process.env.LOCAL_LLM_URL || "http://127.0.0.1:1234/v1";
export const DEFAULT_LOCAL_TTS_URL = process.env.LOCAL_TTS_URL || "http://127.0.0.1:8880";

export function validateLocalUrl(raw: string, fallback: string): string {
  const v = (raw || "").trim();
  if (!v) return fallback;
  try {
    const u = new URL(v);
    if (u.protocol !== "http:" && u.protocol !== "https:") return fallback;
    return v.replace(/\/+$/, "");
  } catch {
    return fallback;
  }
}

export function getOllamaUrl(): string {
  if (isMultiUser() && currentUserScope()?.role !== "admin") {
    return DEFAULT_OLLAMA_URL;
  }
  return validateLocalUrl(getSetting("ollama_url", ""), DEFAULT_OLLAMA_URL);
}
export function getLocalLlmUrl(): string {
  if (isMultiUser() && currentUserScope()?.role !== "admin") {
    return DEFAULT_LOCAL_LLM_URL;
  }
  return validateLocalUrl(getSetting("local_llm_url", ""), DEFAULT_LOCAL_LLM_URL);
}
export function getLocalTtsUrl(): string {
  if (isMultiUser() && currentUserScope()?.role !== "admin") {
    return DEFAULT_LOCAL_TTS_URL;
  }
  return validateLocalUrl(getSetting("local_tts_url", ""), DEFAULT_LOCAL_TTS_URL);
}

export function getPublicSettings(): PublicSettings {
  const multiUser = isMultiUser();
  const scope = currentUserScope();
  const isAdmin = !multiUser || scope?.role === "admin";
  const canUseServerGeminiKey = !multiUser || Boolean(scope?.allowServerGeminiKey);
  const envKeyPresent = Boolean((process.env.GEMINI_API_KEY || "").trim());
  return {
    hasApiKey: Boolean(resolveApiKey()),
    serverKeyConfigured: envKeyPresent && (canUseServerGeminiKey || isAdmin),
    defaultVoice: getDefaultVoice(),
    defaultSpeed: getDefaultSpeed(),
    ttsModel: getTtsModel(),
    textModel: getTextModel(),
    ollamaUrl: getOllamaUrl(),
    localLlmUrl: getLocalLlmUrl(),
    localTtsUrl: getLocalTtsUrl(),
    personalKeyConfigured: Boolean(getSetting("gemini_api_key", "").trim()),
    canUseServerGeminiKey,
    canEditLocalServers: isAdmin,
    isAdmin,
    multiUser,
    sharedAudioCache: isMultiUser() ? isSharedAudioCacheEnabled() : false,
  };
}
