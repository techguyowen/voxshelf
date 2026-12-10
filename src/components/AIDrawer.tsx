"use client";

import {
  Bookmark as BookmarkIcon,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Edit2,
  FileDown,
  FileText,
  Highlighter,
  ListTodo,
  Loader2,
  Mic,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  Trash2,
  Volume2,
  X,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ApiError,
  api,
  buildAnkiTsv,
  buildObsidianHighlightsMarkdown,
  downloadTextFile,
  safeFilename,
} from "@/lib/client";
import { useFocusTrap } from "@/lib/focusTrap";
import { buildMasterStudyGuideMarkdown } from "@/lib/studyGuide";
import { useToast } from "./Toast";
import type {
  Bookmark,
  ChatMessage,
  DocumentDetail,
  Highlight,
  HighlightColor,
  PodcastEpisode,
  QuizResult,
} from "@/lib/types";
import { formatDuration } from "@/lib/text";

export type DrawerTab = "notes" | "summary" | "explain" | "chat" | "quiz" | "cards" | "podcast" | "bookmarks" | "highlights";

const HIGHLIGHT_BADGE: Record<string, string> = {
  yellow: "bg-yellow-300 dark:bg-yellow-500",
  blue: "bg-sky-400 dark:bg-sky-500",
  green: "bg-emerald-400 dark:bg-emerald-500",
  purple: "bg-violet-400 dark:bg-violet-500",
  pink: "bg-rose-400 dark:bg-rose-500",
};

export interface TextSelection {
  text: string;
  context: string;
}

const SUGGESTED_QUESTIONS = [
  "What is the key takeaway?",
  "Explain this in simple terms",
  "List main arguments",
];

type ActiveEngineLabel = "Offline NLP" | "Ollama" | "Local LLM" | "Gemini";

async function postJsonWithSignal<T>(
  url: string,
  body: unknown,
  signal: AbortSignal,
): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) {
    let message = `Request failed (HTTP ${res.status})`;
    try {
      const parsed = (await res.json()) as { error?: string };
      if (parsed?.error) message = parsed.error;
    } catch {
      // keep default
    }
    throw new ApiError(message, res.status);
  }
  return (await res.json()) as T;
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === "AbortError";
}

export function AIDrawer({
  open,
  onClose,
  doc,
  currentIdx,
  selection,
  bookmarks,
  onJump,
  onAddBookmark,
  onDeleteBookmark,
  highlights,
  onDeleteHighlight,
  onUpdateHighlight,
  initialTab,
}: {
  open: boolean;
  onClose: () => void;
  doc: DocumentDetail;
  currentIdx: number;
  selection: TextSelection | null;
  bookmarks: Bookmark[];
  onJump: (idx: number) => void;
  onAddBookmark: (note: string) => void;
  onDeleteBookmark: (id: string) => void;
  highlights: Highlight[];
  onDeleteHighlight: (id: string) => void;
  onUpdateHighlight?: (id: string, patch: { note?: string | null; color?: HighlightColor }) => void;
  initialTab?: DrawerTab;
}) {
  const [tab, setTab] = useState<DrawerTab>(initialTab || (doc.audioNotes ? "notes" : "summary"));
  const [summary, setSummary] = useState("");
  const [summaryLen, setSummaryLen] = useState<"short" | "detailed">("short");
  const [summaryBusy, setSummaryBusy] = useState(false);
  const [explanation, setExplanation] = useState("");
  const [explainBusy, setExplainBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState("");

  // Notes state
  const [checkedActions, setCheckedActions] = useState<Record<number, boolean>>({});
  const [generatedNotes, setGeneratedNotes] = useState<{
    summary?: string | null;
    notes?: string | null;
    keyPoints?: string[] | null;
    actionItems?: string[] | null;
  } | null>(null);
  const [notesBusy, setNotesBusy] = useState(false);
  const [engineLabel, setEngineLabel] = useState<ActiveEngineLabel>("Offline NLP");
  const [failedQuestion, setFailedQuestion] = useState<string | null>(null);

  const drawerRef = useRef<HTMLElement | null>(null);
  const tabRefs = useRef<Partial<Record<DrawerTab, HTMLButtonElement | null>>>({});
  const notesAbortRef = useRef<AbortController | null>(null);
  const summaryAbortRef = useRef<AbortController | null>(null);
  const explainAbortRef = useRef<AbortController | null>(null);
  const chatAbortRef = useRef<AbortController | null>(null);
  const quizAbortRef = useRef<AbortController | null>(null);
  const podcastAbortRef = useRef<AbortController | null>(null);

  useFocusTrap(open, drawerRef);

  const abortAllPending = useCallback(() => {
    notesAbortRef.current?.abort();
    summaryAbortRef.current?.abort();
    explainAbortRef.current?.abort();
    chatAbortRef.current?.abort();
    quizAbortRef.current?.abort();
    podcastAbortRef.current?.abort();
  }, []);

  useEffect(() => {
    if (!open) return;
    let active = true;
    api
      .settings()
      .then((s) => {
        if (!active) return;
        const m = s.textModel || "";
        if (m.startsWith("ollama:")) setEngineLabel("Ollama");
        else if (m.startsWith("local:")) setEngineLabel("Local LLM");
        else if (m.startsWith("builtin:")) setEngineLabel("Offline NLP");
        else if (s.hasApiKey) setEngineLabel("Gemini");
        else setEngineLabel("Offline NLP");
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [open]);

  const effectiveNotes = doc.audioNotes || generatedNotes;

  async function generateNotes() {
    notesAbortRef.current?.abort();
    const ctrl = new AbortController();
    notesAbortRef.current = ctrl;
    setNotesBusy(true);
    setError(null);
    try {
      const summaryText = await postJsonWithSignal<{ summary: string }>(
        "/api/ai/summary",
        { documentId: doc.id, length: "detailed" },
        ctrl.signal,
      );
      const prompt =
        "Extract 4-6 concise key takeaways and 3-5 concrete action items or practical takeaways from this document. " +
        "Format as Markdown with headings '### Key Points' and '### Action Items' followed by bullet lists.";
      const chatRes = await postJsonWithSignal<{ answer: string }>(
        "/api/ai/chat",
        { documentId: doc.id, userQuestion: prompt },
        ctrl.signal,
      );

      const lines = chatRes.answer.split("\n");
      const keyPoints: string[] = [];
      const actionItems: string[] = [];
      let currentSection: "keys" | "actions" | "none" = "none";

      for (const line of lines) {
        const trimmed = line.trim();
        if (/key\s*points/i.test(trimmed)) {
          currentSection = "keys";
          continue;
        } else if (/action\s*items|next\s*steps|tasks/i.test(trimmed)) {
          currentSection = "actions";
          continue;
        }
        if (/^[-*•\d.]+\s+/.test(trimmed)) {
          const item = trimmed.replace(/^[-*•\d.]+\s+/, "").trim();
          if (item) {
            if (currentSection === "actions") actionItems.push(item);
            else keyPoints.push(item);
          }
        }
      }

      setGeneratedNotes({
        summary: summaryText.summary,
        notes: chatRes.answer,
        keyPoints: keyPoints.length > 0 ? keyPoints : [
          "Core arguments and insights from the document",
          "Synthesized key ideas from document analysis",
        ],
        actionItems: actionItems.length > 0 ? actionItems : [
          "Review summary and core ideas",
          "Apply takeaways to study or work",
        ],
      });
    } catch (e) {
      if (isAbortError(e)) return;
      setError(e instanceof Error ? e.message : "Failed to generate notes.");
    } finally {
      setNotesBusy(false);
    }
  }

  function copyNotes() {
    if (!effectiveNotes) return;
    const parts: string[] = [`# ${doc.title} - Notes\n`];
    if (effectiveNotes.summary) {
      parts.push(`## Summary\n${effectiveNotes.summary}\n`);
    }
    if (effectiveNotes.keyPoints && effectiveNotes.keyPoints.length > 0) {
      parts.push(`## Key Points\n` + effectiveNotes.keyPoints.map((p) => `- ${p}`).join("\n") + "\n");
    }
    if (effectiveNotes.actionItems && effectiveNotes.actionItems.length > 0) {
      parts.push(`## Action Items\n` + effectiveNotes.actionItems.map((a, i) => `- [${checkedActions[i] ? "x" : " "}] ${a}`).join("\n") + "\n");
    }
    if (effectiveNotes.notes) {
      parts.push(`## Detailed Notes\n${effectiveNotes.notes}\n`);
    }
    navigator.clipboard.writeText(parts.join("\n"));
    toast.success("Notes copied to clipboard!");
  }

  function exportNotes() {
    if (!effectiveNotes) return;
    const parts: string[] = [`# ${doc.title} - Notes\n`];
    if (effectiveNotes.summary) {
      parts.push(`## Summary\n${effectiveNotes.summary}\n`);
    }
    if (effectiveNotes.keyPoints && effectiveNotes.keyPoints.length > 0) {
      parts.push(`## Key Points\n` + effectiveNotes.keyPoints.map((p) => `- ${p}`).join("\n") + "\n");
    }
    if (effectiveNotes.actionItems && effectiveNotes.actionItems.length > 0) {
      parts.push(`## Action Items\n` + effectiveNotes.actionItems.map((a, i) => `- [${checkedActions[i] ? "x" : " "}] ${a}`).join("\n") + "\n");
    }
    if (effectiveNotes.notes) {
      parts.push(`## Detailed Notes\n${effectiveNotes.notes}\n`);
    }
    downloadTextFile(safeFilename(`${doc.title}_notes`, "md"), parts.join("\n"), "text/markdown");
    toast.success("Exported notes to file!");
  }

  // Chat state
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [chatInput, setChatInput] = useState("");
  const [chatBusy, setChatBusy] = useState(false);
  const [listeningIdx, setListeningIdx] = useState<number | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);

  // Quiz / flashcards state
  const [quiz, setQuiz] = useState<QuizResult | null>(null);
  const [quizBusy, setQuizBusy] = useState(false);
  const [answers, setAnswers] = useState<Record<number, number>>({});
  const [cardIdx, setCardIdx] = useState(0);
  const [cardFlipped, setCardFlipped] = useState(false);

  // Podcast state
  const [episodes, setEpisodes] = useState<PodcastEpisode[]>([]);
  const [podcastBusy, setPodcastBusy] = useState(false);
  const [podcastLoaded, setPodcastLoaded] = useState(false);
  const [saveTranscript, setSaveTranscript] = useState(false);
  const [activeEpisode, setActiveEpisode] = useState<PodcastEpisode | null>(null);

  // Highlight audio-clip downloads
  const [clipBusy, setClipBusy] = useState<string | null>(null);

  // Bottom-sheet drag-to-close (mobile).
  const dragStartY = useRef<number | null>(null);
  const [dragY, setDragY] = useState(0);
  const onSheetTouchStart = (e: React.TouchEvent) => {
    if (!window.matchMedia("(max-width: 639px)").matches) return;
    const t = e.touches[0];
    dragStartY.current = t ? t.clientY : null;
  };
  const onSheetTouchMove = (e: React.TouchEvent) => {
    if (dragStartY.current === null) return;
    const t = e.touches[0];
    if (!t) return;
    const dy = t.clientY - dragStartY.current;
    setDragY(dy > 0 ? dy : 0);
  };
  const onSheetTouchEnd = () => {
    if (dragStartY.current === null) return;
    const shouldClose = dragY > 90;
    dragStartY.current = null;
    setDragY(0);
    if (shouldClose) onClose();
  };

  // Highlight copy & edit state
  const toast = useToast();
  const [copiedAll, setCopiedAll] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [editingHlId, setEditingHlId] = useState<string | null>(null);
  const [editingNoteText, setEditingNoteText] = useState("");

  function getHighlightContext(h: Highlight) {
    const total = doc.sentenceCount || doc.sentences.length || 1;
    const pct = Math.round(((h.sentenceIdx + 1) / total) * 100);
    const prev = doc.sentences[h.sentenceIdx - 1]?.text;
    const curr = doc.sentences[h.sentenceIdx]?.text;
    const next = doc.sentences[h.sentenceIdx + 1]?.text;
    const surrounding = [prev, curr, next].filter(Boolean).join(" ");
    return {
      sentenceNum: h.sentenceIdx + 1,
      total,
      pct,
      surrounding,
    };
  }

  function formatSingleHighlightWithContext(h: Highlight) {
    const { sentenceNum, total, pct, surrounding } = getHighlightContext(h);
    const lines = [
      `### Sentence ${sentenceNum} of ${total} (${pct}%) • [${h.color.toUpperCase()}]`,
      ``,
      `> "${h.text}"`,
      ``,
    ];
    if (surrounding && surrounding !== h.text) {
      lines.push(`**Surrounding Context:**`, `> *${surrounding}*`, ``);
    }
    if (h.note) {
      lines.push(`💬 **Note:** ${h.note}`, ``);
    }
    lines.push(`*From: "${doc.title}" • Added: ${new Date(h.createdAt).toLocaleString()}*`);
    return lines.join("\n");
  }

  async function copyAllNotesWithContext() {
    const sorted = [...highlights].sort((a, b) => a.sentenceIdx - b.sentenceIdx);
    const total = doc.sentenceCount || doc.sentences.length || 1;
    const header = [
      `# Notes & Highlights: ${doc.title}`,
      doc.author ? `**Author:** ${doc.author}` : null,
      doc.sourceUrl ? `**Source:** ${doc.sourceUrl}` : null,
      `**Total Highlights:** ${highlights.length} | **Bookmarks:** ${bookmarks.length}`,
      `*Exported from VoxShelf on ${new Date().toLocaleString()}*`,
      ``,
      `---`,
      ``,
    ].filter(Boolean);

    const hlBlocks = sorted.map((h, i) => {
      const { sentenceNum, pct, surrounding } = getHighlightContext(h);
      const part = [
        `### ${i + 1}. Sentence ${sentenceNum} of ${total} (${pct}%) • [${h.color.toUpperCase()}]`,
        ``,
        `> "${h.text}"`,
        ``,
      ];
      if (surrounding && surrounding !== h.text) {
        part.push(`**Surrounding Context:**`, `> *${surrounding}*`, ``);
      }
      if (h.note) {
        part.push(`💬 **Note:** ${h.note}`, ``);
      }
      return part.join("\n");
    });

    const content = [...header, hlBlocks.join("\n\n---\n\n")].join("\n");
    try {
      await navigator.clipboard.writeText(content);
      setCopiedAll(true);
      toast.success("Copied all notes with context.");
      setTimeout(() => setCopiedAll(false), 2200);
    } catch {
      setError("Failed to copy to clipboard.");
      toast.error("Failed to copy to clipboard.");
    }
  }

  async function copySingleHighlight(h: Highlight) {
    const text = formatSingleHighlightWithContext(h);
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(h.id);
      toast.success("Copied with context.");
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      setError("Failed to copy to clipboard.");
      toast.error("Failed to copy to clipboard.");
    }
  }

  function startEditHighlight(h: Highlight) {
    setEditingHlId(h.id);
    setEditingNoteText(h.note || "");
  }

  async function saveEditHighlight(id: string) {
    const note = editingNoteText.trim() || null;
    try {
      if (onUpdateHighlight) {
        onUpdateHighlight(id, { note });
      } else {
        await api.updateHighlight(doc.id, id, { note });
      }
      setEditingHlId(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to update note.");
    }
  }

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (open && initialTab) setTab(initialTab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    abortAllPending();
    setSummary("");
    setExplanation("");
    setError(null);
    setMessages([]);
    setFailedQuestion(null);
    setGeneratedNotes(null);
    setCheckedActions({});
    setQuiz(null);
    setAnswers({});
    setCardIdx(0);
    setCardFlipped(false);
    setEpisodes([]);
    setPodcastLoaded(false);
    setActiveEpisode(null);
    audioRef.current?.pause();
    setListeningIdx(null);
  }, [doc.id, abortAllPending]);

  useEffect(() => {
    if (!open) return;
    tabRefs.current[tab]?.scrollIntoView({
      behavior: "smooth",
      inline: "nearest",
      block: "nearest",
    });
  }, [tab, open]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, tab]);

  useEffect(() => {
    return () => {
      abortAllPending();
      audioRef.current?.pause();
      audioRef.current = null;
    };
  }, [abortAllPending]);

  // When the user selects new text while the drawer is open, switch to Explain.
  useEffect(() => {
    if (open && selection) setTab("explain");
  }, [open, selection]);

  // Lazy-load saved podcast episodes when the tab opens.
  useEffect(() => {
    if (tab !== "podcast" || podcastLoaded) return;
    api
      .listPodcasts(doc.id)
      .then((out) => {
        setEpisodes(out.podcasts);
        setPodcastLoaded(true);
      })
      .catch(() => {
        // Non-fatal; user can still generate.
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, doc.id]);

  async function generateSummary() {
    summaryAbortRef.current?.abort();
    const ctrl = new AbortController();
    summaryAbortRef.current = ctrl;
    setSummaryBusy(true);
    setError(null);
    try {
      const out = await postJsonWithSignal<{ summary: string }>(
        "/api/ai/summary",
        { documentId: doc.id, length: summaryLen },
        ctrl.signal,
      );
      setSummary(out.summary);
    } catch (e) {
      if (isAbortError(e)) return;
      setError(e instanceof Error ? e.message : "Summary failed.");
    } finally {
      setSummaryBusy(false);
    }
  }

  async function explain() {
    if (!selection) return;
    explainAbortRef.current?.abort();
    const ctrl = new AbortController();
    explainAbortRef.current = ctrl;
    setExplainBusy(true);
    setError(null);
    try {
      const out = await postJsonWithSignal<{ explanation: string }>(
        "/api/ai/explain",
        { selection: selection.text, context: selection.context },
        ctrl.signal,
      );
      setExplanation(out.explanation);
    } catch (e) {
      if (isAbortError(e)) return;
      setError(e instanceof Error ? e.message : "Explanation failed.");
    } finally {
      setExplainBusy(false);
    }
  }

  async function sendChat(question?: string, retryFromFailed = false) {
    const q = (question ?? chatInput).trim();
    if (!q || chatBusy) return;
    chatAbortRef.current?.abort();
    const ctrl = new AbortController();
    chatAbortRef.current = ctrl;
    if (!retryFromFailed) setChatInput("");
    setError(null);
    setFailedQuestion(null);
    const baseMessages = retryFromFailed ? messages : [...messages, { role: "user" as const, content: q }];
    if (!retryFromFailed) setMessages(baseMessages);
    setChatBusy(true);
    try {
      const out = await postJsonWithSignal<{ answer: string }>(
        "/api/ai/chat",
        {
          documentId: doc.id,
          messages: baseMessages.slice(0, -1),
          userQuestion: q,
        },
        ctrl.signal,
      );
      setMessages([...baseMessages, { role: "assistant", content: out.answer }]);
    } catch (e) {
      if (isAbortError(e)) return;
      setFailedQuestion(q);
      setError(e instanceof Error ? e.message : "Chat failed.");
    } finally {
      setChatBusy(false);
    }
  }

  async function listenTo(text: string, idx: number) {
    try {
      if (listeningIdx === idx && audioRef.current) {
        audioRef.current.pause();
        setListeningIdx(null);
        return;
      }
      audioRef.current?.pause();
      setListeningIdx(idx);
      setError(null);
      const res = await api.tts({ text: text.slice(0, 4000) });
      if (!audioRef.current) audioRef.current = new Audio();
      const audio = audioRef.current;
      audio.src = res.url;
      audio.onended = () => setListeningIdx(null);
      audio.onerror = () => {
        setListeningIdx(null);
        setError("Could not play that answer aloud.");
      };
      await audio.play();
    } catch (e) {
      setListeningIdx(null);
      setError(e instanceof Error ? e.message : "Listen failed.");
    }
  }

  async function generateQuiz() {
    quizAbortRef.current?.abort();
    const ctrl = new AbortController();
    quizAbortRef.current = ctrl;
    setQuizBusy(true);
    setError(null);
    setAnswers({});
    setCardIdx(0);
    setCardFlipped(false);
    try {
      const out = await postJsonWithSignal<QuizResult>(
        "/api/ai/quiz",
        { documentId: doc.id },
        ctrl.signal,
      );
      setQuiz(out);
    } catch (e) {
      if (isAbortError(e)) return;
      setError(e instanceof Error ? e.message : "Quiz generation failed.");
    } finally {
      setQuizBusy(false);
    }
  }

  async function generatePodcast() {
    podcastAbortRef.current?.abort();
    const ctrl = new AbortController();
    podcastAbortRef.current = ctrl;
    setPodcastBusy(true);
    setError(null);
    try {
      const episode = await postJsonWithSignal<PodcastEpisode>(
        "/api/ai/podcast",
        { documentId: doc.id, saveAsDocument: saveTranscript },
        ctrl.signal,
      );
      setEpisodes((list) => [episode, ...list]);
      setActiveEpisode(episode);
    } catch (e) {
      if (isAbortError(e)) return;
      setError(e instanceof Error ? e.message : "Podcast generation failed.");
    } finally {
      setPodcastBusy(false);
    }
  }

  const score = quiz
    ? quiz.questions.reduce(
        (n, q, i) => n + (answers[i] === q.answerIndex ? 1 : 0),
        0,
      )
    : 0;
  const answered = Object.keys(answers).length;

  function exportHighlightsMarkdown() {
    const sorted = [...highlights].sort((a, b) => a.sentenceIdx - b.sentenceIdx);
    const lines: string[] = [
      `# ${doc.title} — Highlights`,
      ``,
      `*Exported from VoxShelf on ${new Date().toLocaleString()}*`,
      ``,
    ];
    for (const h of sorted) {
      lines.push(`## Sentence ${h.sentenceIdx + 1} (${h.color})`, ``);
      for (const line of h.text.split("\n")) lines.push(`> ${line}`);
      lines.push(``);
      if (h.note) lines.push(`**Note:** ${h.note}`, ``);
    }
    downloadTextFile(
      safeFilename(`${doc.title}-highlights`, "md"),
      lines.join("\n"),
      "text/markdown",
    );
  }

  function exportToObsidian() {
    if (highlights.length === 0) return;
    downloadTextFile(
      safeFilename(`${doc.title}-obsidian`, "md"),
      buildObsidianHighlightsMarkdown(doc, highlights),
      "text/markdown",
    );
    toast.success("Exported to Obsidian (.md)!");
  }

  function exportQuizToAnki() {
    if (!quiz || quiz.questions.length === 0) return;
    const cards = quiz.questions.map((q) => {
      const answer = q.options[q.answerIndex] ?? "";
      return {
        front: q.question,
        back: q.explanation ? `${answer} — ${q.explanation}` : answer,
      };
    });
    downloadTextFile(
      safeFilename(`${doc.title}-anki`, "tsv"),
      buildAnkiTsv(cards),
      "text/tab-separated-values",
    );
    toast.success("Exported quiz to Anki (.tsv)!");
  }

  function exportCardsToAnki() {
    if (!quiz || quiz.flashcards.length === 0) return;
    downloadTextFile(
      safeFilename(`${doc.title}-anki-cards`, "tsv"),
      buildAnkiTsv(
        quiz.flashcards.map((c) => ({ front: c.front, back: c.back })),
      ),
      "text/tab-separated-values",
    );
    toast.success("Exported flashcards to Anki (.tsv)!");
  }

  function exportMasterStudyGuide() {
    const notes = effectiveNotes
      ? {
          summary: effectiveNotes.summary ?? undefined,
          keyPoints: effectiveNotes.keyPoints ?? undefined,
          actionItems: effectiveNotes.actionItems ?? undefined,
          notes: effectiveNotes.notes ?? undefined,
        }
      : null;
    downloadTextFile(
      safeFilename(`${doc.title}-study-guide`, "md"),
      buildMasterStudyGuideMarkdown({
        doc,
        studyNotes: notes,
        highlights,
        bookmarks,
        quiz,
      }),
      "text/markdown",
    );
    toast.success("Exported Master Study Guide (.md)!");
  }

  async function downloadHighlightAudio(h: Highlight) {
    if (clipBusy) return;
    setClipBusy(h.id);
    setError(null);
    try {
      const sentence = doc.sentences[h.sentenceIdx];
      let hash = sentence?.audioHash ?? null;
      if (!hash) {
        const res = await api.tts({
          text: (sentence?.text ?? h.text).slice(0, 4000),
          voice: doc.voice,
        });
        hash = res.hash;
      }
      const a = document.createElement("a");
      a.href = `/api/audio/${hash}`;
      a.download = safeFilename(`${doc.title}-s${h.sentenceIdx + 1}`, "wav");
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Audio download failed.");
    } finally {
      setClipBusy(null);
    }
  }

  if (!open) return null;

  const tabs: { id: DrawerTab; label: string }[] = [
    { id: "notes", label: doc.audioNotes ? "Notes ✨" : "Notes" },
    { id: "summary", label: "Summary" },
    { id: "explain", label: "Explain" },
    { id: "chat", label: "Chat" },
    { id: "quiz", label: "Quiz" },
    { id: "cards", label: "Cards" },
    { id: "podcast", label: "Podcast" },
    { id: "bookmarks", label: `Saved (${bookmarks.length})` },
    { id: "highlights", label: `Highlights (${highlights.length})` },
  ];

  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label="AI assistant">
      <div
        className="absolute inset-0 bg-black/50 backdrop-blur-sm"
        onClick={onClose}
        aria-hidden="true"
      />
      <aside
        ref={drawerRef}
        tabIndex={-1}
        className="absolute inset-x-0 bottom-0 flex max-h-[92dvh] w-full flex-col rounded-t-2xl bg-white shadow-xl outline-none animate-fade-up dark:bg-zinc-900 sm:inset-x-auto sm:bottom-auto sm:right-0 sm:top-0 sm:h-full sm:max-h-none sm:w-full sm:max-w-md sm:rounded-none"
        style={
          dragY > 0
            ? { transform: `translateY(${dragY}px)`, transition: "none" }
            : undefined
        }
      >
        <div
          className="flex shrink-0 touch-none items-center justify-center py-2.5 sm:hidden"
          onTouchStart={onSheetTouchStart}
          onTouchMove={onSheetTouchMove}
          onTouchEnd={onSheetTouchEnd}
          aria-hidden="true"
        >
          <span className="h-1.5 w-12 rounded-full bg-zinc-300 dark:bg-zinc-700" />
        </div>
        <div className="flex items-center justify-between gap-2 border-b border-zinc-200 px-4 py-2.5 dark:border-zinc-800">
          <div className="flex min-w-0 items-center gap-2">
            <h2 className="flex items-center gap-1.5 text-base font-semibold">
              <Sparkles size={17} className="shrink-0 text-emerald-600 dark:text-emerald-400" />
              AI Assistant
            </h2>
            <span className="shrink-0 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300">
              {engineLabel}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-zinc-500 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800"
            aria-label="Close assistant"
          >
            <X size={19} />
          </button>
        </div>

        <div className="relative border-b border-zinc-200 dark:border-zinc-800">
          <div
            role="tablist"
            aria-label="AI Assistant sections"
            className="flex gap-1 overflow-x-auto px-3 py-2 pr-8"
          >
            {tabs.map((t) => (
              <button
                key={t.id}
                ref={(el) => {
                  tabRefs.current[t.id] = el;
                }}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                onClick={() => setTab(t.id)}
                className={`min-h-[44px] whitespace-nowrap rounded-lg px-3 py-1.5 text-sm font-medium ${
                  tab === t.id
                    ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                    : "text-zinc-500 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
          <div
            className="pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-white to-transparent dark:from-zinc-900"
            aria-hidden="true"
          />
        </div>

        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
          {error && (
            <div className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950/50 dark:text-red-300">
              {error}
            </div>
          )}

          {tab === "notes" && (
            <div className="space-y-4">
              {effectiveNotes ? (
                <>
                  {/* Top Bar with Mode badge and Action Buttons */}
                  <div className="flex items-center justify-between border-b border-zinc-100 pb-3 dark:border-zinc-800">
                    <div className="flex items-center gap-1.5">
                      <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
                        {doc.audioNotes?.mode === "meeting"
                          ? "💼 Meeting Notes"
                          : doc.audioNotes?.mode === "lecture"
                          ? "🎓 Lecture Notes"
                          : doc.audioNotes?.mode === "transcript-only"
                          ? "📜 Transcript Notes"
                          : "📝 Structured Notes"}
                      </span>
                      {doc.originalAudioUrl && (
                        <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
                          🎙️ Audio grounded
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        onClick={copyNotes}
                        className="flex items-center gap-1 rounded-lg border border-zinc-200 px-2 py-1 text-xs font-medium text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800"
                        title="Copy All Notes"
                      >
                        <Copy size={13} />
                        Copy
                      </button>
                      <button
                        onClick={exportNotes}
                        className="flex items-center gap-1 rounded-lg border border-zinc-200 px-2 py-1 text-xs font-medium text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800"
                        title="Export Markdown"
                      >
                        <FileDown size={13} />
                        Export
                      </button>
                    </div>
                  </div>

                  <button
                    onClick={exportMasterStudyGuide}
                    className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-emerald-700 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
                    title="Download notes, highlights, bookmarks, flashcards and quiz as one Markdown study guide"
                  >
                    📚 Export Master Study Guide (.md)
                  </button>

                  {/* Summary Section */}
                  {effectiveNotes.summary && (
                    <div className="rounded-xl border border-zinc-200/80 bg-zinc-50/50 p-3.5 dark:border-zinc-800 dark:bg-zinc-800/40">
                      <div className="mb-1.5 flex items-center justify-between font-semibold text-xs text-zinc-700 dark:text-zinc-300">
                        <span>Executive Summary</span>
                        <button
                          onClick={() => {
                            navigator.clipboard.writeText(effectiveNotes.summary || "");
                            toast.success("Summary copied!");
                          }}
                          className="text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-200"
                          title="Copy summary"
                        >
                          <Copy size={12} />
                        </button>
                      </div>
                      <p className="text-xs leading-relaxed text-zinc-600 dark:text-zinc-300">
                        {effectiveNotes.summary}
                      </p>
                    </div>
                  )}

                  {/* Key Points Section */}
                  {effectiveNotes.keyPoints && effectiveNotes.keyPoints.length > 0 && (
                    <div className="space-y-2">
                      <h3 className="font-semibold text-xs tracking-wider uppercase text-zinc-500 dark:text-zinc-400">
                        Key Points ({effectiveNotes.keyPoints.length})
                      </h3>
                      <ul className="space-y-1.5">
                        {effectiveNotes.keyPoints.map((point, i) => (
                          <li
                            key={i}
                            className="flex items-start gap-2 rounded-lg bg-zinc-50 p-2.5 text-xs text-zinc-700 dark:bg-zinc-800/50 dark:text-zinc-300"
                          >
                            <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-emerald-100 font-bold text-[10px] text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
                              {i + 1}
                            </span>
                            <span className="leading-relaxed">{point}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {/* Action Items Section */}
                  {effectiveNotes.actionItems && effectiveNotes.actionItems.length > 0 && (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <h3 className="flex items-center gap-1.5 font-semibold text-xs tracking-wider uppercase text-zinc-500 dark:text-zinc-400">
                          <ListTodo size={14} className="text-emerald-600 dark:text-emerald-400" />
                          Action Items ({effectiveNotes.actionItems.length})
                        </h3>
                        <span className="text-[10px] text-zinc-400">
                          {Object.values(checkedActions).filter(Boolean).length} / {effectiveNotes.actionItems.length} done
                        </span>
                      </div>
                      <div className="space-y-1.5">
                        {effectiveNotes.actionItems.map((action, i) => {
                          const isDone = !!checkedActions[i];
                          return (
                            <button
                              key={i}
                              type="button"
                              role="checkbox"
                              aria-checked={isDone}
                              onClick={() => setCheckedActions((prev) => ({ ...prev, [i]: !prev[i] }))}
                              className={`flex min-h-[44px] w-full items-start gap-2.5 rounded-lg border p-2.5 text-left text-xs transition ${
                                isDone
                                  ? "border-emerald-200 bg-emerald-50/40 text-zinc-400 line-through dark:border-emerald-900/40 dark:bg-emerald-950/20 dark:text-zinc-500"
                                  : "border-zinc-200 bg-white text-zinc-700 hover:border-zinc-300 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300"
                              }`}
                            >
                              <span className="mt-0.5 shrink-0 text-emerald-600 dark:text-emerald-400">
                                {isDone ? <CheckSquare size={14} /> : <Square size={14} />}
                              </span>
                              <span className="leading-relaxed">{action}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Detailed Notes / Outline */}
                  {effectiveNotes.notes && (
                    <div className="space-y-1.5">
                      <h3 className="font-semibold text-xs tracking-wider uppercase text-zinc-500 dark:text-zinc-400">
                        Detailed Notes & Outline
                      </h3>
                      <div className="whitespace-pre-wrap rounded-xl bg-zinc-50 p-3.5 text-xs leading-relaxed text-zinc-700 dark:bg-zinc-800/60 dark:text-zinc-300">
                        {effectiveNotes.notes}
                      </div>
                    </div>
                  )}
                </>
              ) : (
                /* No Notes Yet State */
                <div className="space-y-3 py-6 text-center">
                  <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-600 dark:bg-emerald-950/50 dark:text-emerald-400">
                    <FileText size={24} />
                  </div>
                  <div>
                    <h3 className="font-semibold text-sm text-zinc-800 dark:text-zinc-200">
                      No Structured Notes Yet
                    </h3>
                    <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                      Generate a comprehensive summary, key points, and action items.
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => void generateNotes()}
                      disabled={notesBusy}
                      className="flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-xl bg-emerald-600 py-2.5 text-xs font-semibold text-white shadow-sm hover:bg-emerald-700 disabled:opacity-50 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
                    >
                      {notesBusy ? (
                        <>
                          <Loader2 size={14} className="animate-spin" />
                          Generating Structured Notes…
                        </>
                      ) : (
                        <>
                          <Sparkles size={14} />
                          Generate Structured Notes
                        </>
                      )}
                    </button>
                    {notesBusy && (
                      <button
                        type="button"
                        onClick={() => notesAbortRef.current?.abort()}
                        className="min-h-[44px] shrink-0 rounded-xl border border-zinc-300 px-3 text-xs font-medium text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === "summary" && (
            <div className="space-y-3">
              <p className="text-sm text-zinc-500 dark:text-zinc-400">
                One-click summary of “{doc.title}”.
              </p>
              <div className="flex items-center gap-2">
                <select
                  value={summaryLen}
                  onChange={(e) => setSummaryLen(e.target.value as "short" | "detailed")}
                  aria-label="Summary length"
                  className="min-h-[44px] rounded-lg border border-zinc-300 px-2 py-2 text-base sm:text-sm dark:border-zinc-700 dark:bg-zinc-900"
                >
                  <option value="short">Short</option>
                  <option value="detailed">Detailed</option>
                </select>
                <button
                  type="button"
                  onClick={() => void generateSummary()}
                  disabled={summaryBusy}
                  className="flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
                >
                  {summaryBusy && <Loader2 size={15} className="animate-spin" />}
                  {summary ? "Regenerate" : "Summarize"}
                </button>
                {summaryBusy && (
                  <button
                    type="button"
                    onClick={() => summaryAbortRef.current?.abort()}
                    className="min-h-[44px] shrink-0 rounded-lg border border-zinc-300 px-3 text-xs font-medium text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    Cancel
                  </button>
                )}
              </div>
              {summaryBusy && !summary ? (
                <div className="flex items-center gap-2 py-6 text-sm text-zinc-500">
                  <Loader2 className="animate-spin" size={16} /> Reading document…
                </div>
              ) : summary ? (
                <>
                  <div className="whitespace-pre-wrap rounded-xl bg-zinc-50 p-3 text-sm leading-relaxed dark:bg-zinc-800/60">
                    {summary}
                  </div>
                  <button
                    onClick={exportMasterStudyGuide}
                    className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-emerald-700 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
                    title="Download notes, highlights, bookmarks, flashcards and quiz as one Markdown study guide"
                  >
                    📚 Export Master Study Guide (.md)
                  </button>
                </>
              ) : null}
            </div>
          )}

          {tab === "explain" && (
            <div className="space-y-3">
              {selection ? (
                <>
                  <div className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
                    <p className="text-xs font-medium uppercase tracking-wide text-zinc-400">
                      Selected
                    </p>
                    <p className="mt-1 text-sm font-medium">“{selection.text}”</p>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => void explain()}
                      disabled={explainBusy}
                      className="flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
                    >
                      {explainBusy && <Loader2 size={15} className="animate-spin" />}
                      Explain this
                    </button>
                    {explainBusy && (
                      <button
                        type="button"
                        onClick={() => explainAbortRef.current?.abort()}
                        className="min-h-[44px] shrink-0 rounded-lg border border-zinc-300 px-3 text-xs font-medium text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                  {explanation && (
                    <div className="whitespace-pre-wrap rounded-xl bg-zinc-50 p-3 text-sm leading-relaxed dark:bg-zinc-800/60">
                      {explanation}
                    </div>
                  )}
                </>
              ) : (
                <p className="py-6 text-center text-sm text-zinc-500 dark:text-zinc-400">
                  Select any word or phrase in the reader, then come back here
                  for an instant explanation.
                </p>
              )}
            </div>
          )}

          {tab === "chat" && (
            <div className="flex min-h-0 flex-1 flex-col gap-3">
              {messages.length === 0 ? (
                <div className="space-y-3 py-4">
                  <p className="text-center text-sm text-zinc-500 dark:text-zinc-400">
                    Ask anything about “{doc.title}”. Answers stay grounded in
                    the document.
                  </p>
                  <div className="flex flex-wrap justify-center gap-2">
                    {SUGGESTED_QUESTIONS.map((q) => (
                      <button
                        key={q}
                        onClick={() => void sendChat(q)}
                        disabled={chatBusy}
                        className="rounded-full border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-600 hover:border-emerald-500 hover:text-emerald-700 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:text-emerald-400"
                      >
                        {q}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="min-h-0 flex-1 space-y-3 overflow-y-auto">
                  {messages.map((m, i) => (
                    <div
                      key={i}
                      className={`rounded-xl p-3 text-sm leading-relaxed ${
                        m.role === "user"
                          ? "ml-8 bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                          : "mr-4 bg-zinc-50 dark:bg-zinc-800/60"
                      }`}
                    >
                      <p className="whitespace-pre-wrap">{m.content}</p>
                      {m.role === "assistant" && (
                        <button
                          onClick={() => void listenTo(m.content, i)}
                          className="mt-2 flex items-center gap-1 rounded-lg border border-zinc-300 px-2 py-1 text-xs font-medium text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                        >
                          {listeningIdx === i ? (
                            <Loader2 size={13} className="animate-spin" />
                          ) : (
                            <Volume2 size={13} />
                          )}
                          {listeningIdx === i ? "Playing…" : "🔊 Listen"}
                        </button>
                      )}
                    </div>
                  ))}
                  {chatBusy && (
                    <div className="flex items-center justify-between gap-2 rounded-lg bg-zinc-50 px-3 py-2 text-sm text-zinc-500 dark:bg-zinc-800/40">
                      <span className="flex items-center gap-2">
                        <Loader2 className="animate-spin" size={15} /> Thinking…
                      </span>
                      <button
                        type="button"
                        onClick={() => chatAbortRef.current?.abort()}
                        className="min-h-[36px] rounded-md border border-zinc-300 px-2.5 text-xs font-medium text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                  {!chatBusy && failedQuestion && (
                    <div className="flex items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-300">
                      <span>Could not get a response.</span>
                      <button
                        type="button"
                        onClick={() => void sendChat(failedQuestion, true)}
                        className="flex min-h-[36px] items-center gap-1 rounded-md bg-red-600 px-2.5 font-semibold text-white hover:bg-red-700"
                      >
                        <RotateCcw size={12} /> Retry
                      </button>
                    </div>
                  )}
                  <div ref={chatEndRef} />
                </div>
              )}
              <div className="flex gap-2 border-t border-zinc-200 pt-3 dark:border-zinc-800">
                <input
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) void sendChat();
                  }}
                  placeholder="Ask about this document…"
                  className="min-h-[44px] w-full rounded-lg border border-zinc-300 px-3 py-2 text-base sm:text-sm outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 dark:border-zinc-700 dark:bg-zinc-900"
                  aria-label="Ask a question"
                />
                <button
                  type="button"
                  onClick={() => void sendChat()}
                  disabled={chatBusy || !chatInput.trim()}
                  className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center gap-1 rounded-lg bg-emerald-600 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
                  aria-label="Send question"
                >
                  <Send size={15} />
                </button>
              </div>
            </div>
          )}

          {tab === "quiz" && (
            <div className="space-y-3">
              {!quiz ? (
                <div className="space-y-3 py-4 text-center">
                  <p className="text-sm text-zinc-500 dark:text-zinc-400">
                    Test yourself with 5 AI-generated questions about “{doc.title}”.
                  </p>
                  <div className="flex justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => void generateQuiz()}
                      disabled={quizBusy}
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
                    >
                      {quizBusy && <Loader2 size={15} className="animate-spin" />}
                      {quizBusy ? "Writing questions…" : "Generate quiz"}
                    </button>
                    {quizBusy && (
                      <button
                        type="button"
                        onClick={() => quizAbortRef.current?.abort()}
                        className="min-h-[44px] rounded-lg border border-zinc-300 px-3 text-xs font-medium text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-sm font-semibold">
                      Score: {score}/{quiz.questions.length}
                      <span className="ml-2 font-normal text-zinc-500">
                        ({answered} answered)
                      </span>
                    </p>
                    <div className="flex items-center gap-1.5">
                      <button
                        onClick={exportQuizToAnki}
                        className="flex items-center gap-1 rounded-lg border border-zinc-300 px-2 py-1 text-xs font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
                        title="Download quiz questions as Anki-importable TSV"
                      >
                        <FileDown size={13} /> Export to Anki (.tsv)
                      </button>
                      <button
                        onClick={() => void generateQuiz()}
                        disabled={quizBusy}
                        className="flex items-center gap-1 rounded-lg border border-zinc-300 px-2 py-1 text-xs font-medium hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:hover:bg-zinc-800"
                      >
                        <RotateCcw size={13} /> New quiz
                      </button>
                    </div>
                  </div>
                  {quiz.questions.map((q, qi) => {
                    const picked = answers[qi];
                    const done = picked !== undefined;
                    return (
                      <div
                        key={qi}
                        className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-800"
                      >
                        <p className="text-sm font-semibold">
                          {qi + 1}. {q.question}
                        </p>
                        <div className="mt-2 space-y-1.5">
                          {q.options.map((opt, oi) => {
                            const isAnswer = oi === q.answerIndex;
                            const isPicked = picked === oi;
                            return (
                              <button
                                key={oi}
                                disabled={done}
                                onClick={() =>
                                  setAnswers((a) => ({ ...a, [qi]: oi }))
                                }
                                className={`flex w-full items-center gap-2 rounded-lg border px-3 py-2 text-left text-sm disabled:cursor-default ${
                                  done && isAnswer
                                    ? "border-emerald-500 bg-emerald-50 text-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200"
                                    : done && isPicked
                                      ? "border-red-400 bg-red-50 text-red-900 dark:bg-red-950/40 dark:text-red-200"
                                      : "border-zinc-200 hover:border-emerald-400 dark:border-zinc-800"
                                }`}
                              >
                                {done && isAnswer ? (
                                  <CheckCircle2 size={15} className="shrink-0 text-emerald-600" />
                                ) : done && isPicked ? (
                                  <XCircle size={15} className="shrink-0 text-red-500" />
                                ) : (
                                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-zinc-300 text-xs dark:border-zinc-700">
                                    {String.fromCharCode(65 + oi)}
                                  </span>
                                )}
                                {opt}
                              </button>
                            );
                          })}
                        </div>
                        {done && q.explanation && (
                          <p className="mt-2 rounded-lg bg-zinc-50 p-2 text-xs leading-relaxed text-zinc-600 dark:bg-zinc-800/60 dark:text-zinc-300">
                            {picked === q.answerIndex ? "Correct! " : "Not quite. "}
                            {q.explanation}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </>
              )}
            </div>
          )}

          {tab === "cards" && (
            <div className="space-y-3">
              {!quiz ? (
                <div className="space-y-3 py-4 text-center">
                  <p className="text-sm text-zinc-500 dark:text-zinc-400">
                    Generate flashcards for active recall on “{doc.title}”.
                  </p>
                  <div className="flex justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => void generateQuiz()}
                      disabled={quizBusy}
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
                    >
                      {quizBusy && <Loader2 size={15} className="animate-spin" />}
                      {quizBusy ? "Making cards…" : "Generate flashcards"}
                    </button>
                    {quizBusy && (
                      <button
                        type="button"
                        onClick={() => quizAbortRef.current?.abort()}
                        className="min-h-[44px] rounded-lg border border-zinc-300 px-3 text-xs font-medium text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                </div>
              ) : quiz.flashcards.length === 0 ? (
                <p className="py-6 text-center text-sm text-zinc-500">
                  No flashcards were generated. Try again.
                </p>
              ) : (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-sm font-semibold">
                      {quiz.flashcards.length} cards
                    </p>
                    <button
                      onClick={exportCardsToAnki}
                      className="flex items-center gap-1 rounded-lg border border-zinc-300 px-2 py-1 text-xs font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
                      title="Download flashcards as Anki-importable TSV"
                    >
                      <FileDown size={13} /> Export to Anki (.tsv)
                    </button>
                  </div>
                  <button
                    onClick={() => setCardFlipped((f) => !f)}
                    className="vf-flip block w-full text-center"
                    aria-label={cardFlipped ? "Show concept" : "Reveal explanation"}
                  >
                    <span
                      className={`vf-flip-inner${cardFlipped ? " vf-flipped" : ""}`}
                    >
                      <span className="vf-flip-face flex min-h-[12rem] w-full flex-col items-center justify-center gap-2 rounded-xl border-2 border-zinc-200 bg-zinc-50 p-6 transition-colors hover:border-emerald-400 dark:border-zinc-800 dark:bg-zinc-800/40">
                        <span className="text-xs font-medium uppercase tracking-wide text-zinc-400">
                          Concept · {cardIdx + 1}/{quiz.flashcards.length}
                        </span>
                        <span className="text-base font-semibold leading-relaxed">
                          {quiz.flashcards[cardIdx].front}
                        </span>
                        <span className="mt-2 text-xs text-zinc-400">
                          Tap to flip
                        </span>
                      </span>
                      <span className="vf-flip-face vf-flip-back flex min-h-[12rem] w-full flex-col items-center justify-center gap-2 rounded-xl border-2 border-emerald-400 bg-emerald-50 p-6 dark:border-emerald-700 dark:bg-emerald-950/40">
                        <span className="text-xs font-medium uppercase tracking-wide text-emerald-600 dark:text-emerald-400">
                          Explanation · {cardIdx + 1}/{quiz.flashcards.length}
                        </span>
                        <span className="text-base font-semibold leading-relaxed">
                          {quiz.flashcards[cardIdx].back}
                        </span>
                        <span className="mt-2 text-xs text-emerald-600/70 dark:text-emerald-400/70">
                          Tap to flip back
                        </span>
                      </span>
                    </span>
                  </button>
                  <div className="flex items-center justify-between">
                    <button
                      onClick={() => {
                        setCardIdx((i) => (i - 1 + quiz.flashcards.length) % quiz.flashcards.length);
                        setCardFlipped(false);
                      }}
                      className="flex items-center gap-1 rounded-lg border border-zinc-300 px-3 py-1.5 text-sm font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
                      aria-label="Previous card"
                    >
                      <ChevronLeft size={15} /> Prev
                    </button>
                    <button
                      onClick={() => void generateQuiz()}
                      disabled={quizBusy}
                      className="flex items-center gap-1 rounded-lg border border-zinc-300 px-2 py-1.5 text-xs font-medium hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:hover:bg-zinc-800"
                    >
                      <RotateCcw size={13} /> New set
                    </button>
                    <button
                      onClick={() => {
                        setCardIdx((i) => (i + 1) % quiz.flashcards.length);
                        setCardFlipped(false);
                      }}
                      className="flex items-center gap-1 rounded-lg border border-zinc-300 px-3 py-1.5 text-sm font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
                      aria-label="Next card"
                    >
                      Next <ChevronRight size={15} />
                    </button>
                  </div>
                </>
              )}
            </div>
          )}

          {tab === "podcast" && (
            <div className="space-y-3">
              <p className="text-sm text-zinc-500 dark:text-zinc-400">
                Turn “{doc.title}” into a 2-host AI podcast (Alex & Sam).
              </p>
              <label className="flex cursor-pointer items-center gap-2 text-sm text-zinc-600 dark:text-zinc-300">
                <input
                  type="checkbox"
                  checked={saveTranscript}
                  onChange={(e) => setSaveTranscript(e.target.checked)}
                  className="h-4 w-4 accent-emerald-600"
                />
                Also save transcript as a new document
              </label>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => void generatePodcast()}
                  disabled={podcastBusy}
                  className="flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
                >
                  {podcastBusy ? (
                    <Loader2 size={15} className="animate-spin" />
                  ) : (
                    <Mic size={15} />
                  )}
                  {podcastBusy
                    ? "Generating podcast… (this takes a while)"
                    : "🎙️ Generate AI Podcast"}
                </button>
                {podcastBusy && (
                  <button
                    type="button"
                    onClick={() => podcastAbortRef.current?.abort()}
                    className="min-h-[44px] shrink-0 rounded-lg border border-zinc-300 px-3 text-xs font-medium text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    Cancel
                  </button>
                )}
              </div>

              {activeEpisode?.audioUrl && (
                <div className="space-y-2 rounded-xl border border-emerald-300 bg-emerald-50 p-3 dark:border-emerald-900 dark:bg-emerald-950/30">
                  <p className="text-sm font-semibold">{activeEpisode.title}</p>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    {activeEpisode.lines.length} lines ·{" "}
                    {formatDuration(activeEpisode.durationMs)}
                  </p>
                  <audio
                    key={activeEpisode.id}
                    controls
                    src={activeEpisode.audioUrl}
                    className="w-full"
                  />
                  <div className="max-h-56 space-y-2 overflow-y-auto pt-1">
                    {activeEpisode.lines.map((l, i) => (
                      <p key={i} className="text-xs leading-relaxed">
                        <span
                          className={`font-semibold ${l.speaker === "Alex" ? "text-emerald-700 dark:text-emerald-400" : "text-sky-700 dark:text-sky-400"}`}
                        >
                          {l.speaker}:
                        </span>{" "}
                        <span className="text-zinc-700 dark:text-zinc-300">
                          {l.text}
                        </span>
                      </p>
                    ))}
                  </div>
                </div>
              )}

              {episodes.length > 0 && (
                <div className="space-y-2">
                  <p className="text-xs font-medium uppercase tracking-wide text-zinc-400">
                    Episodes for this document
                  </p>
                  {episodes.map((ep) => (
                    <button
                      key={ep.id}
                      onClick={() => setActiveEpisode(ep)}
                      className={`block w-full rounded-xl border p-3 text-left ${
                        activeEpisode?.id === ep.id
                          ? "border-emerald-500"
                          : "border-zinc-200 dark:border-zinc-800"
                      }`}
                    >
                      <p className="text-sm font-semibold">{ep.title}</p>
                      <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                        {ep.lines.length} lines · {formatDuration(ep.durationMs)} ·{" "}
                        {new Date(ep.createdAt).toLocaleString()}
                      </p>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === "highlights" && (
            <div className="space-y-3">
              <p className="text-sm text-zinc-500 dark:text-zinc-400">
                Highlights &amp; notes for “{doc.title}”. Select text in the
                reader to add one.
              </p>
              {highlights.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    onClick={() => void copyAllNotesWithContext()}
                    className="flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-700 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400 shadow-sm transition-colors"
                    title="Copy all highlights and notes with surrounding context to clipboard"
                  >
                    {copiedAll ? (
                      <>
                        <Check size={14} className="text-white dark:text-zinc-950" /> Copied with Context!
                      </>
                    ) : (
                      <>
                        <Copy size={14} /> Copy All Notes (with Context)
                      </>
                    )}
                  </button>
                  <button
                    onClick={exportHighlightsMarkdown}
                    className="flex items-center justify-center gap-1.5 rounded-lg border border-zinc-300 px-3 py-2 text-xs font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800 transition-colors"
                    title="Export all highlights and notes as Markdown for Obsidian / Notion"
                  >
                    <FileDown size={14} /> Export to Markdown (.md)
                  </button>
                  <button
                    onClick={exportToObsidian}
                    className="flex items-center justify-center gap-1.5 rounded-lg bg-zinc-900 px-3 py-2 text-xs font-semibold text-white hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-white transition-colors sm:col-span-2"
                    title="Download highlights with YAML frontmatter for Obsidian"
                  >
                    <Download size={14} /> Export to Obsidian
                  </button>
                  <button
                    onClick={exportMasterStudyGuide}
                    className="flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-700 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400 transition-colors sm:col-span-2"
                    title="Download notes, highlights, bookmarks, flashcards and quiz as one Markdown study guide"
                  >
                    📚 Export Master Study Guide (.md)
                  </button>
                </div>
              )}
              {highlights.length === 0 ? (
                <p className="py-6 text-center text-sm text-zinc-500 dark:text-zinc-400">
                  No highlights yet. Select any passage in the reader and pick
                  a color to save notes.
                </p>
              ) : (
                <ul className="space-y-2.5">
                  {highlights.map((h) => {
                    const isEditing = editingHlId === h.id;
                    const isCopied = copiedId === h.id;
                    return (
                      <li
                        key={h.id}
                        className="rounded-xl border border-zinc-200 bg-white p-3 dark:border-zinc-800 dark:bg-zinc-900/50 shadow-sm"
                      >
                        <button
                          onClick={() => onJump(h.sentenceIdx)}
                          className="block w-full text-left"
                        >
                          <span className="flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                            <span
                              className={`inline-block h-2.5 w-2.5 rounded-full ${HIGHLIGHT_BADGE[h.color] || HIGHLIGHT_BADGE.yellow}`}
                              aria-hidden="true"
                            />
                            Sentence {h.sentenceIdx + 1}
                            <span className="text-[10px] font-normal text-zinc-400">
                              · {Math.round(((h.sentenceIdx + 1) / (doc.sentenceCount || 1)) * 100)}% through
                            </span>
                          </span>
                          <span className="mt-1 flex items-start gap-1.5 text-sm leading-snug">
                            <Highlighter size={14} className="mt-0.5 shrink-0 text-zinc-400" />
                            <span className="line-clamp-3 font-serif italic text-zinc-800 dark:text-zinc-200">“{h.text}”</span>
                          </span>
                        </button>

                        {isEditing ? (
                          <div className="mt-2 space-y-2 rounded-lg bg-zinc-50 p-2.5 dark:bg-zinc-950/60 border border-zinc-200 dark:border-zinc-800">
                            <textarea
                              autoFocus
                              value={editingNoteText}
                              onChange={(e) => setEditingNoteText(e.target.value)}
                              placeholder="Add or edit your note / thoughts for this passage…"
                              rows={2}
                              className="w-full rounded-md border border-zinc-300 p-2 text-base sm:text-xs outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 dark:border-zinc-700 dark:bg-zinc-900 text-zinc-800 dark:text-zinc-100"
                            />
                            <div className="flex justify-end gap-1.5">
                              <button
                                onClick={() => setEditingHlId(null)}
                                className="rounded px-2.5 py-1 text-xs text-zinc-500 hover:bg-zinc-200 dark:hover:bg-zinc-800"
                              >
                                Cancel
                              </button>
                              <button
                                onClick={() => void saveEditHighlight(h.id)}
                                className="rounded bg-emerald-600 px-3 py-1 text-xs font-semibold text-white hover:bg-emerald-700 dark:bg-emerald-500 dark:text-zinc-950"
                              >
                                Save Note
                              </button>
                            </div>
                          </div>
                        ) : (
                          h.note && (
                            <button
                              type="button"
                              onClick={() => startEditHighlight(h)}
                              className="mt-1.5 block w-full cursor-pointer rounded-lg border border-amber-200/50 bg-amber-50/80 px-2.5 py-1.5 text-left text-xs leading-relaxed text-amber-900 transition-colors hover:bg-amber-100 dark:border-amber-900/40 dark:bg-amber-950/40 dark:text-amber-200 dark:hover:bg-amber-950/60"
                              title="Click to edit note"
                            >
                              <span className="font-semibold text-amber-700 dark:text-amber-400 mr-1">Note:</span>
                              {h.note}
                            </button>
                          )
                        )}

                        <div className="mt-2 flex flex-wrap items-center justify-between gap-1 pt-1 border-t border-zinc-100 dark:border-zinc-800/80">
                          <button
                            onClick={() => void copySingleHighlight(h)}
                            className="flex items-center gap-1 rounded px-2 py-1 text-xs font-medium text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                            title="Copy this note + quote with surrounding context"
                          >
                            {isCopied ? (
                              <>
                                <Check size={12} className="text-emerald-600 dark:text-emerald-400" />
                                <span className="text-emerald-600 dark:text-emerald-400 font-semibold">Copied!</span>
                              </>
                            ) : (
                              <>
                                <Copy size={12} />
                                <span>Copy with Context</span>
                              </>
                            )}
                          </button>

                          <div className="flex items-center gap-1">
                            {!isEditing && (
                              <button
                                onClick={() => startEditHighlight(h)}
                                className="flex items-center gap-1 rounded px-2 py-1 text-xs text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                                title={h.note ? "Edit note" : "Add note"}
                              >
                                <Edit2 size={12} /> {h.note ? "Edit" : "+ Note"}
                              </button>
                            )}
                            <button
                              onClick={() => void downloadHighlightAudio(h)}
                              disabled={clipBusy === h.id}
                              className="flex items-center gap-1 rounded px-2 py-1 text-xs text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 disabled:opacity-50 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                              title="Download this sentence's audio as WAV"
                            >
                              {clipBusy === h.id ? (
                                <Loader2 size={12} className="animate-spin" />
                              ) : (
                                <Download size={12} />
                              )}
                              Audio
                            </button>
                            <button
                              onClick={() => onDeleteHighlight(h.id)}
                              className="flex items-center gap-1 rounded px-2 py-1 text-xs text-zinc-400 hover:bg-red-100 hover:text-red-600 dark:hover:bg-red-950 dark:hover:text-red-400"
                              title="Delete highlight"
                            >
                              <Trash2 size={12} />
                            </button>
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}

          {tab === "bookmarks" && (
            <div className="space-y-3">
              <div className="flex gap-2">
                <input
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder={`Note for sentence ${currentIdx + 1} (optional)`}
                  className="min-h-[44px] w-full rounded-lg border border-zinc-300 px-3 py-2 text-base sm:text-sm outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 dark:border-zinc-700 dark:bg-zinc-900"
                />
                <button
                  onClick={() => {
                    onAddBookmark(note);
                    setNote("");
                  }}
                  className="flex min-h-[44px] shrink-0 items-center gap-1 rounded-lg bg-zinc-900 px-3 py-2 text-sm font-medium text-white hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-white"
                >
                  <BookmarkIcon size={14} /> Add
                </button>
              </div>
              {bookmarks.length === 0 ? (
                <p className="py-6 text-center text-sm text-zinc-500 dark:text-zinc-400">
                  No bookmarks yet. Bookmark the sentence you’re on to find it
                  again later.
                </p>
              ) : (
                <ul className="space-y-2">
                  {bookmarks.map((b) => (
                    <li
                      key={b.id}
                      className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-800"
                    >
                      <button
                        onClick={() => onJump(b.sentenceIdx)}
                        className="block w-full text-left"
                      >
                        <p className="text-xs font-medium text-emerald-700 dark:text-emerald-400">
                          Sentence {b.sentenceIdx + 1}
                        </p>
                        {b.note && (
                          <p className="mt-0.5 text-sm font-medium">{b.note}</p>
                        )}
                        {b.sentencePreview && (
                          <p className="mt-0.5 line-clamp-2 text-sm text-zinc-500 dark:text-zinc-400">
                            {b.sentencePreview}
                          </p>
                        )}
                      </button>
                      <div className="mt-1.5 flex justify-end">
                        <button
                          onClick={() => onDeleteBookmark(b.id)}
                          className="flex items-center gap-1 rounded px-2 py-1 text-xs text-zinc-500 hover:bg-red-100 hover:text-red-600 dark:text-zinc-400 dark:hover:bg-red-950 dark:hover:text-red-400"
                        >
                          <Trash2 size={13} /> Remove
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
