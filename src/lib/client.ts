// Client-side API helpers (fetch wrappers) + small formatters.

import type {
  AdminUserSummary,
  ApiTokenSummary,
  AudiobookExportFormat,
  AudioTranscribeAndNoteResult,
  AuthStatus,
  Bookmark,
  CacheStats,
  CharacterVoiceAssignment,
  ChatMessage,
  DialogueAnalysisResult,
  DocumentDetail,
  DocumentSummary,
  DocumentTranslation,
  ExtractResult,
  Feed,
  FeedItem,
  Folder,
  GlobalSearchHit,
  Highlight,
  HighlightColor,
  InviteSummary,
  ModelsResponse,
  OcrResult,
  PodcastEpisode,
  PrerenderCompleteEvent,
  PrerenderEvent,
  PrerenderOptions,
  PrerenderStats,
  PronunciationRule,
  PublicSettings,
  PublicUser,
  QuizResult,
  ReadingSessionInput,
  ReadingStats,
  RemoteLibraryDto,
  SharedDocumentSummary,
  SharedWithTarget,
  SyncDownloadResult,
  SyncRemoveResult,
  SyncStatusDto,
  SyncSummaryDto,
  TranslationLanguage,
  TtsResponse,
  UserRole,
  VoiceInfo,
} from "./types";

export class ApiError extends Error {
  status: number;
  constructor(message: string, status = 500) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

async function parse<T>(res: Response, url?: string): Promise<T> {
  if (!res.ok) {
    let message = `Request failed (HTTP ${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body?.error) message = body.error;
    } catch {
      // keep default
    }
    if (
      res.status === 401 &&
      typeof window !== "undefined" &&
      (!url || !url.startsWith("/api/auth/"))
    ) {
      window.dispatchEvent(new CustomEvent("voxshelf:unauthorized"));
    }
    throw new ApiError(message, res.status);
  }
  return (await res.json()) as T;
}

async function get<T>(url: string): Promise<T> {
  return parse<T>(await fetch(url, { cache: "no-store" }), url);
}

async function send<T>(url: string, method: string, body?: unknown): Promise<T> {
  return parse<T>(
    await fetch(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    url,
  );
}

export const api = {
  listDocuments: (params?: { q?: string; tag?: string; sort?: string; archived?: boolean; folder?: string }) => {
    const sp = new URLSearchParams();
    if (params?.q) sp.set("q", params.q);
    if (params?.tag) sp.set("tag", params.tag);
    if (params?.sort) sp.set("sort", params.sort);
    if (params?.archived) sp.set("archived", "1");
    if (params?.folder) sp.set("folder", params.folder);
    const qs = sp.toString();
    return get<{ documents: DocumentSummary[]; tags: string[] }>(
      `/api/documents${qs ? `?${qs}` : ""}`,
    );
  },
  getDocument: (id: string) => get<DocumentDetail>(`/api/documents/${id}`),
  createDocument: (input: {
    title?: string;
    text: string;
    sourceType?: string;
    sourceUrl?: string | null;
    author?: string | null;
    voice?: string;
    tags?: string[];
  }) => send<DocumentSummary>("/api/documents", "POST", input),
  updateDocument: (id: string, patch: Record<string, unknown>) =>
    send<DocumentSummary>(`/api/documents/${id}`, "PATCH", patch),
  deleteDocument: (id: string) =>
    send<{ ok: boolean }>(`/api/documents/${id}`, "DELETE"),

  tts: (input: { text: string; voice?: string; stylePrompt?: string }) =>
    send<TtsResponse>("/api/tts", "POST", input),

  getPrerenderStats: (docId: string) =>
    get<PrerenderStats>(`/api/documents/${docId}/prerender`),

  /**
   * Stream a pre-render job. Resolves with the final `complete` summary.
   * Pass an AbortSignal to pause/cancel mid-run.
   */
  prerenderStream: async (
    docId: string,
    options: PrerenderOptions,
    onEvent: (event: PrerenderEvent) => void,
    signal?: AbortSignal,
  ): Promise<PrerenderCompleteEvent> => {
    const res = await fetch(`/api/documents/${docId}/prerender`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(options),
      signal,
    });
    if (!res.ok) {
      let message = `Pre-render failed (HTTP ${res.status})`;
      try {
        const body = (await res.json()) as { error?: string };
        if (body?.error) message = body.error;
      } catch {
        // keep default
      }
      if (res.status === 401 && typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("voxshelf:unauthorized"));
      }
      throw new ApiError(message, res.status);
    }
    if (!res.body) throw new ApiError("Pre-render stream is empty.", 500);

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let summary: PrerenderCompleteEvent | null = null;

    const handleFrame = (frame: string) => {
      for (const line of frame.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("data:")) continue;
        const payload = trimmed.slice(5).trim();
        if (!payload) continue;
        try {
          const event = JSON.parse(payload) as PrerenderEvent;
          if (event.type === "complete") summary = event;
          onEvent(event);
        } catch {
          // Ignore malformed frames; the stream continues.
        }
      }
    };

    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary = buffer.indexOf("\n\n");
      while (boundary !== -1) {
        handleFrame(buffer.slice(0, boundary));
        buffer = buffer.slice(boundary + 2);
        boundary = buffer.indexOf("\n\n");
      }
    }
    if (buffer.trim()) handleFrame(buffer);

    if (!summary) {
      throw new ApiError(
        signal?.aborted ? "Pre-render was cancelled." : "Pre-render ended without a summary.",
        signal?.aborted ? 499 : 500,
      );
    }
    return summary;
  },

  extractFile: async (file: File, opts?: { cleanup?: boolean; ocrMode?: string }) => {
    const form = new FormData();
    form.append("file", file);
    if (opts?.cleanup) form.append("cleanup", "1");
    if (opts?.ocrMode) form.append("ocrMode", opts.ocrMode);
    const res = await fetch("/api/extract", { method: "POST", body: form });
    return parse<ExtractResult>(res);
  },
  extractUrl: async (url: string, cleanup?: boolean) => {
    const form = new FormData();
    form.append("url", url);
    if (cleanup) form.append("cleanup", "1");
    const res = await fetch("/api/extract", { method: "POST", body: form });
    return parse<ExtractResult>(res);
  },

  ocr: async (file: File, opts?: { mode?: string; cleanup?: boolean }) => {
    const form = new FormData();
    form.append("file", file);
    if (opts?.mode) form.append("mode", opts.mode);
    if (opts?.cleanup) form.append("cleanup", "1");
    const res = await fetch("/api/ocr", { method: "POST", body: form });
    return parse<OcrResult & { cleaned?: string }>(res);
  },

  summarize: (input: { documentId?: string; title?: string; text?: string; length?: "short" | "detailed" }) =>
    send<{ summary: string }>("/api/ai/summary", "POST", input),
  explain: (selection: string, context?: string) =>
    send<{ explanation: string }>("/api/ai/explain", "POST", { selection, context }),
  cleanup: (text: string, mode?: "extract" | "dictation") =>
    send<{ text: string }>("/api/ai/cleanup", "POST", { text, mode }),
  transcribe: async (file: Blob) => {
    const form = new FormData();
    form.append("file", file, "dictation.webm");
    const res = await fetch("/api/ai/transcribe", { method: "POST", body: form });
    return parse<{ text: string }>(res);
  },
  createLiveTranscribeToken: (opts?: { model?: string; languageCodes?: string[]; key?: string }) =>
    send<{ token: string; model: string; apiVersion: string }>("/api/ai/transcribe-live", "POST", opts ?? {}),
  transcribeAndNote: async (formData: FormData) => {
    const res = await fetch("/api/audio/transcribe-note", {
      method: "POST",
      body: formData,
    });
    return parse<{ document: DocumentSummary; result: AudioTranscribeAndNoteResult }>(res);
  },
  getDocumentRecordingUrl: (docId: string) => `/api/documents/${docId}/recording`,
  chat: (input: { documentId: string; messages?: ChatMessage[]; userQuestion: string }) =>
    send<{ answer: string }>("/api/ai/chat", "POST", input),
  quiz: (input: { documentId: string }) =>
    send<QuizResult>("/api/ai/quiz", "POST", input),
  podcast: (input: { documentId: string; saveAsDocument?: boolean }) =>
    send<PodcastEpisode>("/api/ai/podcast", "POST", input),
  listPodcasts: (docId: string) =>
    get<{ podcasts: PodcastEpisode[] }>(`/api/ai/podcast?documentId=${encodeURIComponent(docId)}`),

  analyzeDialogue: (docId: string, key?: string) =>
    send<{ documentId: string; analysis: DialogueAnalysisResult }>(
      "/api/ai/dialogue",
      "POST",
      { documentId: docId, key },
    ),
  updateDialogueVoices: (
    docId: string,
    characters: CharacterVoiceAssignment[],
    enabled?: boolean,
  ) =>
    send<{ success: boolean; documentId: string; analysis: DialogueAnalysisResult }>(
      "/api/ai/dialogue",
      "PUT",
      { documentId: docId, characters, enabled },
    ),

  listBookmarks: (docId: string) =>
    get<{ bookmarks: Bookmark[] }>(`/api/documents/${docId}/bookmarks`),
  addBookmark: (docId: string, sentenceIdx: number, note?: string) =>
    send<Bookmark>(`/api/documents/${docId}/bookmarks`, "POST", { sentenceIdx, note }),
  deleteBookmark: (docId: string, bookmarkId: string) =>
    send<{ ok: boolean }>(`/api/documents/${docId}/bookmarks/${bookmarkId}`, "DELETE"),

  listHighlights: (docId: string) =>
    get<{ highlights: Highlight[] }>(`/api/documents/${docId}/highlights`),
  addHighlight: (docId: string, input: { sentenceIdx: number; text: string; color?: HighlightColor; note?: string }) =>
    send<Highlight>(`/api/documents/${docId}/highlights`, "POST", input),
  updateHighlight: (docId: string, highlightId: string, input: { note?: string | null; color?: HighlightColor }) =>
    send<Highlight>(`/api/documents/${docId}/highlights/${highlightId}`, "PATCH", input),
  deleteHighlight: (docId: string, highlightId: string) =>
    send<{ ok: boolean }>(`/api/documents/${docId}/highlights/${highlightId}`, "DELETE"),

  listFolders: () => get<{ folders: Folder[] }>("/api/folders"),
  createFolder: (name: string, color?: string | null) =>
    send<Folder>("/api/folders", "POST", { name, color }),
  deleteFolder: (id: string) => send<{ ok: boolean }>(`/api/folders/${id}`, "DELETE"),

  listFeeds: (params?: { feedId?: string; unread?: boolean; limit?: number }) => {
    const sp = new URLSearchParams();
    if (params?.feedId) sp.set("feedId", params.feedId);
    if (params?.unread) sp.set("unread", "1");
    if (params?.limit) sp.set("limit", String(params.limit));
    const qs = sp.toString();
    return get<{ feeds: Feed[]; items: FeedItem[] }>(`/api/feeds${qs ? `?${qs}` : ""}`);
  },
  subscribeFeed: (url: string) =>
    send<{ feed: Feed; items: FeedItem[] }>("/api/feeds", "POST", { action: "subscribe", url }),
  refreshFeed: (feedId: string) =>
    send<{ ok: boolean; added: number }>("/api/feeds", "POST", { action: "refresh", feedId }),
  importFeedItem: (itemId: string) =>
    send<DocumentSummary>("/api/feeds", "POST", { action: "import", itemId }),
  deleteFeed: (feedId: string) =>
    send<{ ok: boolean }>("/api/feeds", "POST", { action: "delete", feedId }),
  markFeedItemRead: (itemId: string, isRead = true) =>
    send<{ ok: boolean }>("/api/feeds", "POST", { action: "mark-read", itemId, isRead }),

  voices: () =>
    get<{ voices: VoiceInfo[]; localVoices?: VoiceInfo[]; default: string }>("/api/voices"),
  models: (key?: string) =>
    get<ModelsResponse>(
      `/api/models${key?.trim() ? `?key=${encodeURIComponent(key.trim())}` : ""}`,
    ),
  health: () =>
    get<{
      ok: boolean;
      status: string;
      version?: string;
      engine?: string;
      time?: string;
      capabilities?: {
        localTts: boolean;
        localTtsEngine: string | null;
        ollamaOnline: boolean;
        localLlmOnline: boolean;
        builtinNlp: boolean;
        ffmpeg: boolean;
      };
    }>("/api/health"),
  settings: () => get<PublicSettings>("/api/settings"),
  updateSettings: (patch: {
    geminiApiKey?: string;
    defaultVoice?: string;
    defaultSpeed?: number;
    ttsModel?: string;
    textModel?: string;
    ollamaUrl?: string;
    localLlmUrl?: string;
    localTtsUrl?: string;
  }) => send<PublicSettings>("/api/settings", "PUT", patch),
  cacheStats: () => get<CacheStats>("/api/cache"),
  clearCache: () => send<{ ok: boolean; removed: number; bytes: number }>("/api/cache", "DELETE"),
  importData: (data: unknown) => send<{ ok: boolean; imported: number; skipped: number }>("/api/data/import", "POST", data),

  listPronunciations: () =>
    get<{ rules: PronunciationRule[] }>("/api/pronunciations"),
  savePronunciation: (input: { id?: string; word: string; replacement: string; caseSensitive?: boolean }) =>
    send<{ rules: PronunciationRule[] }>("/api/pronunciations", "POST", input),
  deletePronunciation: (id: string) =>
    send<{ ok: boolean }>(`/api/pronunciations?id=${encodeURIComponent(id)}`, "DELETE"),

  getStats: () => get<ReadingStats>("/api/stats"),
  recordSession: (input: ReadingSessionInput) =>
    send<{ ok: boolean }>("/api/stats/session", "POST", input),

  syncStatus: () => get<SyncStatusDto>("/api/sync/status"),
  syncConfig: (patch: {
    serverUrl?: string;
    enabled?: boolean;
    apiKey?: string;
    mode?: "full" | "selective";
  }) => send<SyncStatusDto>("/api/sync/config", "POST", patch),
  syncNow: () => send<SyncSummaryDto>("/api/sync/now", "POST"),
  syncRemoteLibrary: () => get<RemoteLibraryDto>("/api/sync/remote-library"),
  syncDownload: (pick: { docIds?: string[]; folderIds?: string[] }) =>
    send<SyncDownloadResult>("/api/sync/download", "POST", pick),
  syncRemove: (pick: { docIds?: string[]; folderIds?: string[] }) =>
    send<SyncRemoveResult>("/api/sync/remove", "POST", pick),

  searchLibrary: (q: string, limit = 40) =>
    get<{ query: string; hits: GlobalSearchHit[] }>(
      `/api/search?q=${encodeURIComponent(q)}&limit=${limit}`,
    ),

  getTranslation: (documentId: string, language: TranslationLanguage) =>
    get<{ translation: DocumentTranslation | null }>(
      `/api/ai/translate?documentId=${encodeURIComponent(documentId)}&language=${encodeURIComponent(language)}`,
    ),
  translateDocument: (input: {
    documentId: string;
    language: TranslationLanguage;
    startIdx?: number;
    count?: number;
    force?: boolean;
  }) => send<{ translation: DocumentTranslation }>("/api/ai/translate", "POST", input),

  getAudiobookExportUrl: (
    docId: string,
    opts?: { format?: AudiobookExportFormat; voice?: string; style?: string },
  ) => {
    const sp = new URLSearchParams();
    if (opts?.format) sp.set("format", opts.format);
    if (opts?.voice) sp.set("voice", opts.voice);
    if (opts?.style) sp.set("style", opts.style);
    sp.set("download", "1");
    return `/api/documents/${docId}/audiobook?${sp.toString()}`;
  },

  authStatus: () => get<AuthStatus>("/api/auth/status"),
  authSetup: (input: { username: string; displayName?: string; password: string }) =>
    send<{ ok: boolean; user: PublicUser }>("/api/auth/setup", "POST", input),
  authLogin: (
    input: string | { key: string } | { username: string; password: string },
  ) =>
    send<{ ok: boolean; locked: boolean; user?: PublicUser }>(
      "/api/auth/login",
      "POST",
      typeof input === "string" ? { key: input } : input,
    ),
  authRegister: (input: { username: string; displayName?: string; password: string; inviteCode?: string }) =>
    send<{ ok: boolean; user: PublicUser }>("/api/auth/register", "POST", input),
  authLogout: () => send<{ ok: boolean }>("/api/auth/logout", "POST"),

  getAccount: () =>
    get<{ user: PublicUser; sessionsCount: number }>("/api/account"),
  updateAccount: (patch: { displayName: string }) =>
    send<{ user: PublicUser }>("/api/account", "PATCH", patch),
  changePassword: (input: { currentPassword: string; newPassword: string }) =>
    send<{ ok: boolean; revokedOtherSessions: number }>(
      "/api/account/password",
      "POST",
      input,
    ),
  revokeOtherSessions: () =>
    send<{ ok: boolean; revoked: number }>(
      "/api/account/sessions/revoke-others",
      "POST",
    ),
  listApiTokens: () =>
    get<{ tokens: ApiTokenSummary[] }>("/api/account/tokens"),
  createApiToken: (input: { label: string; scopes?: ("sync" | "api")[] }) =>
    send<{ token: ApiTokenSummary; secret: string }>(
      "/api/account/tokens",
      "POST",
      input,
    ),
  revokeApiToken: (id: string) =>
    send<{ ok: boolean }>(`/api/account/tokens/${encodeURIComponent(id)}`, "DELETE"),

  adminListUsers: () =>
    get<{
      users: AdminUserSummary[];
      registrationOpen: boolean;
      allowServerGeminiKeyDefault: boolean;
      sharedAudioCache?: boolean;
      serverKeyConfigured: boolean;
    }>("/api/admin/users"),
  adminCreateUser: (input: {
    username: string;
    displayName?: string;
    password: string;
    role?: UserRole;
    allowServerGeminiKey?: boolean;
    quotaBytes?: number | null;
  }) => send<{ user: PublicUser }>("/api/admin/users", "POST", input),
  adminUpdateUser: (
    id: string,
    patch: {
      displayName?: string;
      role?: UserRole;
      disabled?: boolean;
      allowServerGeminiKey?: boolean;
      quotaBytes?: number | null;
    },
  ) =>
    send<{ user: PublicUser }>(
      `/api/admin/users/${encodeURIComponent(id)}`,
      "PATCH",
      patch,
    ),
  adminResetUserPassword: (id: string, newPassword: string) =>
    send<{ ok: boolean }>(
      `/api/admin/users/${encodeURIComponent(id)}/reset-password`,
      "POST",
      { newPassword },
    ),
  adminDeleteUser: (id: string) =>
    send<{ ok: boolean }>(`/api/admin/users/${encodeURIComponent(id)}`, "DELETE"),
  adminUpdateAuthSettings: (patch: {
    registrationOpen?: boolean;
    allowServerGeminiKeyDefault?: boolean;
    sharedAudioCache?: boolean;
  }) =>
    send<{
      registrationOpen: boolean;
      allowServerGeminiKeyDefault: boolean;
      sharedAudioCache?: boolean;
    }>("/api/admin/auth-settings", "PATCH", patch),
  adminListInvites: () =>
    get<{ invites: InviteSummary[] }>("/api/admin/invites"),
  adminCreateInvite: (input: { role?: UserRole; maxUses?: number; expiresInDays?: number | null }) =>
    send<{ invite: InviteSummary; code: string }>("/api/admin/invites", "POST", input),
  adminRevokeInvite: (id: string) =>
    send<{ ok: boolean }>(`/api/admin/invites/${encodeURIComponent(id)}`, "DELETE"),
  listDocumentShares: (id: string) =>
    get<{ shares: SharedWithTarget[] }>(`/api/documents/${encodeURIComponent(id)}/shares`),
  shareDocument: (id: string, target: string) =>
    send<{ share: SharedWithTarget }>(`/api/documents/${encodeURIComponent(id)}/shares`, "POST", { target }),
  unshareDocument: (id: string, shareId: string) =>
    send<{ ok: boolean }>(`/api/documents/${encodeURIComponent(id)}/shares?shareId=${encodeURIComponent(shareId)}`, "DELETE"),
  listSharedWithMe: () => get<{ shares: SharedDocumentSummary[] }>("/api/shared"),
  getSharedDocument: (shareId: string) =>
    get<{ share: SharedDocumentSummary; document: DocumentDetail }>(`/api/shared/${encodeURIComponent(shareId)}`),
  copySharedDocument: (shareId: string) =>
    send<{ document: DocumentSummary }>(`/api/shared/${encodeURIComponent(shareId)}`, "POST"),
  combineAudiobooks: async (input: {
    docIds: string[];
    title?: string;
    author?: string | null;
    voice?: string;
    style?: string;
    format?: AudiobookExportFormat;
  }): Promise<{ blob: Blob; filename: string }> => {
    const res = await fetch("/api/audiobook/combine", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    if (!res.ok) {
      let message = `Combine failed (HTTP ${res.status})`;
      try {
        const body = (await res.json()) as { error?: string };
        if (body?.error) message = body.error;
      } catch {
        // keep default
      }
      throw new ApiError(message, res.status);
    }
    const blob = await res.blob();
    const disposition = res.headers.get("content-disposition") ?? "";
    const match = /filename="?([^";]+)"?/.exec(disposition);
    return { blob, filename: (match?.[1] ?? "combined-audiobook").trim() || "combined-audiobook" };
  },
};

export function formatBytes(bytes: number): string {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

export function downloadTextFile(filename: string, text: string, mime = "text/plain"): void {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function safeFilename(name: string, ext: string): string {
  const base = name.replace(/[^\w\d-_]+/g, "_").slice(0, 80) || "voxshelf";
  return `${base}.${ext}`;
}

/** One Anki-importable question/answer pair. */
export interface AnkiCard {
  front: string;
  back: string;
}

/** Collapse whitespace so a field survives tab-separated export. */
function tsvField(value: string): string {
  return value
    .replace(/[\t\n\r]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/**
 * Standard Anki import format: one `Question\tAnswer\tTags` line per card,
 * with a trailing newline.
 */
export function buildAnkiTsv(
  cards: AnkiCard[],
  tags: string[] = ["voxshelf"],
): string {
  if (cards.length === 0) return "";
  const tagCol = tags.map(tsvField).filter(Boolean).join(" ");
  return (
    cards.map((c) => `${tsvField(c.front)}\t${tsvField(c.back)}\t${tagCol}`).join("\n") + "\n"
  );
}

const OBSIDIAN_COLOR_DOT: Record<string, string> = {
  yellow: "🟡",
  blue: "🔵",
  green: "🟢",
  purple: "🟣",
  pink: "🩷",
};

function yamlQuoted(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/[\n\r]+/g, " ")}"`;
}

/**
 * Obsidian-ready markdown: YAML frontmatter followed by every highlight with
 * its color indicator, sentence/position context, user note, and timestamp.
 */
export function buildObsidianHighlightsMarkdown(
  doc: DocumentDetail,
  highlights: Highlight[],
): string {
  const sorted = [...highlights].sort((a, b) => a.sentenceIdx - b.sentenceIdx);
  const total = doc.sentenceCount || doc.sentences.length || 1;
  const lines: string[] = [
    "---",
    `title: ${yamlQuoted(doc.title)}`,
    `author: ${yamlQuoted(doc.author ?? "")}`,
    `source: ${yamlQuoted(doc.sourceUrl ?? doc.sourceType)}`,
    `exported_at: ${yamlQuoted(new Date().toISOString())}`,
    "tags: [voxshelf, highlights, reading]",
    "---",
    "",
    `# ${doc.title} — Highlights`,
    "",
  ];
  sorted.forEach((h, i) => {
    const pct = Math.round(((h.sentenceIdx + 1) / total) * 100);
    const dot = OBSIDIAN_COLOR_DOT[h.color] ?? "⬜";
    lines.push(
      `## ${dot} ${i + 1}. Sentence ${h.sentenceIdx + 1} of ${total} (${pct}%) — ${h.color}`,
      "",
    );
    for (const line of h.text.split("\n")) lines.push(`> ${line}`);
    lines.push("");
    const prev = doc.sentences[h.sentenceIdx - 1]?.text;
    const next = doc.sentences[h.sentenceIdx + 1]?.text;
    const context = [prev, next].filter(Boolean).join(" ");
    if (context) {
      lines.push("**Context:**", "", `> *${context}*`, "");
    }
    if (h.note) lines.push(`**Note:** ${h.note}`, "");
    lines.push(`*Added: ${new Date(h.createdAt).toLocaleString()}*`, "");
  });
  return lines.join("\n");
}
