import { randomUUID } from "crypto";
import { dbAll, dbGet, dbRun, getDb, recordTombstone } from "./db";
import { countWords, splitSentences } from "./text";
import type {
  AudioNoteMetadata,
  Bookmark,
  DialogueAnalysisResult,
  DocumentDetail,
  DocumentSummary,
  Folder,
  GlobalSearchHit,
  Highlight,
  HighlightColor,
  Sentence,
  SourceType,
} from "./types";
import { DEFAULT_VOICE, isValidVoice } from "./voices";
import { getDefaultSpeed, getDefaultVoice } from "./settings";
import { assertUserQuota, isMultiUserActive, removeSharesForDoc } from "./users";
import { currentUserId } from "./userContext";

export interface DocumentMetadata extends AudioNoteMetadata {
  dialogueActing?: DialogueAnalysisResult | null;
}

interface DocumentRow {
  id: string;
  title: string;
  author: string | null;
  source_type: string;
  source_url: string | null;
  full_text: string;
  total_chars: number;
  word_count: number;
  sentence_count: number;
  voice: string;
  style_prompt: string | null;
  speed: number;
  folder_id: string | null;
  tags: string;
  progress_sentence_index: number;
  progress_char_offset: number;
  progress_updated_at: string | null;
  is_archived: number;
  created_at: string;
  updated_at: string;
  metadata?: string;
}

interface SentenceRow {
  doc_id: string;
  idx: number;
  text: string;
  char_start: number;
  char_end: number;
  is_paragraph_start?: number;
  audio_hash: string | null;
  audio_duration_ms: number | null;
}

interface BookmarkRow {
  id: string;
  doc_id: string;
  sentence_idx: number;
  note: string | null;
  created_at: string;
}

interface HighlightRow {
  id: string;
  doc_id: string;
  sentence_idx: number;
  text: string;
  color: string;
  note: string | null;
  created_at: string;
}

interface FolderRow {
  id: string;
  name: string;
  color: string | null;
  created_at: string;
}

function nowIso(): string {
  return new Date().toISOString();
}

export function parseTags(json: string | null): string[] {
  if (!json) return [];
  try {
    const v: unknown = JSON.parse(json);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function parseMetadata(json?: string | null): DocumentMetadata | null {
  if (!json) return null;
  try {
    const v: unknown = JSON.parse(json);
    return typeof v === "object" && v !== null ? (v as DocumentMetadata) : null;
  } catch {
    return null;
  }
}

function toSummary(row: DocumentRow & { cached_sentences?: number }): DocumentSummary {
  const cached =
    typeof row.cached_sentences === "number" ? row.cached_sentences : undefined;
  const docMeta = parseMetadata(row.metadata);
  return {
    id: row.id,
    title: row.title,
    author: row.author,
    sourceType: row.source_type as SourceType,
    sourceUrl: row.source_url,
    totalChars: row.total_chars,
    wordCount: row.word_count,
    sentenceCount: row.sentence_count,
    prerenderPct:
      cached === undefined || row.sentence_count <= 0
        ? undefined
        : Math.min(100, Math.round((cached / row.sentence_count) * 100)),
    voice: row.voice,
    speed: row.speed,
    folderId: row.folder_id ?? null,
    tags: parseTags(row.tags),
    progressSentenceIndex: row.progress_sentence_index,
    progressCharOffset: row.progress_char_offset,
    progressUpdatedAt: row.progress_updated_at,
    isArchived: row.is_archived === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    originalAudioUrl: docMeta?.originalAudioUrl ?? null,
    audioNotes: docMeta,
    dialogueActing: docMeta?.dialogueActing ?? null,
  };
}

function toSentence(row: SentenceRow): Sentence {
  return {
    idx: row.idx,
    text: row.text,
    charStart: row.char_start,
    charEnd: row.char_end,
    isParagraphStart: row.is_paragraph_start === 1,
    audioHash: row.audio_hash,
    audioDurationMs: row.audio_duration_ms,
  };
}

function toBookmark(row: BookmarkRow, preview?: string): Bookmark {
  return {
    id: row.id,
    docId: row.doc_id,
    sentenceIdx: row.sentence_idx,
    note: row.note,
    createdAt: row.created_at,
    sentencePreview: preview,
  };
}

const HIGHLIGHT_COLORS: HighlightColor[] = ["yellow", "blue", "green", "purple", "pink"];

export function normalizeHighlightColor(c: unknown): HighlightColor {
  return typeof c === "string" && (HIGHLIGHT_COLORS as string[]).includes(c)
    ? (c as HighlightColor)
    : "yellow";
}

function toHighlight(row: HighlightRow): Highlight {
  return {
    id: row.id,
    docId: row.doc_id,
    sentenceIdx: row.sentence_idx,
    text: row.text,
    color: normalizeHighlightColor(row.color),
    note: row.note,
    createdAt: row.created_at,
  };
}

function toFolder(row: FolderRow, documentCount?: number): Folder {
  return {
    id: row.id,
    name: row.name,
    color: row.color,
    createdAt: row.created_at,
    documentCount,
  };
}

export interface CreateDocumentInput {
  id?: string;
  title?: string;
  text: string;
  sourceType?: SourceType;
  sourceUrl?: string | null;
  author?: string | null;
  voice?: string;
  stylePrompt?: string | null;
  speed?: number;
  folderId?: string | null;
  tags?: string[];
  metadata?: AudioNoteMetadata | Record<string, unknown> | null;
}

export function createDocument(input: CreateDocumentInput): DocumentSummary {
  if (isMultiUserActive()) {
    assertUserQuota(currentUserId(), Buffer.byteLength(input.text, "utf8"));
  }
  // Split the raw text so newline-based paragraph detection works;
  // splitSentences normalizes whitespace internally for offsets.
  const sentences = splitSentences(input.text);
  if (sentences.length === 0) {
    if (!input.text.replace(/\s+/g, " ").trim()) {
      throw new Error("Document text is empty.");
    }
    throw new Error("No readable sentences found.");
  }
  const text = input.text.replace(/\s+/g, " ").trim();
  if (text.length > 2_000_000) {
    throw new Error("Document is too large (max ~2M characters).");
  }

  const id = input.id?.trim() || randomUUID();
  const ts = nowIso();
  const title = input.title?.trim().slice(0, 300) || "Untitled";
  const voice =
    input.voice && isValidVoice(input.voice) ? input.voice : getDefaultVoice();
  const speed =
    typeof input.speed === "number" && Number.isFinite(input.speed)
      ? Math.min(4.5, Math.max(0.5, input.speed))
      : getDefaultSpeed();

  const metaObj: AudioNoteMetadata = input.metadata ? { ...input.metadata } : {};
  if (
    (input.sourceType === "audio-recording" || input.sourceType === "voice-note") &&
    !metaObj.originalAudioUrl
  ) {
    metaObj.originalAudioUrl = `/api/documents/${id}/recording`;
  }
  const metadataJson = JSON.stringify(metaObj);

  dbRun(
    `INSERT INTO documents (id, title, author, source_type, source_url, full_text, total_chars, word_count, sentence_count, voice, style_prompt, speed, folder_id, tags, progress_sentence_index, progress_char_offset, progress_updated_at, is_archived, created_at, updated_at, metadata)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, NULL, 0, ?, ?, ?)`,
    id,
    title,
    input.author?.trim().slice(0, 300) || null,
    input.sourceType || "paste",
    input.sourceUrl || null,
    text,
    text.length,
    countWords(text),
    sentences.length,
    voice,
    input.stylePrompt?.trim().slice(0, 1000) || null,
    speed,
    input.folderId || null,
    JSON.stringify((input.tags || []).filter(Boolean).slice(0, 20)),
    ts,
    ts,
    metadataJson,
  );

  const stmt = getDb().prepare(
    "INSERT INTO sentences (doc_id, idx, text, char_start, char_end, is_paragraph_start) VALUES (?, ?, ?, ?, ?, ?)",
  );
  sentences.forEach((s, i) => {
    stmt.run(id, i, s.text, s.start, s.end, s.isParagraphStart ? 1 : 0);
  });

  const created = dbGet<DocumentRow>("SELECT * FROM documents WHERE id = ?", id);
  if (!created) throw new Error("Failed to create document.");
  return toSummary(created);
}

export interface ListOptions {
  q?: string;
  tag?: string;
  sort?: "updated" | "created" | "title" | "progress" | "length-desc" | "length-asc";
  includeArchived?: boolean;
  /** "unfiled" filters to folder_id IS NULL; otherwise an exact folder id. */
  folderId?: string;
}

export function listDocuments(opts: ListOptions = {}): DocumentSummary[] {
  const where: string[] = [];
  const params: unknown[] = [];
  if (!opts.includeArchived) where.push("is_archived = 0");
  if (opts.q?.trim()) {
    where.push("(title LIKE ? OR author LIKE ? OR tags LIKE ?)");
    const like = `%${opts.q.trim()}%`;
    params.push(like, like, like);
  }
  if (opts.tag?.trim()) {
    where.push("tags LIKE ?");
    params.push(`%"${opts.tag.trim()}"%`);
  }
  if (opts.folderId === "unfiled") {
    where.push("folder_id IS NULL");
  } else if (opts.folderId) {
    where.push("folder_id = ?");
    params.push(opts.folderId);
  }
  // Default "Recently Read / Updated": most recent listening progress first,
  // falling back to the edit timestamp for never-played documents.
  let order = "COALESCE(progress_updated_at, updated_at) DESC";
  if (opts.sort === "created") order = "created_at DESC";
  else if (opts.sort === "title") order = "title COLLATE NOCASE ASC";
  else if (opts.sort === "progress") order = "progress_updated_at DESC";
  else if (opts.sort === "length-desc") order = "word_count DESC";
  else if (opts.sort === "length-asc") order = "word_count ASC";
  const sql = `SELECT documents.*, (SELECT COUNT(*) FROM sentences s WHERE s.doc_id = documents.id AND s.audio_hash IS NOT NULL) AS cached_sentences FROM documents${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY ${order} LIMIT 500`;
  return dbAll<DocumentRow & { cached_sentences: number }>(sql, ...params).map(toSummary);
}

export function listAllTags(): string[] {
  const rows = dbAll<{ tags: string }>("SELECT tags FROM documents");
  const set = new Set<string>();
  for (const r of rows) for (const t of parseTags(r.tags)) set.add(t);
  return [...set].sort((a, b) => a.localeCompare(b));
}

export function getDocumentDetail(id: string): DocumentDetail | null {
  const row = dbGet<DocumentRow>("SELECT * FROM documents WHERE id = ?", id);
  if (!row) return null;
  const sentences = dbAll<SentenceRow>(
    "SELECT * FROM sentences WHERE doc_id = ? ORDER BY idx ASC",
    id,
  ).map(toSentence);
  const bookmarks = listBookmarks(id);
  const highlights = listHighlights(id);
  const docMeta = parseMetadata(row.metadata);
  return {
    ...toSummary(row),
    stylePrompt: row.style_prompt,
    sentences,
    bookmarks,
    highlights,
    dialogueActing: docMeta?.dialogueActing ?? null,
  };
}

export function saveDocumentDialogue(
  docId: string,
  analysis: DialogueAnalysisResult,
): void {
  const existing = dbGet<DocumentRow>("SELECT * FROM documents WHERE id = ?", docId);
  if (!existing) throw new Error("Document not found.");
  let currentMeta: Record<string, unknown> = {};
  try {
    if (existing.metadata) currentMeta = JSON.parse(existing.metadata);
  } catch {
    currentMeta = {};
  }
  currentMeta.dialogueActing = analysis;
  const metaJson = JSON.stringify(currentMeta);
  dbRun(
    "UPDATE documents SET metadata = ?, updated_at = ? WHERE id = ?",
    metaJson,
    nowIso(),
    docId,
  );
}

export function getDocumentText(id: string): string | null {
  const row = dbGet<{ full_text: string }>(
    "SELECT full_text FROM documents WHERE id = ?",
    id,
  );
  return row?.full_text ?? null;
}

export interface UpdateDocumentPatch {
  title?: string;
  author?: string | null;
  voice?: string;
  stylePrompt?: string | null;
  speed?: number;
  folderId?: string | null;
  tags?: string[];
  progressSentenceIndex?: number;
  progressCharOffset?: number;
  isArchived?: boolean;
  metadata?: DocumentMetadata | Record<string, unknown> | null;
  dialogueActing?: DialogueAnalysisResult | null;
}

export function updateDocument(
  id: string,
  patch: UpdateDocumentPatch,
): DocumentSummary | null {
  const existing = dbGet<DocumentRow>("SELECT * FROM documents WHERE id = ?", id);
  if (!existing) return null;
  const sets: string[] = [];
  const params: unknown[] = [];
  let touchUpdated = false;

  if (patch.title !== undefined) {
    sets.push("title = ?");
    params.push(patch.title.trim().slice(0, 300) || "Untitled");
    touchUpdated = true;
  }
  if (patch.author !== undefined) {
    sets.push("author = ?");
    params.push(patch.author?.trim().slice(0, 300) || null);
    touchUpdated = true;
  }
  if (patch.voice !== undefined && isValidVoice(patch.voice)) {
    sets.push("voice = ?");
    params.push(patch.voice);
    touchUpdated = true;
  }
  if (patch.stylePrompt !== undefined) {
    sets.push("style_prompt = ?");
    params.push(patch.stylePrompt?.trim().slice(0, 1000) || null);
    touchUpdated = true;
  }
  if (
    patch.speed !== undefined &&
    Number.isFinite(patch.speed)
  ) {
    sets.push("speed = ?");
    params.push(Math.min(4.5, Math.max(0.5, patch.speed)));
  }
  if (patch.folderId !== undefined) {
    if (patch.folderId) {
      const folder = dbGet<{ id: string }>(
        "SELECT id FROM folders WHERE id = ?",
        patch.folderId,
      );
      if (!folder) throw new Error("Folder not found.");
    }
    sets.push("folder_id = ?");
    params.push(patch.folderId || null);
    touchUpdated = true;
  }
  if (patch.tags !== undefined) {
    sets.push("tags = ?");
    params.push(JSON.stringify(patch.tags.filter(Boolean).slice(0, 20)));
    touchUpdated = true;
  }
  if (patch.isArchived !== undefined) {
    sets.push("is_archived = ?");
    params.push(patch.isArchived ? 1 : 0);
    touchUpdated = true;
  }
  // metadata is set at most once: patch.dialogueActing merges into the
  // patch.metadata object when both are provided, else into stored metadata.
  let mergedMetadata: Record<string, unknown> | undefined;
  if (patch.metadata !== undefined) {
    mergedMetadata = { ...((patch.metadata || {}) as Record<string, unknown>) };
  }
  if (patch.dialogueActing !== undefined) {
    if (mergedMetadata === undefined) {
      mergedMetadata = {};
      try {
        if (existing.metadata) {
          mergedMetadata = {
            ...(JSON.parse(existing.metadata) as Record<string, unknown>),
          };
        }
      } catch {
        mergedMetadata = {};
      }
    }
    (mergedMetadata as Record<string, unknown>).dialogueActing =
      patch.dialogueActing;
  }
  if (mergedMetadata !== undefined) {
    sets.push("metadata = ?");
    params.push(JSON.stringify(mergedMetadata));
    touchUpdated = true;
  }
  if (
    patch.progressSentenceIndex !== undefined ||
    patch.progressCharOffset !== undefined
  ) {
    const sIdx = Math.max(
      0,
      Math.min(
        existing.sentence_count - 1,
        patch.progressSentenceIndex ?? existing.progress_sentence_index,
      ),
    );
    sets.push("progress_sentence_index = ?", "progress_char_offset = ?");
    params.push(sIdx, Math.max(0, patch.progressCharOffset ?? 0));
    sets.push("progress_updated_at = ?");
    params.push(nowIso());
  }
  if (touchUpdated) {
    sets.push("updated_at = ?");
    params.push(nowIso());
  }
  if (sets.length === 0) return toSummary(existing);
  params.push(id);
  dbRun(`UPDATE documents SET ${sets.join(", ")} WHERE id = ?`, ...params);
  const updated = dbGet<DocumentRow>("SELECT * FROM documents WHERE id = ?", id);
  return updated ? toSummary(updated) : null;
}

export function updateDocumentMetadata(
  id: string,
  metadataPatch: Partial<AudioNoteMetadata>,
): DocumentSummary | null {
  const existing = dbGet<DocumentRow>("SELECT * FROM documents WHERE id = ?", id);
  if (!existing) return null;
  const current = parseMetadata(existing.metadata) || {};
  const updated = { ...current, ...metadataPatch };
  return updateDocument(id, { metadata: updated });
}

export function deleteDocument(id: string): boolean {
  const r = dbRun("DELETE FROM documents WHERE id = ?", id);
  if (r.changes > 0) {
    recordTombstone("documents", id);
    if (isMultiUserActive()) {
      try {
        removeSharesForDoc(currentUserId(), id);
      } catch {
        // Share cleanup is best-effort.
      }
    }
  }
  return r.changes > 0;
}

/**
 * Remove a document from THIS device only (selective-sync "remove from
 * device"). No tombstone: the peer keeps its copy. Children cascade.
 */
export function deleteDocumentLocal(id: string): boolean {
  return dbRun("DELETE FROM documents WHERE id = ?", id).changes > 0;
}

/** Remove a folder row locally without tombstoning (selective sync). */
export function deleteFolderLocal(id: string): boolean {
  dbRun("UPDATE documents SET folder_id = NULL WHERE folder_id = ?", id);
  return dbRun("DELETE FROM folders WHERE id = ?", id).changes > 0;
}

export function updateSentenceAudio(
  docId: string,
  idx: number,
  hash: string,
  durationMs: number,
): void {
  dbRun(
    "UPDATE sentences SET audio_hash = ?, audio_duration_ms = ? WHERE doc_id = ? AND idx = ?",
    hash,
    durationMs,
    docId,
    idx,
  );
}

export interface PrerenderStatsRow {
  totalSentences: number;
  cachedSentences: number;
  percentCached: number;
  totalDurationMs: number;
  isFullyCached: boolean;
}

/** Offline-readiness stats for a document. Null when the document is missing. */
export function getPrerenderStats(docId: string): PrerenderStatsRow | null {
  const doc = dbGet<{ sentence_count: number }>(
    "SELECT sentence_count FROM documents WHERE id = ?",
    docId,
  );
  if (!doc) return null;
  const row = dbGet<{ cached: number; duration: number }>(
    `SELECT COUNT(CASE WHEN audio_hash IS NOT NULL THEN 1 END) AS cached,
            COALESCE(SUM(audio_duration_ms), 0) AS duration
     FROM sentences WHERE doc_id = ?`,
    docId,
  );
  const total = doc.sentence_count;
  const cached = row?.cached ?? 0;
  return {
    totalSentences: total,
    cachedSentences: cached,
    percentCached:
      total > 0 ? Math.min(100, Math.round((cached / total) * 100)) : 0,
    totalDurationMs: row?.duration ?? 0,
    isFullyCached: total > 0 && cached >= total,
  };
}

export function addBookmark(
  docId: string,
  sentenceIdx: number,
  note?: string | null,
): Bookmark {
  const doc = dbGet<DocumentRow>("SELECT * FROM documents WHERE id = ?", docId);
  if (!doc) throw new Error("Document not found.");
  const idx = Math.max(0, Math.min(doc.sentence_count - 1, sentenceIdx));
  const id = randomUUID();
  const ts = nowIso();
  dbRun(
    "INSERT INTO bookmarks (id, doc_id, sentence_idx, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
    id,
    docId,
    idx,
    note?.trim().slice(0, 500) || null,
    ts,
    ts,
  );
  const sentence = dbGet<{ text: string }>(
    "SELECT text FROM sentences WHERE doc_id = ? AND idx = ?",
    docId,
    idx,
  );
  return {
    id,
    docId,
    sentenceIdx: idx,
    note: note?.trim() || null,
    createdAt: ts,
    sentencePreview: sentence?.text.slice(0, 160),
  };
}

export function listBookmarks(docId: string): Bookmark[] {
  const rows = dbAll<BookmarkRow & { preview: string | null }>(
    `SELECT b.*, (SELECT text FROM sentences s WHERE s.doc_id = b.doc_id AND s.idx = b.sentence_idx) AS preview
     FROM bookmarks b WHERE b.doc_id = ? ORDER BY b.sentence_idx ASC`,
    docId,
  );
  return rows.map((r) =>
    toBookmark(r, r.preview?.slice(0, 160) || undefined),
  );
}

export function deleteBookmark(id: string): boolean {
  const changed = dbRun("DELETE FROM bookmarks WHERE id = ?", id).changes > 0;
  if (changed) recordTombstone("bookmarks", id);
  return changed;
}

export function addHighlight(
  docId: string,
  sentenceIdx: number,
  text: string,
  color?: unknown,
  note?: string | null,
): Highlight {
  const doc = dbGet<DocumentRow>("SELECT * FROM documents WHERE id = ?", docId);
  if (!doc) throw new Error("Document not found.");
  const clean = text.trim().slice(0, 2000);
  if (!clean) throw new Error("Highlight text is empty.");
  const idx = Math.max(0, Math.min(doc.sentence_count - 1, sentenceIdx));
  const id = randomUUID();
  const ts = nowIso();
  const c = normalizeHighlightColor(color);
  dbRun(
    "INSERT INTO highlights (id, doc_id, sentence_idx, text, color, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    id,
    docId,
    idx,
    clean,
    c,
    note?.trim().slice(0, 2000) || null,
    ts,
    ts,
  );
  return {
    id,
    docId,
    sentenceIdx: idx,
    text: clean,
    color: c,
    note: note?.trim() || null,
    createdAt: ts,
  };
}

export function listHighlights(docId: string): Highlight[] {
  return dbAll<HighlightRow>(
    "SELECT * FROM highlights WHERE doc_id = ? ORDER BY sentence_idx ASC, created_at ASC",
    docId,
  ).map(toHighlight);
}

export function deleteHighlight(docId: string, id: string): boolean {
  const changed =
    dbRun("DELETE FROM highlights WHERE id = ? AND doc_id = ?", id, docId).changes > 0;
  if (changed) recordTombstone("highlights", id);
  return changed;
}

export function updateHighlight(
  docId: string,
  id: string,
  patch: { note?: string | null; color?: unknown },
): Highlight | null {
  const existing = dbGet<HighlightRow>(
    "SELECT * FROM highlights WHERE id = ? AND doc_id = ?",
    id,
    docId,
  );
  if (!existing) return null;
  const newColor =
    patch.color !== undefined
      ? normalizeHighlightColor(patch.color)
      : existing.color;
  const newNote =
    patch.note !== undefined
      ? patch.note ? patch.note.trim().slice(0, 2000) : null
      : existing.note;
  dbRun(
    "UPDATE highlights SET color = ?, note = ?, updated_at = ? WHERE id = ? AND doc_id = ?",
    newColor,
    newNote,
    nowIso(),
    id,
    docId,
  );
  return {
    ...toHighlight(existing),
    color: newColor as HighlightColor,
    note: newNote,
  };
}

export function createFolder(name: string, color?: string | null): Folder {
  const clean = name.trim().slice(0, 100);
  if (!clean) throw new Error("Folder name is required.");
  const id = randomUUID();
  const ts = nowIso();
  dbRun("INSERT INTO folders (id, name, color, created_at, updated_at) VALUES (?, ?, ?, ?, ?)", id, clean, color?.trim().slice(0, 32) || null, ts, ts);
  return { id, name: clean, color: color?.trim() || null, createdAt: ts, documentCount: 0 };
}

export function listFolders(): Folder[] {
  const rows = dbAll<FolderRow & { document_count: number }>(
    `SELECT f.*, (SELECT COUNT(*) FROM documents d WHERE d.folder_id = f.id) AS document_count
     FROM folders f ORDER BY f.name COLLATE NOCASE ASC`,
  );
  return rows.map((r) => toFolder(r, r.document_count));
}

export function deleteFolder(id: string): boolean {
  // Unfiling bumps updated_at so the change propagates over sync.
  dbRun("UPDATE documents SET folder_id = NULL, updated_at = ? WHERE folder_id = ?", nowIso(), id);
  const changed = dbRun("DELETE FROM folders WHERE id = ?", id).changes > 0;
  if (changed) recordTombstone("folders", id);
  return changed;
}

export function searchLibraryFullText(
  query: string,
  limit = 40,
): GlobalSearchHit[] {
  const q = query.trim();
  if (!q) return [];
  const cap = Math.max(1, Math.min(200, Math.floor(limit) || 40));
  const like = `%${q.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_")}%`;
  const hits: GlobalSearchHit[] = [];
  const seen = new Set<string>();
  const push = (h: GlobalSearchHit) => {
    const key = `${h.docId}\n${h.sentenceIdx}\n${h.matchType}`;
    if (seen.has(key) || hits.length >= cap) return;
    seen.add(key);
    hits.push(h);
  };

  const docs = dbAll<
    DocumentRow & { first_sentence: string | null }
  >(
    `SELECT d.*, (SELECT s.text FROM sentences s WHERE s.doc_id = d.id ORDER BY s.idx ASC LIMIT 1) AS first_sentence
     FROM documents d WHERE d.title LIKE ? ESCAPE '\\' OR d.author LIKE ? ESCAPE '\\' ORDER BY d.updated_at DESC LIMIT ?`,
    like,
    like,
    cap,
  );
  for (const d of docs) {
    push({
      docId: d.id,
      docTitle: d.title,
      author: d.author,
      sentenceIdx: d.progress_sentence_index || 0,
      snippet: d.first_sentence || d.title,
      matchType: "title",
    });
  }

  if (hits.length < cap) {
    const highlights = dbAll<
      HighlightRow & { doc_title: string; doc_author: string | null }
    >(
      `SELECT h.*, d.title AS doc_title, d.author AS doc_author
       FROM highlights h JOIN documents d ON d.id = h.doc_id
       WHERE h.text LIKE ? ESCAPE '\\' OR h.note LIKE ? ESCAPE '\\'
       ORDER BY h.created_at DESC LIMIT ?`,
      like,
      like,
      cap,
    );
    for (const h of highlights) {
      push({
        docId: h.doc_id,
        docTitle: h.doc_title,
        author: h.doc_author,
        sentenceIdx: h.sentence_idx,
        snippet: h.note ? `${h.text} — ${h.note}` : h.text,
        matchType: "highlight",
        highlightColor: normalizeHighlightColor(h.color),
      });
    }
  }

  if (hits.length < cap) {
    const sentences = dbAll<
      SentenceRow & { doc_title: string; doc_author: string | null }
    >(
      `SELECT s.*, d.title AS doc_title, d.author AS doc_author
       FROM sentences s JOIN documents d ON d.id = s.doc_id
       WHERE s.text LIKE ? ESCAPE '\\' ORDER BY d.updated_at DESC LIMIT ?`,
      like,
      cap,
    );
    for (const s of sentences) {
      push({
        docId: s.doc_id,
        docTitle: s.doc_title,
        author: s.doc_author,
        sentenceIdx: s.idx,
        snippet: s.text,
        matchType: "sentence",
      });
    }
  }

  return hits;
}

export { DEFAULT_VOICE };

export interface ExportData {
  version: 1;
  exportedAt: string;
  documents: DocumentDetail[];
  folders?: Folder[];
}

export function exportAllData(): ExportData {
  const docs = dbAll<DocumentRow>("SELECT * FROM documents ORDER BY created_at ASC");
  const details: DocumentDetail[] = [];
  for (const d of docs) {
    const detail = getDocumentDetail(d.id);
    if (detail) details.push(detail);
  }
  return { version: 1, exportedAt: nowIso(), documents: details, folders: listFolders() };
}

export function importAllData(data: ExportData): { imported: number; skipped: number } {
  if (!data || data.version !== 1 || !Array.isArray(data.documents)) {
    throw new Error("Invalid import file.");
  }
  let imported = 0;
  let skipped = 0;
  if (Array.isArray(data.folders)) {
    const fstmt = getDb().prepare(
      "INSERT OR IGNORE INTO folders (id, name, color, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
    );
    for (const f of data.folders) {
      if (f && typeof f.id === "string" && typeof f.name === "string") {
        const ts = f.createdAt || nowIso();
        fstmt.run(f.id, f.name.slice(0, 100), f.color || null, ts, ts);
      }
    }
  }
  for (const doc of data.documents) {
    if (!doc || typeof doc.id !== "string" || !Array.isArray(doc.sentences)) {
      skipped += 1;
      continue;
    }
    const exists = dbGet<{ id: string }>(
      "SELECT id FROM documents WHERE id = ?",
      doc.id,
    );
    if (exists) {
      skipped += 1;
      continue;
    }
    const ts = nowIso();
    const fullText = doc.sentences.map((s) => s.text).join(" ");
    // Strip originalAudioPath from imported audioNotes metadata so untrusted JSON
    // cannot point to arbitrary files on disk.
    const sanitizedMeta: Record<string, unknown> = {};
    if (doc.audioNotes && typeof doc.audioNotes === "object") {
      const { originalAudioPath: _stripped, ...rest } = doc.audioNotes;
      void _stripped;
      Object.assign(sanitizedMeta, rest);
    }
    if (doc.dialogueActing && typeof doc.dialogueActing === "object") {
      sanitizedMeta.dialogueActing = doc.dialogueActing;
    }
    dbRun(
      `INSERT INTO documents (id, title, author, source_type, source_url, full_text, total_chars, word_count, sentence_count, voice, style_prompt, speed, folder_id, tags, progress_sentence_index, progress_char_offset, progress_updated_at, is_archived, created_at, updated_at, metadata)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      doc.id,
      String(doc.title || "Untitled").slice(0, 300),
      doc.author || null,
      doc.sourceType || "paste",
      doc.sourceUrl || null,
      fullText,
      fullText.length,
      doc.wordCount || 0,
      doc.sentences.length,
      isValidVoice(doc.voice) ? doc.voice : DEFAULT_VOICE,
      doc.stylePrompt || null,
      doc.speed || 1,
      doc.folderId || null,
      JSON.stringify(Array.isArray(doc.tags) ? doc.tags : []),
      doc.progressSentenceIndex || 0,
      doc.progressCharOffset || 0,
      doc.progressUpdatedAt || null,
      doc.isArchived ? 1 : 0,
      doc.createdAt || ts,
      doc.updatedAt || ts,
      JSON.stringify(sanitizedMeta),
    );
    const stmt = getDb().prepare(
      "INSERT INTO sentences (doc_id, idx, text, char_start, char_end, audio_hash, audio_duration_ms) VALUES (?, ?, ?, ?, ?, ?, ?)",
    );
    doc.sentences.forEach((s, i) => {
      stmt.run(doc.id, i, s.text, s.charStart ?? 0, s.charEnd ?? 0, s.audioHash || null, s.audioDurationMs || null);
    });
    if (Array.isArray(doc.bookmarks)) {
      const bstmt = getDb().prepare(
        "INSERT INTO bookmarks (id, doc_id, sentence_idx, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      );
      for (const b of doc.bookmarks) {
        if (b && typeof b.id === "string") {
          const bts = b.createdAt || ts;
          bstmt.run(b.id, doc.id, b.sentenceIdx || 0, b.note || null, bts, bts);
        }
      }
    }
    if (Array.isArray(doc.highlights)) {
      const hstmt = getDb().prepare(
        "INSERT OR IGNORE INTO highlights (id, doc_id, sentence_idx, text, color, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      );
      for (const h of doc.highlights) {
        if (h && typeof h.id === "string" && typeof h.text === "string") {
          const hts = h.createdAt || ts;
          hstmt.run(h.id, doc.id, h.sentenceIdx || 0, h.text, normalizeHighlightColor(h.color), h.note || null, hts, hts);
        }
      }
    }
    imported += 1;
  }
  return { imported, skipped };
}
