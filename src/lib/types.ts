// Shared TypeScript types for VoxShelf (used by both server and client code).

export type SourceType =
  | "paste"
  | "file-txt"
  | "file-md"
  | "file-pdf"
  | "file-docx"
  | "file-epub"
  | "file-image"
  | "camera"
  | "url-article"
  | "url-gdocs"
  | "audio-recording"
  | "voice-note";

export type AudioNoteMode = "transcript-only" | "notes" | "meeting" | "lecture";

export interface AudioNoteMetadata {
  originalAudioUrl?: string | null;
  originalAudioPath?: string | null;
  originalFilename?: string | null;
  mimeType?: string | null;
  durationMs?: number | null;
  mode?: AudioNoteMode;
  summary?: string | null;
  notes?: string | null;
  actionItems?: string[] | null;
  keyPoints?: string[] | null;
  recordedLive?: boolean;
}

export interface AudioTranscribeAndNoteResult {
  title: string;
  transcript: string;
  summary?: string | null;
  notes?: string | null;
  actionItems?: string[];
  keyPoints?: string[];
}

export interface Sentence {
  idx: number;
  text: string;
  charStart: number;
  charEnd: number;
  audioHash: string | null;
  audioDurationMs: number | null;
  /** True when the sentence was preceded by a newline in the source text. */
  isParagraphStart?: boolean;
}

export interface Bookmark {
  id: string;
  docId: string;
  sentenceIdx: number;
  note: string | null;
  createdAt: string;
  sentencePreview?: string;
}

export type HighlightColor = "yellow" | "blue" | "green" | "purple" | "pink";

export interface Highlight {
  id: string;
  docId: string;
  sentenceIdx: number;
  text: string;
  color: HighlightColor;
  note: string | null;
  createdAt: string;
}

export interface Folder {
  id: string;
  name: string;
  color: string | null;
  createdAt: string;
  documentCount?: number;
}

export interface DocumentSummary {
  id: string;
  title: string;
  author: string | null;
  sourceType: SourceType;
  sourceUrl: string | null;
  totalChars: number;
  wordCount: number;
  sentenceCount: number;
  /** 0-100 share of sentences with cached audio (present on list responses). */
  prerenderPct?: number;
  voice: string;
  speed: number;
  folderId: string | null;
  tags: string[];
  progressSentenceIndex: number;
  progressCharOffset: number;
  progressUpdatedAt: string | null;
  isArchived: boolean;
  createdAt: string;
  updatedAt: string;
  originalAudioUrl?: string | null;
  audioNotes?: AudioNoteMetadata | null;
  dialogueActing?: DialogueAnalysisResult | null;
}

export interface CharacterVoiceAssignment {
  character: string;
  voice: string;
  gender?: "male" | "female" | "neutral";
}

export interface SentenceDialogueTag {
  sentenceIdx: number;
  character: string;
  voice: string;
  isDialogue: boolean;
}

export interface DialogueAnalysisResult {
  characters: CharacterVoiceAssignment[];
  tags: SentenceDialogueTag[];
  enabled?: boolean;
}

export interface DocumentDetail extends DocumentSummary {
  stylePrompt: string | null;
  sentences: Sentence[];
  bookmarks: Bookmark[];
  highlights: Highlight[];
  dialogueActing?: DialogueAnalysisResult | null;
}

export interface VoiceInfo {
  name: string;
  description: string;
  id?: string;
  source?: "gemini" | "local" | "device";
  gender?: "male" | "female" | "neutral";
  engine?: string;
  free?: boolean;
  lang?: string;
}

export interface ModelInfo {
  id: string;
  name: string;
  description?: string;
  isRecommended?: boolean;
  category: "tts" | "text" | "vision" | "live" | "transcribe";
  speed?: "fast" | "standard";
  provider?: "gemini" | "ollama" | "local-openai" | "builtin" | "local-tts";
  free?: boolean;
}

export interface ModelsResponse {
  ttsModels: ModelInfo[];
  textModels: ModelInfo[];
  liveModels?: ModelInfo[];
  /** True when the lists came from a live `ai.models.list()` call. */
  live: boolean;
  /** Present when live discovery failed and curated defaults were returned. */
  error?: string;
  localStatus?: {
    ollamaOnline: boolean;
    ollamaUrl: string;
    localLlmOnline: boolean;
    localLlmUrl: string;
    localTtsEngine: string | null;
    localTtsUrl: string;
  };
}

export interface TtsRequest {
  text: string;
  voice?: string;
  stylePrompt?: string;
  /** Optional per-request API key override (falls back to server settings/env). */
  key?: string;
}

export interface TtsResponse {
  hash: string;
  url: string;
  durationMs: number;
  chars: number;
  chunks: number;
  cached: boolean;
  voice: string;
  engine?: string;
  free?: boolean;
}

export interface ExtractResult {
  title: string;
  author: string | null;
  text: string;
  wordCount: number;
  sentenceCount: number;
  sourceType: SourceType;
  sourceUrl: string | null;
  pages?: number;
}

export interface OcrResult {
  text: string;
  engine: "ai-vision" | "tesseract";
  confidence: number | null;
}

export interface PublicSettings {
  hasApiKey: boolean;
  serverKeyConfigured: boolean;
  defaultVoice: string;
  defaultSpeed: number;
  ttsModel: string;
  textModel: string;
  ollamaUrl: string;
  localLlmUrl: string;
  localTtsUrl: string;
  personalKeyConfigured?: boolean;
  canUseServerGeminiKey?: boolean;
  canEditLocalServers?: boolean;
  isAdmin?: boolean;
  multiUser?: boolean;
  sharedAudioCache?: boolean;
}

export interface CacheStats {
  entries: number;
  bytes: number;
  files: number;
  audioDir: string;
  /** Unique characters currently cached (one synthesis each). */
  chars: number;
  /** Total characters served from cache, including repeat plays. */
  servedChars: number;
  /** Estimated USD spent on the first synthesis of each clip. */
  estimatedCostUsd: number;
  /** Estimated USD saved by cache hits (repeat plays that skipped the API). */
  estimatedSavedUsd: number;
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface QuizQuestion {
  question: string;
  options: string[];
  answerIndex: number;
  explanation: string;
}

export interface Flashcard {
  front: string;
  back: string;
}

export interface QuizResult {
  questions: QuizQuestion[];
  flashcards: Flashcard[];
}

export type PodcastSpeaker = "Alex" | "Sam";

export interface PodcastLine {
  speaker: PodcastSpeaker;
  voice: "Kore" | "Puck";
  text: string;
}

export interface PodcastEpisode {
  id: string;
  docId: string;
  title: string;
  lines: PodcastLine[];
  audioHash: string | null;
  audioUrl: string | null;
  durationMs: number;
  transcriptDocId: string | null;
  createdAt: string;
}

export interface PrerenderStats {
  totalSentences: number;
  cachedSentences: number;
  percentCached: number;
  totalDurationMs: number;
  isFullyCached: boolean;
}

export interface PrerenderOptions {
  startIndex?: number;
  count?: number;
  voice?: string;
  stylePrompt?: string;
  concurrency?: number;
}

export interface PrerenderStartEvent {
  type: "start";
  total: number;
  startIndex: number;
  voice: string;
}

export interface PrerenderProgressEvent {
  type: "progress";
  sentenceIdx: number;
  completed: number;
  total: number;
  cached: boolean;
  durationMs: number;
  textPreview: string;
}

export interface PrerenderErrorEvent {
  type: "error";
  sentenceIdx: number;
  completed: number;
  total: number;
  message: string;
  textPreview: string;
}

export interface PrerenderCompleteEvent {
  type: "complete";
  total: number;
  synthesized: number;
  cached: number;
  failed: number;
  totalDurationMs: number;
}

export type PrerenderEvent =
  | PrerenderStartEvent
  | PrerenderProgressEvent
  | PrerenderErrorEvent
  | PrerenderCompleteEvent;

/** Playback pacing: breath pauses inserted between spoken sentences. */
export interface PlaybackPacingSettings {
  /** Silence between sentences inside one paragraph (0-1000ms). Default 0. */
  sentencePauseMs?: number;
  /** Silence when the next sentence starts a new paragraph (0-2000ms). Default 200. */
  paragraphPauseMs?: number;
}

export const DEFAULT_SENTENCE_PAUSE_MS = 0;
export const DEFAULT_PARAGRAPH_PAUSE_MS = 200;
export const MAX_SENTENCE_PAUSE_MS = 1000;
export const MAX_PARAGRAPH_PAUSE_MS = 2000;

export function clampSentencePauseMs(v: number): number {
  if (!Number.isFinite(v)) return DEFAULT_SENTENCE_PAUSE_MS;
  return Math.min(MAX_SENTENCE_PAUSE_MS, Math.max(0, Math.round(v)));
}

export function clampParagraphPauseMs(v: number): number {
  if (!Number.isFinite(v)) return DEFAULT_PARAGRAPH_PAUSE_MS;
  return Math.min(MAX_PARAGRAPH_PAUSE_MS, Math.max(0, Math.round(v)));
}

/**
 * True when `next` starts a new paragraph, as recorded at split time by
 * splitSentences (a newline preceded the sentence in the source text).
 */
export function startsNewParagraph(
  prev: Sentence | undefined,
  next: Sentence | undefined,
): boolean {
  if (!prev || !next) return false;
  return next.isParagraphStart ?? false;
}

export type ReaderFont = "sans" | "serif" | "mono" | "dyslexic";

export type ReaderPageWidth = "narrow" | "comfortable" | "wide";

export interface ReaderPrefs {
  font: ReaderFont;
  fontSize: number;
  lineHeight: number;
  rulerMode: boolean;
  bionicReading: boolean;
  focusMask: boolean;
  pageWidth: ReaderPageWidth;
}

export interface PronunciationRule {
  id: string;
  word: string;
  replacement: string;
  caseSensitive: boolean;
  createdAt: string;
}

export interface DailyStat {
  /** YYYY-MM-DD (UTC day bucket). */
  date: string;
  minutes: number;
}

export interface ReadingStats {
  totalSeconds: number;
  totalMinutes: number;
  totalWords: number;
  currentStreak: number;
  last7: DailyStat[];
  /** Hours saved by listening above 1.0x speed. */
  hoursSaved: number;
}

export interface ReadingSessionInput {
  docId: string;
  durationSeconds: number;
  wordsRead: number;
  speed: number;
}

export interface SyncSummaryDto {
  ok: boolean;
  at: string;
  pushed: number;
  pulled: number;
  conflicts: number;
  rejected: number;
  skippedOrphans: number;
  error?: string;
  serverTime?: string;
  skewMs?: number;
}

export interface SyncStatusDto {
  enabled: boolean;
  serverUrl: string;
  mode: "full" | "selective";
  selection: { docs: string[]; folders: string[] };
  lastSyncAt: string | null;
  lastResult: SyncSummaryDto | null;
  pendingLocal: number;
  schedulerOn: boolean;
  /** True when a sync peer API key is stored (the key itself never leaves the server). */
  syncKeySet: boolean;
}

export interface RemoteLibraryDoc {
  id: string;
  title: string;
  author: string | null;
  folderId: string | null;
  wordCount: number;
  sentenceCount: number;
  updatedAt: string;
}

export interface RemoteLibraryFolder {
  id: string;
  name: string;
  color: string | null;
  documentCount: number;
  updatedAt: string;
}

export interface RemoteLibraryDto {
  folders: RemoteLibraryFolder[];
  documents: RemoteLibraryDoc[];
}

export interface SyncDownloadResult {
  downloaded: string[];
  missing: string[];
  rejected: number;
  foldersAdded: string[];
}

export interface SyncRemoveResult {
  removed: string[];
  removedFolders: string[];
}

export type UserRole = "admin" | "user";
export type UserAuthSource = "local" | "proxy";
export type AuthMode = "open" | "api-key" | "multi-user";

export interface PublicUser {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  authSource: UserAuthSource;
  disabled: boolean;
  allowServerGeminiKey: boolean;
  quotaBytes?: number | null;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface AdminUserSummary extends PublicUser {
  docCount: number;
  storageBytes?: number;
  storageRoot: "legacy" | "users";
}

export interface InviteSummary {
  id: string;
  codePrefix: string;
  role: UserRole;
  maxUses: number;
  uses: number;
  expiresAt: string | null;
  revokedAt: string | null;
  createdBy: string;
  createdAt: string;
}

export interface SharedDocumentSummary {
  id: string;
  docId: string;
  ownerId: string;
  ownerUsername: string;
  ownerDisplayName: string;
  title: string;
  author: string | null;
  wordCount: number;
  sentenceCount: number;
  sharedWithUserId: string;
  createdAt: string;
}

export interface SharedWithTarget {
  id: string;
  sharedWithUserId: string;
  sharedWithUsername: string;
  sharedWithDisplayName: string;
  createdAt: string;
}

export interface ApiTokenSummary {
  id: string;
  label: string;
  tokenPrefix: string;
  scopes: ("sync" | "api")[];
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export type AuthStatus =
  | {
      mode: "open";
      locked: false;
      authed: true;
      user: null;
      canEnableMultiUser: true;
    }
  | {
      mode: "api-key";
      locked: true;
      authed: boolean;
      user: null;
      canEnableMultiUser: boolean;
    }
  | {
      mode: "multi-user";
      state: "setup-required";
      locked: true;
      authed: false;
      user: null;
    }
  | {
      mode: "multi-user";
      state: "unauthenticated";
      locked: true;
      authed: false;
      user: null;
      registrationOpen: boolean;
      proxyOnly: boolean;
    }
  | {
      mode: "multi-user";
      state: "authenticated";
      locked: true;
      authed: true;
      user: PublicUser;
      via: "session" | "proxy-header";
      registrationOpen: boolean;
    };

export interface Feed {
  id: string;
  title: string;
  url: string;
  siteUrl?: string | null;
  description?: string | null;
  unreadCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface FeedItem {
  id: string;
  feedId: string;
  feedTitle?: string;
  guid?: string | null;
  title: string;
  url: string;
  author?: string | null;
  summary?: string | null;
  publishedAt?: string | null;
  isRead: boolean;
  docId?: string | null;
  createdAt: string;
}

export interface QueueItem {
  docId: string;
  title: string;
  author: string | null;
  sentenceCount: number;
  addedAt: string;
}

export interface PlaybackQueueState {
  items: QueueItem[];
  autoAdvance: boolean;
}

export interface GlobalSearchHit {
  docId: string;
  docTitle: string;
  author: string | null;
  sentenceIdx: number;
  snippet: string;
  matchType: "title" | "sentence" | "highlight";
  highlightColor?: HighlightColor;
}

export type AmbientPreset = "off" | "brown" | "pink" | "rain" | "warm-drone";

export interface AmbientState {
  preset: AmbientPreset;
  volume: number;
  syncWithPlayback: boolean;
}

export type TranslationLanguage =
  | "Spanish"
  | "French"
  | "German"
  | "Japanese"
  | "Mandarin Chinese"
  | "Portuguese"
  | "Italian"
  | "Korean"
  | "Arabic"
  | "Hindi";

export interface DocumentTranslation {
  docId: string;
  language: TranslationLanguage;
  sentences: Record<number, string>;
  updatedAt: string;
}

export type AudiobookExportFormat = "chapter-zip" | "wav" | "m4b";
