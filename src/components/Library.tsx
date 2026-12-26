"use client";

import {
  Archive,
  BarChart3,
  BookOpen,
  ChevronDown,
  Download,
  FileText,
  Folder as FolderIcon,
  FolderPlus,
  Github,
  Globe,
  Headphones,
  HelpCircle,
  LayoutGrid,
  Link2,
  List,
  ListPlus,
  Loader2,
  Mic,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  ScanLine,
  Search,
  Settings,
  Share2,
  Smartphone,
  Sparkles,
  StickyNote,
  Trash2,
  Users,
  X,
  Zap,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, api, downloadTextFile, formatBytes, safeFilename } from "@/lib/client";
import {
  getOfflineDocument,
  listOfflineDocuments,
  removeDocumentFromDevice,
  saveDocumentToDevice,
} from "@/lib/offlineStore";
import { enqueueDocument, enqueueMultiple, getQueueState, subscribeQueue } from "@/lib/queue";
import { estimateSecondsLeft, formatDuration } from "@/lib/readingTime";
import type {
  DocumentSummary,
  Folder,
  SharedDocumentSummary,
  SharedWithTarget,
  SourceType,
} from "@/lib/types";
import { getUserItem, setUserItem } from "@/lib/userStorage";
import { useUI } from "./AppShell";
import { BatchAudiobookModal } from "./BatchAudiobookModal";
import { Modal } from "./Modal";
import { PrerenderModal } from "./PrerenderModal";
import { useToast } from "./Toast";

const FOLDER_COLORS = [
  "#64748b",
  "#ef4444",
  "#f97316",
  "#eab308",
  "#22c55e",
  "#3b82f6",
  "#a855f7",
  "#ec4899",
];

function sourceBadge(source: SourceType): { label: string; icon: React.ReactNode } {
  switch (source) {
    case "audio-recording":
      return { label: "Audio", icon: <Mic size={12} /> };
    case "voice-note":
      return { label: "Voice Note", icon: <Mic size={12} /> };
    case "file-pdf":
      return { label: "PDF", icon: <FileText size={12} /> };
    case "file-epub":
      return { label: "EPUB", icon: <BookOpen size={12} /> };
    case "file-docx":
      return { label: "DOCX", icon: <FileText size={12} /> };
    case "file-txt":
      return { label: "TXT", icon: <FileText size={12} /> };
    case "file-md":
      return { label: "MD", icon: <FileText size={12} /> };
    case "file-image":
      return { label: "Image", icon: <ScanLine size={12} /> };
    case "camera":
      return { label: "Scan", icon: <ScanLine size={12} /> };
    case "url-article":
      return { label: "Article", icon: <Globe size={12} /> };
    case "url-gdocs":
      return { label: "GDocs", icon: <Link2 size={12} /> };
    default:
      return { label: "Text", icon: <FileText size={12} /> };
  }
}

function progressPct(doc: DocumentSummary): number {
  if (doc.sentenceCount <= 1) return doc.progressSentenceIndex > 0 ? 100 : 0;
  return Math.min(
    100,
    Math.round((doc.progressSentenceIndex / (doc.sentenceCount - 1)) * 100),
  );
}

function readingTimeBadge(doc: DocumentSummary): string {
  const speed = Number.isFinite(doc.speed) && doc.speed > 0 ? doc.speed : 1;
  if (progressPct(doc) >= 100 || doc.wordCount <= 0) return "Done";
  const frac =
    doc.sentenceCount > 1
      ? Math.min(1, Math.max(0, doc.progressSentenceIndex / (doc.sentenceCount - 1)))
      : 0;
  const wordsLeft = Math.round(doc.wordCount * (1 - frac));
  if (wordsLeft <= 0) return "Done";
  return `${formatDuration(estimateSecondsLeft(wordsLeft, speed))} left @ ${speed.toFixed(1)}x`;
}

const SAMPLE_STORY_TITLE = "The Clockwork Lighthouse (Sample)";
const SAMPLE_STORY_TEXT = `At the edge of the northern shoals stood a lighthouse built entirely of brass gears and salt-worn stone. Every dusk, Mara climbed the spiral stairs to wind the great mainspring before the fog rolled in.

"Forty turns for a quiet sea," her grandfather had taught her, "and sixty when the wind sings through the ironwork."

Tonight the wind was singing. As the lantern caught, a beam of warm amber swept across the black water, guiding the late mail packet safely past the reef. She leaned against the cool glass, listening to the steady tick of the clockwork below—a small, faithful heartbeat keeping watch over the dark.`;

function toQueueItem(doc: DocumentSummary) {
  return {
    docId: doc.id,
    title: doc.title,
    author: doc.author,
    sentenceCount: doc.sentenceCount,
  };
}

function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(iso).toLocaleDateString();
}

function ShareModal({
  doc,
  onClose,
}: {
  doc: DocumentSummary;
  onClose: () => void;
}) {
  const toast = useToast();
  const [shares, setShares] = useState<SharedWithTarget[]>([]);
  const [loading, setLoading] = useState(true);
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await api.listDocumentShares(doc.id);
      setShares(r.shares);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to load shares.");
    } finally {
      setLoading(false);
    }
  }, [doc.id, toast]);

  useEffect(() => {
    void load();
  }, [load]);

  async function shareAs(username: string) {
    const name = username.trim();
    if (!name) {
      toast.error("Enter a username or use * for everyone.");
      return;
    }
    setBusy(true);
    try {
      await api.shareDocument(doc.id, name);
      toast.success(
        name === "*" ? "Shared with everyone on this server." : `Shared with @${name}.`,
      );
      setTarget("");
      setLoading(true);
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Share failed.");
    } finally {
      setBusy(false);
    }
  }

  async function unshare(shareId: string) {
    setBusy(true);
    try {
      await api.unshareDocument(doc.id, shareId);
      toast.success("Share removed.");
      setShares((list) => list.filter((s) => s.id !== shareId));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Unshare failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={`Share "${doc.title}"`} onClose={onClose}>
      <div className="space-y-4">
        <div className="flex gap-2">
          <input
            autoFocus
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void shareAs(target);
            }}
            placeholder="Username (or * for everyone)"
            autoComplete="off"
            spellCheck={false}
            aria-label="Username to share with"
            className="min-h-[44px] min-w-0 flex-1 rounded-lg border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 dark:border-zinc-700 dark:bg-zinc-900"
          />
          <button
            type="button"
            onClick={() => void shareAs(target)}
            disabled={busy || !target.trim()}
            className="flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
          >
            Share
          </button>
        </div>
        <button
          type="button"
          onClick={() => void shareAs("*")}
          disabled={busy}
          className="flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-lg border border-zinc-300 px-3 py-2 text-sm font-medium hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:hover:bg-zinc-800"
        >
          <Users size={15} /> Share with everyone on this server
        </button>
        {loading ? (
          <p className="flex items-center gap-2 py-2 text-sm text-zinc-500">
            <Loader2 size={15} className="animate-spin" /> Loading shares…
          </p>
        ) : shares.length === 0 ? (
          <p className="text-sm text-zinc-500 dark:text-zinc-400">
            Not shared with anyone yet.
          </p>
        ) : (
          <ul className="space-y-1.5">
            {shares.map((s) => (
              <li
                key={s.id}
                className="flex items-center gap-2 rounded-lg border border-zinc-200 px-3 py-2 text-sm dark:border-zinc-800"
              >
                <span className="min-w-0 flex-1 truncate font-medium">
                  {s.sharedWithDisplayName || s.sharedWithUsername}
                  <span className="ml-1 font-normal text-zinc-500">
                    @{s.sharedWithUsername}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => void unshare(s.id)}
                  disabled={busy}
                  className="shrink-0 rounded-md border border-zinc-300 px-2 py-1 text-xs font-medium text-red-600 hover:bg-red-50 disabled:opacity-50 dark:border-zinc-700 dark:text-red-400 dark:hover:bg-red-950/40"
                >
                  Unshare
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}

export function Library() {
  const { openImport, openSettings, openStats, openTutorial, settingsRev, auth } = useUI();
  const toast = useToast();
  const router = useRouter();
  const [docs, setDocs] = useState<DocumentSummary[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [tag, setTag] = useState("");
  const [sort, setSort] = useState(() => {
    if (typeof window === "undefined") return "updated";
    return getUserItem("vs-library-sort") || "updated";
  });
  const [showArchived, setShowArchived] = useState(false);
  const [view, setView] = useState<"grid" | "list">(() => {
    if (typeof window === "undefined") return "grid";
    return (getUserItem("vs-library-view") as "grid" | "list") || "grid";
  });
  const [hasKey, setHasKey] = useState<boolean | null>(null);
  const [bannerDismissed, setBannerDismissed] = useState(() => {
    if (typeof window === "undefined") return false;
    return getUserItem("voxshelf_zerokey_banner_dismissed") === "1";
  });
  const [sampleBusy, setSampleBusy] = useState(false);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<{
    title: string;
    message: string;
    confirmLabel: string;
    onConfirm: () => Promise<void> | void;
  } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [folder, setFolder] = useState("");
  const [folderModal, setFolderModal] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [newFolderColor, setNewFolderColor] = useState(FOLDER_COLORS[5]);
  const [folderBusy, setFolderBusy] = useState(false);
  const [prerenderDoc, setPrerenderDoc] = useState<DocumentSummary | null>(null);
  const [editDoc, setEditDoc] = useState<DocumentSummary | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editAuthor, setEditAuthor] = useState("");
  const [editTags, setEditTags] = useState("");
  const [editBusy, setEditBusy] = useState(false);
  const [deviceMap, setDeviceMap] = useState<
    Record<string, { bytes: number; downloadedAt: string }>
  >({});
  const [onDeviceOnly, setOnDeviceOnly] = useState(false);
  const [deviceProg, setDeviceProg] = useState<
    Record<string, { done: number; total: number; bytes: number }>
  >({});
  const [offlineLib, setOfflineLib] = useState(false);
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchStudioOpen, setBatchStudioOpen] = useState(false);
  const multiUser = auth.mode === "multi-user" && auth.state === "authenticated";
  const [shared, setShared] = useState<SharedDocumentSummary[]>([]);
  const [sharedLoading, setSharedLoading] = useState(false);
  const [sharedOpen, setSharedOpen] = useState(true);
  const [shareDoc, setShareDoc] = useState<DocumentSummary | null>(null);
  const [previewShare, setPreviewShare] = useState<SharedDocumentSummary | null>(null);
  const [previewText, setPreviewText] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [copyingId, setCopyingId] = useState<string | null>(null);
  const [queuedIds, setQueuedIds] = useState<Set<string>>(() =>
    typeof window === "undefined"
      ? new Set()
      : new Set(getQueueState().items.map((i) => i.docId)),
  );

  useEffect(
    () => subscribeQueue((s) => setQueuedIds(new Set(s.items.map((i) => i.docId)))),
    [],
  );
  const [libDragOver, setLibDragOver] = useState(false);
  const dragDepth = useRef(0);

  useEffect(() => {
    let live = true;
    api
      .settings()
      .then((s) => {
        if (live) setHasKey(s.hasApiKey);
      })
      .catch(() => {
        if (live) setHasKey(null);
      });
    return () => {
      live = false;
    };
  }, [settingsRev]);

  useEffect(() => {
    if (!openMenuId) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest("[data-card-menu]")) return;
      setOpenMenuId(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenMenuId(null);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [openMenuId]);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);

  const refreshFolders = useCallback(async () => {
    try {
      const res = await api.listFolders();
      setFolders(res.folders);
    } catch {
      // Non-fatal: folder bar stays hidden.
    }
  }, []);

  const refreshDeviceMap = useCallback(async () => {
    try {
      const offline = await listOfflineDocuments();
      const map: Record<string, { bytes: number; downloadedAt: string }> = {};
      for (const o of offline) {
        map[o.id] = { bytes: o.bytes, downloadedAt: o.downloadedAt };
      }
      setDeviceMap(map);
    } catch {
      // Device storage unreadable; on-device badges stay hidden.
    }
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    setOfflineLib(false);
    try {
      const res = await api.listDocuments({
        q: debouncedQ || undefined,
        tag: tag || undefined,
        sort,
        archived: showArchived,
        folder: folder || undefined,
      });
      setDocs(res.documents);
      setTags(res.tags);
    } catch (e) {
      // Never serve offline cache on authentication/authorization failures.
      if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
        setError(e.message);
        setLoading(false);
        return;
      }
      // Server unreachable: fall back to books stored on this device.
      try {
        const offline = await listOfflineDocuments();
        if (offline.length > 0) {
          const details = await Promise.all(
            offline.map((o) => getOfflineDocument(o.id)),
          );
          const summaries: DocumentSummary[] = [];
          for (const d of details) {
            if (!d) continue;
            const {
              sentences: _sentences,
              bookmarks: _bookmarks,
              highlights: _highlights,
              stylePrompt: _stylePrompt,
              ...summary
            } = d;
            summaries.push(summary);
          }
          if (summaries.length > 0) {
            const offlineTags = Array.from(
              new Set(summaries.flatMap((d) => d.tags)),
            ).sort((a, b) => a.localeCompare(b));
            const needle = debouncedQ.toLowerCase();
            const filteredOffline = summaries.filter((d) => {
              if (!showArchived && d.isArchived) return false;
              if (tag && !d.tags.includes(tag)) return false;
              if (folder === "unfiled" && d.folderId !== null) return false;
              if (folder && folder !== "unfiled" && d.folderId !== folder) {
                return false;
              }
              if (needle) {
                const hay = `${d.title} ${d.author ?? ""} ${d.tags.join(" ")}`.toLowerCase();
                if (!hay.includes(needle)) return false;
              }
              return true;
            });
            filteredOffline.sort((a, b) => {
              if (sort === "created") {
                return b.createdAt.localeCompare(a.createdAt);
              }
              if (sort === "title") {
                return a.title.localeCompare(b.title, undefined, {
                  sensitivity: "base",
                });
              }
              if (sort === "length-desc") return b.wordCount - a.wordCount;
              if (sort === "length-asc") return a.wordCount - b.wordCount;
              const aTime = a.progressUpdatedAt ?? a.updatedAt;
              const bTime = b.progressUpdatedAt ?? b.updatedAt;
              return bTime.localeCompare(aTime);
            });
            setDocs(filteredOffline);
            setTags(offlineTags);
            setOfflineLib(true);
            setLoading(false);
            return;
          }
        }
      } catch {
        // Fall through to the error state below.
      }
      setError(e instanceof Error ? e.message : "Failed to load library.");
    } finally {
      setLoading(false);
    }
  }, [debouncedQ, tag, sort, showArchived, folder]);

  const refreshShared = useCallback(async () => {
    if (!multiUser) {
      setShared([]);
      return;
    }
    setSharedLoading(true);
    try {
      const res = await api.listSharedWithMe();
      setShared(res.shares);
    } catch {
      // Non-fatal: shared section stays empty.
    } finally {
      setSharedLoading(false);
    }
  }, [multiUser]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    void refreshShared();
  }, [refreshShared]);

  useEffect(() => {
    // Sync downloads/removals land while Settings is open above us.
    const onChanged = () => {
      void refresh();
      void refreshFolders();
      void refreshShared();
    };
    window.addEventListener("voxshelf:library-changed", onChanged);
    return () => window.removeEventListener("voxshelf:library-changed", onChanged);
  }, [refresh, refreshFolders, refreshShared]);

  useEffect(() => {
    void refreshFolders();
  }, [refreshFolders]);

  useEffect(() => {
    void refreshDeviceMap();
  }, [refreshDeviceMap]);

  const filtered = useMemo(
    () => (onDeviceOnly ? docs.filter((d) => deviceMap[d.id]) : docs),
    [docs, onDeviceOnly, deviceMap],
  );

  const unreadDocs = useMemo(
    () => filtered.filter((d) => progressPct(d) < 100),
    [filtered],
  );

  const activeQuery = debouncedQ || q.trim();
  const hasActiveFilters =
    activeQuery !== "" || tag !== "" || folder !== "";
  const folderName =
    folder === "unfiled"
      ? "Unfiled"
      : folders.find((f) => f.id === folder)?.name;

  function clearFilters() {
    setQ("");
    setDebouncedQ("");
    setTag("");
    setFolder("");
    setOnDeviceOnly(false);
  }

  function zeroResultsMessage(): string {
    if (activeQuery) return `No documents found matching '${activeQuery}'`;
    if (tag && folderName)
      return `No documents found tagged "${tag}" in ${folderName}`;
    if (tag) return `No documents found tagged "${tag}"`;
    if (folderName) return `No documents found in ${folderName}`;
    return "No documents found for these filters";
  }

  const onDeviceCount = useMemo(
    () => Object.keys(deviceMap).length,
    [deviceMap],
  );

  async function downloadToDevice(doc: DocumentSummary) {
    if (deviceProg[doc.id]) return;
    setDeviceProg((p) => ({ ...p, [doc.id]: { done: 0, total: 0, bytes: 0 } }));
    try {
      const detail = await api.getDocument(doc.id);
      await saveDocumentToDevice(detail, (done, total, bytes) => {
        setDeviceProg((p) => ({ ...p, [doc.id]: { done, total, bytes } }));
      });
      await refreshDeviceMap();
      toast.success(`"${doc.title}" saved to this device.`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Download to device failed.");
    } finally {
      setDeviceProg((p) => {
        const next = { ...p };
        delete next[doc.id];
        return next;
      });
    }
  }

  function removeFromDevice(doc: DocumentSummary) {
    setConfirmAction({
      title: "Remove offline download",
      message: `Remove "${doc.title}" from this device's offline storage? Your library document and server copy are kept.`,
      confirmLabel: "Remove download",
      onConfirm: async () => {
        try {
          await removeDocumentFromDevice(doc.id);
          await refreshDeviceMap();
          toast.info("Removed from this device.");
        } catch (e) {
          toast.error(e instanceof Error ? e.message : "Could not remove download.");
        }
      },
    });
  }

  function removeDoc(id: string, title: string) {
    setConfirmAction({
      title: "Delete document",
      message: `Delete "${title}"? This removes the document, progress, bookmarks, and any offline copy on this device. Cached audio is kept.`,
      confirmLabel: "Delete",
      onConfirm: async () => {
        setBusyId(id);
        try {
          await api.deleteDocument(id);
          await removeDocumentFromDevice(id).catch(() => {});
          await refreshDeviceMap();
          setDocs((d) => d.filter((x) => x.id !== id));
        } catch (e) {
          toast.error(e instanceof Error ? e.message : "Delete failed.");
        } finally {
          setBusyId(null);
        }
      },
    });
  }

  async function toggleArchive(doc: DocumentSummary) {
    setBusyId(doc.id);
    try {
      const updated = await api.updateDocument(doc.id, {
        isArchived: !doc.isArchived,
      });
      if (!showArchived && updated.isArchived) {
        setDocs((d) => d.filter((x) => x.id !== doc.id));
      } else {
        setDocs((d) => d.map((x) => (x.id === doc.id ? updated : x)));
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Update failed.");
    } finally {
      setBusyId(null);
    }
  }

  async function createFolder() {
    if (!newFolderName.trim()) return;
    setFolderBusy(true);
    try {
      const f = await api.createFolder(newFolderName.trim(), newFolderColor);
      setFolders((list) => [...list, f].sort((a, b) => a.name.localeCompare(b.name)));
      setNewFolderName("");
      setFolderModal(false);
      toast.success(`Folder "${f.name}" created.`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not create folder.");
    } finally {
      setFolderBusy(false);
    }
  }

  function removeFolder(id: string, name: string) {
    setConfirmAction({
      title: "Delete folder",
      message: `Delete folder "${name}"? Documents inside become unfiled.`,
      confirmLabel: "Delete folder",
      onConfirm: async () => {
        try {
          await api.deleteFolder(id);
          setFolders((list) => list.filter((f) => f.id !== id));
          if (folder === id) setFolder("");
          else void refreshFolders();
          void refresh();
        } catch (e) {
          toast.error(e instanceof Error ? e.message : "Could not delete folder.");
        }
      },
    });
  }

  async function moveDoc(doc: DocumentSummary, folderId: string | null) {
    setBusyId(doc.id);
    try {
      const updated = await api.updateDocument(doc.id, { folderId });
      const stillVisible =
        folder === "" ||
        (folder === "unfiled" ? updated.folderId === null : updated.folderId === folder);
      setDocs((d) =>
        stillVisible
          ? d.map((x) => (x.id === doc.id ? updated : x))
          : d.filter((x) => x.id !== doc.id),
      );
      void refreshFolders();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not move document.");
    } finally {
      setBusyId(null);
    }
  }

  function openEdit(doc: DocumentSummary) {
    setEditDoc(doc);
    setEditTitle(doc.title);
    setEditAuthor(doc.author ?? "");
    setEditTags(doc.tags.join(", "));
  }

  async function saveEdit() {
    if (!editDoc || !editTitle.trim()) return;
    setEditBusy(true);
    try {
      const updated = await api.updateDocument(editDoc.id, {
        title: editTitle.trim(),
        author: editAuthor.trim() || null,
        tags: editTags.split(",").map((t) => t.trim()).filter(Boolean),
      });
      setDocs((d) => d.map((x) => (x.id === editDoc.id ? updated : x)));
      setEditDoc(null);
      toast.success("Document details updated.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Update failed.");
    } finally {
      setEditBusy(false);
    }
  }

  function toggleSelect(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function cancelSelection() {
    setSelected(new Set());
    setSelectMode(false);
  }

  // Drop selected ids that are no longer in the list (deleted/moved away).
  useEffect(() => {
    setSelected((prev) => {
      if (prev.size === 0) return prev;
      const ids = new Set(docs.map((d) => d.id));
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (ids.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [docs]);

  async function moveSelected(folderId: string | null) {
    if (selected.size === 0 || batchBusy) return;
    setBatchBusy(true);
    try {
      const ids = [...selected];
      await Promise.all(ids.map((id) => api.updateDocument(id, { folderId })));
      setSelected(new Set());
      setSelectMode(false);
      await refresh();
      await refreshFolders();
      toast.success(`Moved ${ids.length} document${ids.length === 1 ? "" : "s"}.`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not move documents.");
    } finally {
      setBatchBusy(false);
    }
  }

  async function exportSelected() {
    if (selected.size === 0 || batchBusy) return;
    setBatchBusy(true);
    try {
      const ids = [...selected];
      const details = await Promise.all(ids.map((id) => api.getDocument(id)));
      downloadTextFile(
        `voxshelf-export-${ids.length}-doc${ids.length === 1 ? "" : "s"}.json`,
        JSON.stringify(details, null, 2),
        "application/json",
      );
      toast.success(`Exported ${ids.length} document${ids.length === 1 ? "" : "s"} as JSON.`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Export failed.");
    } finally {
      setBatchBusy(false);
    }
  }

  function deleteSelected() {
    if (selected.size === 0 || batchBusy) return;
    const n = selected.size;
    setConfirmAction({
      title: `Delete ${n} document${n === 1 ? "" : "s"}`,
      message: `Delete ${n} document${n === 1 ? "" : "s"}? This removes documents, progress, bookmarks, and offline copies on this device. Cached audio is kept.`,
      confirmLabel: `Delete ${n}`,
      onConfirm: async () => {
        setBatchBusy(true);
        try {
          const ids = [...selected];
          const results = await Promise.allSettled(
            ids.map((id) => api.deleteDocument(id)),
          );
          const removed = new Set(
            ids.filter((_, i) => results[i].status === "fulfilled"),
          );
          await Promise.all(
            [...removed].map((id) => removeDocumentFromDevice(id).catch(() => {})),
          );
          await refreshDeviceMap();
          const failed = ids.length - removed.size;
          setDocs((d) => d.filter((x) => !removed.has(x.id)));
          setSelected(new Set());
          setSelectMode(false);
          if (failed > 0) toast.error(`${failed} of ${n} deletes failed.`);
          else toast.success(`Deleted ${n} document${n === 1 ? "" : "s"}.`);
        } finally {
          setBatchBusy(false);
        }
      },
    });
  }

  function selectAllVisible() {
    setSelected(new Set(filtered.map((d) => d.id)));
  }

  function clearSelectedOnly() {
    setSelected(new Set());
  }

  async function trySampleDocument() {
    if (sampleBusy) return;
    setSampleBusy(true);
    try {
      const doc = await api.createDocument({
        title: SAMPLE_STORY_TITLE,
        text: SAMPLE_STORY_TEXT,
        sourceType: "paste",
        tags: ["sample"],
      });
      router.push(`/reader/${doc.id}`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not create sample document.");
      setSampleBusy(false);
    }
  }

  function dismissZeroKeyBanner() {
    setBannerDismissed(true);
    setUserItem("voxshelf_zerokey_banner_dismissed", "1");
  }

  function queueDoc(doc: DocumentSummary) {
    enqueueDocument(toQueueItem(doc));
    toast.success(`Added "${doc.title}" to queue`);
  }

  function queueSelected() {
    const docsToQueue = filtered.filter((d) => selected.has(d.id));
    if (docsToQueue.length === 0) return;
    enqueueMultiple(docsToQueue.map(toQueueItem));
    toast.success(
      `Queued ${docsToQueue.length} document${docsToQueue.length === 1 ? "" : "s"}.`,
    );
  }

  function playUnread() {
    const next = unreadDocs.slice(0, 10);
    if (next.length === 0) return;
    enqueueMultiple(next.map(toQueueItem));
    router.push(`/reader/${next[0].id}?autoplay=1`);
  }

  async function openSharedPreview(share: SharedDocumentSummary) {
    setPreviewShare(share);
    setPreviewText(null);
    setPreviewLoading(true);
    try {
      const res = await api.getSharedDocument(share.id);
      setPreviewText(res.document.sentences.map((s) => s.text).join("\n\n"));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not load preview.");
    } finally {
      setPreviewLoading(false);
    }
  }

  async function copySharedToLibrary(share: SharedDocumentSummary) {
    if (copyingId) return;
    setCopyingId(share.id);
    try {
      const res = await api.copySharedDocument(share.id);
      toast.success(`Copied "${res.document.title}" to your library.`);
      await refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Copy failed.");
    } finally {
      setCopyingId(null);
    }
  }

  async function exportDoc(doc: DocumentSummary, format: "txt" | "md") {
    setBusyId(doc.id);
    try {
      const detail = await api.getDocument(doc.id);
      const body = detail.sentences.map((s) => s.text).join(format === "md" ? "\n\n" : " ");
      const text =
        format === "md"
          ? `# ${detail.title}\n\n${detail.author ? `*${detail.author}*\n\n` : ""}${body}\n`
          : `${detail.title}\n${detail.author || ""}\n\n${body}\n`;
      downloadTextFile(
        safeFilename(detail.title, format),
        text,
        format === "md" ? "text/markdown" : "text/plain",
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Export failed.");
    } finally {
      setBusyId(null);
    }
  }

  function hasFiles(e: React.DragEvent): boolean {
    return Array.from(e.dataTransfer.types).includes("Files");
  }

  return (
    <div
      className={`relative ${selectMode || selected.size > 0 ? "pb-28 pt-5" : "pt-5"}`}
      onDragEnter={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        dragDepth.current += 1;
        setLibDragOver(true);
      }}
      onDragOver={(e) => {
        if (hasFiles(e)) e.preventDefault();
      }}
      onDragLeave={(e) => {
        if (!hasFiles(e)) return;
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setLibDragOver(false);
      }}
      onDrop={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        dragDepth.current = 0;
        setLibDragOver(false);
        const file = e.dataTransfer.files?.[0];
        if (file) openImport("upload", file);
      }}
    >
      {libDragOver && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-emerald-600/10 p-4 dark:bg-emerald-500/10">
          <div className="flex flex-col items-center gap-3 rounded-2xl border-2 border-dashed border-emerald-500 bg-white/95 px-10 py-12 text-center shadow-xl dark:bg-zinc-900/95">
            <span className="flex h-14 w-14 items-center justify-center rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">
              <Plus size={28} strokeWidth={2.5} />
            </span>
            <p className="text-lg font-semibold">Drop file to import to VoxShelf</p>
            <p className="text-sm text-zinc-500 dark:text-zinc-400">
              PDF · EPUB · DOCX · TXT · MD · Images
            </p>
          </div>
        </div>
      )}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-bold tracking-tight sm:text-2xl">Library</h1>
        <span className="rounded-full bg-zinc-200 px-2 py-0.5 text-xs font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
          {docs.length}
        </span>
        <div className="ml-auto flex items-center gap-1">
          <button
            onClick={() => {
              if (selectMode) cancelSelection();
              else setSelectMode(true);
            }}
            aria-pressed={selectMode}
            className={`flex min-h-[44px] items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
              selectMode
                ? "border-emerald-500 text-emerald-700 dark:text-emerald-400"
                : "border-zinc-300 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
            }`}
            title="Select multiple documents for batch actions"
          >
            {selectMode ? "Done" : "Select"}
          </button>
          <button
            onClick={openTutorial}
            className="flex min-h-[44px] items-center gap-1.5 rounded-lg border border-zinc-300 px-2.5 py-1.5 text-xs font-medium text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
            title="Product Guide & Tutorial"
            aria-label="Product Guide & Tutorial"
          >
            <HelpCircle size={15} />
            <span className="hidden sm:inline">Guide</span>
          </button>
          <button
            onClick={openStats}
            className="flex min-h-[44px] items-center gap-1.5 rounded-lg border border-zinc-300 px-2.5 py-1.5 text-xs font-medium text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
            title="Reading stats, streaks and history"
          >
            <BarChart3 size={15} />
            <span className="hidden sm:inline">Reading Stats</span>
          </button>
          <button
            onClick={() => {
              setView("grid");
              setUserItem("vs-library-view", "grid");
            }}
            className={`flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg p-2 ${view === "grid" ? "bg-zinc-200 dark:bg-zinc-800" : "text-zinc-500 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800"}`}
            aria-label="Grid view"
            title="Grid view"
          >
            <LayoutGrid size={17} />
          </button>
          <button
            onClick={() => {
              setView("list");
              setUserItem("vs-library-view", "list");
            }}
            className={`flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg p-2 ${view === "list" ? "bg-zinc-200 dark:bg-zinc-800" : "text-zinc-500 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800"}`}
            aria-label="List view"
            title="List view"
          >
            <List size={17} />
          </button>
        </div>
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-1.5">
        <div
          className="flex items-center gap-1.5 overflow-x-auto pb-1"
          role="tablist"
          aria-label="Folders"
        >
          <button
            type="button"
            onClick={() => setFolder("")}
            role="tab"
            aria-selected={folder === ""}
            className={`flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium ${
              folder === ""
                ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                : "bg-zinc-200 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
            }`}
          >
            All Documents
          </button>
          <button
            type="button"
            onClick={() => setFolder(folder === "unfiled" ? "" : "unfiled")}
            role="tab"
            aria-selected={folder === "unfiled"}
            className={`flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium ${
              folder === "unfiled"
                ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                : "bg-zinc-200 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
            }`}
          >
            Unfiled
          </button>
          {folders.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFolder(folder === f.id ? "" : f.id)}
              role="tab"
              aria-selected={folder === f.id}
              className={`flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium ${
                folder === f.id
                  ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                  : "bg-zinc-200 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
              }`}
            >
              <FolderIcon size={13} style={{ color: f.color || undefined }} />
              {f.name}
              {typeof f.documentCount === "number" && (
                <span className="opacity-60">({f.documentCount})</span>
              )}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => setOnDeviceOnly((v) => !v)}
          aria-pressed={onDeviceOnly}
          className={`flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium ${
            onDeviceOnly
              ? "bg-emerald-600 text-white dark:bg-emerald-500 dark:text-zinc-950"
              : "bg-zinc-200 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
          }`}
          title="Show only books stored on this device"
        >
          <Smartphone size={13} />
          On Device
          {onDeviceCount > 0 && (
            <span className="opacity-70">({onDeviceCount})</span>
          )}
        </button>
        {folder && folder !== "unfiled" && folders.some((f) => f.id === folder) && (
          <button
            type="button"
            onClick={() => {
              const active = folders.find((f) => f.id === folder);
              if (active) removeFolder(active.id, active.name);
            }}
            className="flex min-h-[44px] shrink-0 items-center gap-1 rounded-full border border-red-200 px-3 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50 dark:border-red-900 dark:text-red-400 dark:hover:bg-red-950/50"
            aria-label={`Delete folder "${folders.find((f) => f.id === folder)?.name ?? ""}"`}
            title="Delete selected folder"
          >
            <Trash2 size={13} />
            <span>Delete folder</span>
          </button>
        )}
        <button
          type="button"
          onClick={() => setFolderModal(true)}
          className="flex min-h-[44px] shrink-0 items-center gap-1 rounded-full border border-dashed border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-500 hover:border-emerald-500 hover:text-emerald-700 dark:border-zinc-700 dark:text-zinc-400 dark:hover:text-emerald-400"
        >
          <FolderPlus size={13} /> New Folder
        </button>
      </div>

      <div className="mb-3 flex flex-col gap-2 sm:flex-row">
        <div className="relative flex-1">
          <Search
            size={16}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400"
          />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search title, author, tags…"
            className="min-h-[44px] w-full rounded-lg border border-zinc-300 py-2 pl-9 pr-9 text-sm outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 dark:border-zinc-700 dark:bg-zinc-900"
          />
          {q && (
            <button
              onClick={() => {
                setQ("");
                setDebouncedQ("");
              }}
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-1.5 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
              aria-label="Clear search"
              title="Clear search"
            >
              <X size={16} />
            </button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={sort}
            onChange={(e) => {
              const next = e.target.value;
              setSort(next);
              setUserItem("vs-library-sort", next);
            }}
            className="min-h-[44px] rounded-lg border border-zinc-300 px-2 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900"
            aria-label="Sort"
          >
            <option value="updated">Recently Read / Updated</option>
            <option value="created">Date Added (Newest first)</option>
            <option value="title">Title (A → Z)</option>
            <option value="length-desc">Length (Longest first)</option>
            <option value="length-asc">Length (Shortest first)</option>
          </select>
          <button
            type="button"
            onClick={() => setShowArchived((v) => !v)}
            aria-pressed={showArchived}
            aria-label="Show archived documents"
            className={`flex min-h-[44px] items-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-medium ${
              showArchived
                ? "border-emerald-500 text-emerald-700 dark:text-emerald-400"
                : "border-zinc-300 text-zinc-600 dark:border-zinc-700 dark:text-zinc-300"
            }`}
            title="Show archived documents"
          >
            <Archive size={15} />
            <span className="hidden sm:inline">Archived</span>
          </button>
          {unreadDocs.length > 0 && (
            <button
              type="button"
              onClick={playUnread}
              className="flex min-h-[44px] items-center gap-1.5 rounded-lg border border-emerald-500 px-3.5 py-2 text-sm font-semibold text-emerald-700 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-950/40"
              title={`Queue ${Math.min(10, unreadDocs.length)} unread document${Math.min(10, unreadDocs.length) === 1 ? "" : "s"} and start listening`}
            >
              <Play size={15} />
              <span>Play Unread</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setBatchStudioOpen(true)}
            aria-label="Batch Audiobooks"
            className="flex min-h-[44px] items-center gap-1.5 rounded-lg border border-zinc-300 px-3.5 py-2 text-sm font-semibold text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
            title="Convert multiple books into audiobooks"
          >
            <Headphones size={15} />
            <span className="hidden sm:inline">Batch Audiobooks</span>
          </button>
          <button
            type="button"
            onClick={() => openImport()}
            className="flex min-h-[44px] items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-sm font-semibold text-white shadow-sm hover:bg-emerald-700 active:scale-95 transition dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
            title="Import document (I)"
            aria-label="Import document"
          >
            <Plus size={16} strokeWidth={2.5} />
            <span>Import</span>
          </button>
        </div>
      </div>

      {hasKey === false && !bannerDismissed && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs text-emerald-950 dark:border-emerald-900/70 dark:bg-emerald-950/30 dark:text-emerald-200">
          <div className="flex min-w-0 items-center gap-2">
            <Sparkles size={15} className="shrink-0 text-emerald-600 dark:text-emerald-400" />
            <span>
              <strong>Local / zero-key mode ready:</strong> read, listen with device/local TTS, and scan offline without an API key. Add a Gemini key anytime for 30 AI voices &amp; study tools.
            </span>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => openSettings()}
              className="flex min-h-[44px] items-center gap-1 rounded-lg border border-emerald-300 bg-white px-2.5 font-semibold text-emerald-800 hover:bg-emerald-100 sm:min-h-0 sm:py-1.5 dark:border-emerald-800 dark:bg-zinc-900 dark:text-emerald-300 dark:hover:bg-emerald-950"
            >
              <Settings size={13} />
              Open Settings
            </button>
            <button
              type="button"
              onClick={dismissZeroKeyBanner}
              className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-emerald-700 hover:bg-emerald-100 sm:min-h-[32px] sm:min-w-[32px] dark:text-emerald-300 dark:hover:bg-emerald-900/50"
              aria-label="Dismiss local mode notice"
              title="Dismiss"
            >
              <X size={15} />
            </button>
          </div>
        </div>
      )}

      {offlineLib && (
        <div className="mb-3 rounded-lg bg-amber-100 px-3 py-2 text-xs font-medium text-amber-900 dark:bg-amber-950/60 dark:text-amber-300">
          Server unreachable — showing books stored on this device. Reading
          and listening work fully offline.
        </div>
      )}

      {tags.length > 0 && (
        <div className="mb-4 flex gap-1.5 overflow-x-auto pb-1">
          <button
            onClick={() => setTag("")}
            className={`shrink-0 rounded-full px-3 py-1 text-xs font-medium ${
              tag === ""
                ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                : "bg-zinc-200 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
            }`}
          >
            All
          </button>
          {tags.map((t) => (
            <button
              key={t}
              onClick={() => setTag(tag === t ? "" : t)}
              className={`shrink-0 rounded-full px-3 py-1 text-xs font-medium ${
                tag === t
                  ? "bg-emerald-600 text-white dark:bg-emerald-500 dark:text-zinc-950"
                  : "bg-zinc-200 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
              }`}
            >
              {t}
            </button>
          ))}
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center gap-2 py-16 text-sm text-zinc-500">
          <Loader2 className="animate-spin" size={18} /> Loading library…
        </div>
      ) : error ? (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-6 text-center text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
          {error}{" "}
          <button onClick={() => void refresh()} className="font-semibold underline">
            Retry
          </button>
        </div>
      ) : filtered.length === 0 ? (
        hasActiveFilters ? (
          <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-zinc-300 px-4 py-14 text-center dark:border-zinc-700">
            <Search size={32} className="text-zinc-400" />
            <div>
              <p className="font-semibold">{zeroResultsMessage()}</p>
              <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
                Try a different search, or clear every filter to see the full
                library again.
              </p>
            </div>
            <button
              onClick={clearFilters}
              className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
            >
              Clear Filters
            </button>
          </div>
        ) : onDeviceOnly ? (
          <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-zinc-300 px-4 py-14 text-center dark:border-zinc-700">
            <Smartphone size={32} className="text-zinc-400" />
            <div>
              <p className="font-semibold">No books on this device yet</p>
              <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
                Use “Download to Device” on any book to read and listen
                with no network connection.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setOnDeviceOnly(false)}
              className="min-h-[44px] rounded-lg bg-zinc-900 px-4 py-2 text-sm font-semibold text-white hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-white"
            >
              Show all documents
            </button>
          </div>
        ) : showArchived ? (
          <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-zinc-300 px-4 py-14 text-center dark:border-zinc-700">
            <Archive size={32} className="text-zinc-400" />
            <div>
              <p className="font-semibold">No archived documents</p>
              <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
                Documents you archive will appear here.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowArchived(false)}
              className="min-h-[44px] rounded-lg bg-zinc-900 px-4 py-2 text-sm font-semibold text-white hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-white"
            >
              Back to library
            </button>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-zinc-300 px-4 py-14 text-center dark:border-zinc-700">
            <BookOpen size={32} className="text-zinc-400" />
            <div>
              <p className="font-semibold">Your library is empty</p>
              <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
                Import a PDF, article, scan or paste text to start listening.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => openImport()}
                className="flex min-h-[44px] items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
              >
                <Plus size={16} /> Import something
              </button>
              <button
                type="button"
                onClick={() => void trySampleDocument()}
                disabled={sampleBusy}
                className="flex min-h-[44px] items-center gap-1.5 rounded-lg border border-emerald-500 px-4 py-2 text-sm font-semibold text-emerald-700 hover:bg-emerald-50 disabled:opacity-50 dark:text-emerald-400 dark:hover:bg-emerald-950/40"
              >
                {sampleBusy ? <Loader2 size={16} className="animate-spin" /> : <Sparkles size={16} />}
                Try sample document
              </button>
              <button
                type="button"
                onClick={openTutorial}
                className="flex min-h-[44px] items-center gap-1.5 rounded-lg border border-zinc-300 px-4 py-2 text-sm font-semibold text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                <BookOpen size={16} /> Quickstart Guide
              </button>
            </div>
          </div>
        )
      ) : (
        <div
          className={
            view === "grid"
              ? "grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3"
              : "flex flex-col gap-2"
          }
        >
          {filtered.map((doc) => {
            const badge = sourceBadge(doc.sourceType);
            const pct = progressPct(doc);
            return (
              <article
                key={doc.id}
                className={`group rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900 ${
                  selected.has(doc.id) ? "border-emerald-500 ring-1 ring-emerald-500" : ""
                }${
                  view === "list" ? "sm:flex sm:items-center sm:gap-4" : ""
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    {selectMode && (
                      <input
                        type="checkbox"
                        checked={selected.has(doc.id)}
                        onChange={() => toggleSelect(doc.id)}
                        className="h-5 w-5 shrink-0 cursor-pointer accent-emerald-600"
                        aria-label={`Select "${doc.title}"`}
                      />
                    )}
                    <span className="flex shrink-0 items-center gap-1 rounded-full bg-zinc-100 px-2 py-0.5 text-[11px] font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                      {badge.icon}
                      {badge.label}
                    </span>
                    {(doc.originalAudioUrl || doc.sourceType === "audio-recording" || doc.sourceType === "voice-note") && doc.sourceType !== "audio-recording" && (
                      <span className="flex shrink-0 items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
                        <Mic size={11} />
                        Audio
                      </span>
                    )}
                    {doc.audioNotes && (
                      <span className="flex shrink-0 items-center gap-1 rounded-full bg-cyan-100 px-2 py-0.5 text-[11px] font-semibold text-cyan-800 dark:bg-cyan-950 dark:text-cyan-300">
                        <StickyNote size={11} />
                        Notes
                      </span>
                    )}
                    {doc.isArchived && (
                      <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-950 dark:text-amber-300">
                        Archived
                      </span>
                    )}
                    {doc.folderId && (
                      <span className="flex items-center gap-1 rounded-full bg-zinc-100 px-2 py-0.5 text-[11px] font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                        <FolderIcon
                          size={11}
                          style={{ color: folders.find((f) => f.id === doc.folderId)?.color || undefined }}
                        />
                        {folders.find((f) => f.id === doc.folderId)?.name || "Folder"}
                      </span>
                    )}
                    {doc.prerenderPct === 100 ? (
                      <span
                        className="flex shrink-0 items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300"
                        title="All sentences have cached audio — ready for offline listening"
                      >
                        <Zap size={11} /> Offline Ready
                      </span>
                    ) : typeof doc.prerenderPct === "number" && doc.prerenderPct > 0 ? (
                      <span
                        className="flex shrink-0 items-center gap-1 rounded-full bg-zinc-100 px-2 py-0.5 text-[11px] font-medium tabular-nums text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300"
                        title={`${doc.prerenderPct}% of sentences have cached audio`}
                      >
                        <Zap size={11} /> {doc.prerenderPct}%
                      </span>
                    ) : null}
                    <span className="ml-auto shrink-0 text-[11px] text-zinc-400">
                      {timeAgo(doc.updatedAt)}
                    </span>
                  </div>
                  <button
                    onClick={() => router.push(`/reader/${doc.id}`)}
                    className="mt-1.5 block w-full truncate text-left text-[15px] font-semibold hover:text-emerald-700 dark:hover:text-emerald-400"
                    title={doc.title}
                  >
                    {doc.title}
                  </button>
                  <p className="truncate text-xs text-zinc-500 dark:text-zinc-400">
                    {doc.author || doc.voice} · {doc.wordCount.toLocaleString()} words ·{" "}
                    {doc.sentenceCount.toLocaleString()} sentences
                  </p>
                  <span
                    className="mt-1.5 inline-flex items-center rounded-full bg-zinc-100 px-2 py-0.5 text-[11px] font-medium tabular-nums text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300"
                    title={`Estimated listening time remaining at ${doc.speed.toFixed(1)}x speed`}
                  >
                    {readingTimeBadge(doc)}
                  </span>
                  {doc.tags.length > 0 && (
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      {doc.tags.slice(0, 4).map((t) => (
                        <button
                          key={t}
                          onClick={() => setTag(t)}
                          className="rounded bg-zinc-100 px-1.5 py-0.5 text-[11px] text-zinc-600 hover:bg-zinc-200 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-700"
                        >
                          {t}
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="mt-2 flex items-center gap-2">
                    <div
                      className="h-1.5 flex-1 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800"
                      role="progressbar"
                      aria-valuenow={pct}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-label="Reading progress"
                    >
                      <div
                        className="h-full rounded-full bg-emerald-500"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <span
                      className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums ${
                        pct >= 100
                          ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300"
                          : pct > 0
                            ? "bg-sky-100 text-sky-800 dark:bg-sky-950/70 dark:text-sky-300"
                            : "bg-zinc-100 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400"
                      }`}
                      title={`Sentence ${doc.progressSentenceIndex + 1} of ${doc.sentenceCount}`}
                    >
                      {pct >= 100 ? "✓ Finished" : pct > 0 ? `${pct}% read` : "○ New"}
                    </span>
                  </div>
                  <div className="mt-1.5">
                    {deviceProg[doc.id] ? (
                      <span
                        className="inline-flex min-h-[36px] items-center gap-1 rounded-full bg-sky-100 px-2.5 py-0.5 text-[11px] font-medium tabular-nums text-sky-800 dark:bg-sky-950/70 dark:text-sky-300"
                        aria-live="polite"
                      >
                        <Loader2 size={11} className="animate-spin" />
                        <Smartphone size={11} />
                        {deviceProg[doc.id].done.toLocaleString()}/
                        {deviceProg[doc.id].total.toLocaleString()} clips (
                        {formatBytes(deviceProg[doc.id].bytes)})
                      </span>
                    ) : deviceMap[doc.id] ? (
                      <button
                        type="button"
                        onClick={() => removeFromDevice(doc)}
                        className="inline-flex min-h-[44px] items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-1 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-200 sm:min-h-0 sm:py-0.5 dark:bg-emerald-950/70 dark:text-emerald-300 dark:hover:bg-emerald-900"
                        title={`Saved on this device (${formatBytes(deviceMap[doc.id].bytes)}) — click to remove`}
                      >
                        <Smartphone size={11} />
                        On Device ({formatBytes(deviceMap[doc.id].bytes)}) ·{" "}
                        <X size={11} />
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void downloadToDevice(doc)}
                        disabled={offlineLib}
                        className="inline-flex min-h-[44px] items-center gap-1 rounded-full bg-zinc-100 px-2.5 py-1 text-[11px] font-medium text-zinc-600 hover:bg-sky-100 hover:text-sky-800 disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-0 sm:py-0.5 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:bg-sky-950 dark:hover:text-sky-300"
                        title={
                          offlineLib
                            ? "Reconnect to download this book to the device"
                            : "Download book + audio to this device"
                        }
                      >
                        <Smartphone size={11} />
                        Download to Device
                      </button>
                    )}
                  </div>
                </div>
                <div
                  className={`mt-3 flex flex-wrap items-center gap-1 sm:mt-0 ${
                    view === "grid" ? "border-t border-zinc-100 pt-2 dark:border-zinc-800" : "shrink-0 sm:border-0 sm:pt-0"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => router.push(`/reader/${doc.id}`)}
                    className="flex min-h-[44px] items-center rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
                  >
                    {pct > 0 && pct < 100 ? "Resume" : pct >= 100 ? "Replay" : "Read"}
                  </button>
                  {folders.length > 0 && (
                    <select
                      value={doc.folderId || ""}
                      onChange={(e) => void moveDoc(doc, e.target.value || null)}
                      disabled={busyId === doc.id}
                      className="max-w-28 min-h-[44px] rounded-lg border border-zinc-200 px-1 py-1.5 text-xs text-zinc-500 disabled:opacity-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400"
                      title="Move to folder"
                      aria-label={`Move "${doc.title}" to folder`}
                    >
                      <option value="">Unfiled</option>
                      {folders.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.name}
                        </option>
                      ))}
                    </select>
                  )}
                  <button
                    type="button"
                    onClick={() => openEdit(doc)}
                    disabled={busyId === doc.id}
                    className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 disabled:opacity-50 dark:text-zinc-400 dark:hover:bg-zinc-800"
                    title="Edit details"
                    aria-label={`Edit details for "${doc.title}"`}
                  >
                    <Pencil size={16} />
                  </button>
                  <button
                    type="button"
                    onClick={() => queueDoc(doc)}
                    disabled={busyId === doc.id}
                    className={`flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg p-1.5 disabled:opacity-50 ${
                      queuedIds.has(doc.id)
                        ? "text-emerald-600 hover:bg-emerald-100 dark:text-emerald-400 dark:hover:bg-emerald-950"
                        : "text-zinc-500 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800"
                    }`}
                    title="Add to listening queue"
                    aria-label={`Add "${doc.title}" to listening queue`}
                    aria-pressed={queuedIds.has(doc.id)}
                  >
                    <ListPlus size={16} />
                  </button>
                  <div className="relative" data-card-menu>
                    <button
                      type="button"
                      onClick={() =>
                        setOpenMenuId((cur) => (cur === doc.id ? null : doc.id))
                      }
                      disabled={busyId === doc.id}
                      aria-haspopup="menu"
                      aria-expanded={openMenuId === doc.id}
                      aria-label={`More actions for "${doc.title}"`}
                      title="More actions"
                      className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 disabled:opacity-50 dark:text-zinc-400 dark:hover:bg-zinc-800"
                    >
                      {busyId === doc.id ? (
                        <Loader2 size={16} className="animate-spin" />
                      ) : (
                        <MoreHorizontal size={16} />
                      )}
                    </button>
                    {openMenuId === doc.id && (
                      <div
                        role="menu"
                        aria-label={`Actions for "${doc.title}"`}
                        className="absolute right-0 bottom-full z-30 mb-1 w-48 overflow-hidden rounded-xl border border-zinc-200 bg-white py-1 shadow-xl dark:border-zinc-700 dark:bg-zinc-900"
                      >
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setOpenMenuId(null);
                            setPrerenderDoc(doc);
                          }}
                          className="flex min-h-[44px] w-full items-center gap-2 px-3 text-left text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                        >
                          <Zap size={15} className="text-amber-600 dark:text-amber-400" />
                          Pre-render audio
                        </button>
                        {multiUser && (
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setOpenMenuId(null);
                              setShareDoc(doc);
                            }}
                            className="flex min-h-[44px] w-full items-center gap-2 px-3 text-left text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                          >
                            <Share2 size={15} />
                            Share
                          </button>
                        )}
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setOpenMenuId(null);
                            void exportDoc(doc, "txt");
                          }}
                          className="flex min-h-[44px] w-full items-center gap-2 px-3 text-left text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                        >
                          <Download size={15} />
                          Export as .txt
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setOpenMenuId(null);
                            void toggleArchive(doc);
                          }}
                          className="flex min-h-[44px] w-full items-center gap-2 px-3 text-left text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                        >
                          <Archive size={15} />
                          {doc.isArchived ? "Unarchive" : "Archive"}
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setOpenMenuId(null);
                            removeDoc(doc.id, doc.title);
                          }}
                          className="flex min-h-[44px] w-full items-center gap-2 px-3 text-left text-xs font-medium text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/50"
                        >
                          <Trash2 size={15} />
                          Delete
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {multiUser && (
        <section aria-label="Shared with me" className="mt-8">
          <button
            type="button"
            onClick={() => setSharedOpen((v) => !v)}
            aria-expanded={sharedOpen}
            className="flex min-h-[44px] items-center gap-2 text-base font-bold tracking-tight"
          >
            <Users size={17} />
            Shared with me
            <span className="rounded-full bg-zinc-200 px-2 py-0.5 text-xs font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
              {shared.length}
            </span>
            <ChevronDown
              size={16}
              className={`text-zinc-400 transition-transform ${sharedOpen ? "rotate-180" : ""}`}
            />
          </button>
          {sharedOpen &&
            (sharedLoading ? (
              <p className="flex items-center gap-2 py-4 text-sm text-zinc-500">
                <Loader2 size={15} className="animate-spin" /> Loading shared
                documents…
              </p>
            ) : shared.length === 0 ? (
              <p className="rounded-xl border border-dashed border-zinc-300 px-4 py-6 text-center text-sm text-zinc-500 dark:border-zinc-700 dark:text-zinc-400">
                Nothing has been shared with you yet.
              </p>
            ) : (
              <ul className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {shared.map((share) => (
                  <li
                    key={share.id}
                    className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900"
                  >
                    <p className="truncate text-[15px] font-semibold" title={share.title}>
                      {share.title}
                    </p>
                    <p className="mt-0.5 truncate text-xs text-zinc-500 dark:text-zinc-400">
                      @{share.ownerUsername} ·{" "}
                      {share.wordCount.toLocaleString()} words
                    </p>
                    <div className="mt-2.5 flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        onClick={() => void openSharedPreview(share)}
                        className="flex min-h-[44px] items-center rounded-lg border border-zinc-300 px-3 py-1.5 text-xs font-semibold hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
                      >
                        Preview
                      </button>
                      <button
                        type="button"
                        onClick={() => void copySharedToLibrary(share)}
                        disabled={copyingId === share.id}
                        className="flex min-h-[44px] items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
                      >
                        {copyingId === share.id && (
                          <Loader2 size={13} className="animate-spin" />
                        )}
                        Copy to library
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            ))}
        </section>
      )}

      <footer className="mt-12 flex flex-col items-center justify-between gap-3 border-t border-zinc-200 pt-6 pb-12 text-xs text-zinc-500 sm:flex-row dark:border-zinc-800 dark:text-zinc-400">
        <p>
          VoxShelf — Open-source AI speech reader · Licensed under GNU AGPLv3
        </p>
        <a
          href="https://github.com/techguyowen/voxshelf"
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center gap-1.5 font-medium text-zinc-700 hover:text-emerald-600 dark:text-zinc-300 dark:hover:text-emerald-400"
        >
          <Github size={14} />
          GitHub Repository
        </a>
      </footer>

      {folderModal && (
        <Modal title="New Folder" onClose={() => setFolderModal(false)}>
          <div className="space-y-4">
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-zinc-600 dark:text-zinc-300">
                Folder name
              </span>
              <input
                autoFocus
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void createFolder();
                }}
                placeholder="e.g. Research papers"
                maxLength={100}
                className="w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 dark:border-zinc-700 dark:bg-zinc-900"
              />
            </label>
            <div>
              <span className="mb-1.5 block text-xs font-medium text-zinc-600 dark:text-zinc-300">
                Folder color
              </span>
              <div className="flex gap-2">
                {FOLDER_COLORS.map((c) => (
                  <button
                    key={c}
                    onClick={() => setNewFolderColor(c)}
                    aria-label={`Folder color ${c}`}
                    aria-pressed={newFolderColor === c}
                    className={`h-8 w-8 rounded-full border-2 transition-transform ${
                      newFolderColor === c
                        ? "border-zinc-900 scale-110 dark:border-white"
                        : "border-transparent hover:scale-105"
                    }`}
                    style={{ backgroundColor: c }}
                  />
                ))}
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setFolderModal(false)}
                className="rounded-lg px-4 py-2 text-sm font-medium text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                Cancel
              </button>
              <button
                onClick={() => void createFolder()}
                disabled={folderBusy || !newFolderName.trim()}
                className="flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
              >
                {folderBusy && <Loader2 size={14} className="animate-spin" />}
                Create folder
              </button>
            </div>
          </div>
        </Modal>
      )}

      {editDoc && (
        <Modal title="Edit Details" onClose={() => setEditDoc(null)}>
          <div className="space-y-4">
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-zinc-600 dark:text-zinc-300">
                Title
              </span>
              <input
                autoFocus
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
                maxLength={300}
                className="w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 dark:border-zinc-700 dark:bg-zinc-900"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-zinc-600 dark:text-zinc-300">
                Author
              </span>
              <input
                value={editAuthor}
                onChange={(e) => setEditAuthor(e.target.value)}
                placeholder="Unknown author"
                maxLength={300}
                className="w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 dark:border-zinc-700 dark:bg-zinc-900"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-zinc-600 dark:text-zinc-300">
                Tags (comma-separated)
              </span>
              <input
                value={editTags}
                onChange={(e) => setEditTags(e.target.value)}
                placeholder="e.g. fiction, favorites"
                className="w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 dark:border-zinc-700 dark:bg-zinc-900"
              />
            </label>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setEditDoc(null)}
                className="rounded-lg px-4 py-2 text-sm font-medium text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                Cancel
              </button>
              <button
                onClick={() => void saveEdit()}
                disabled={editBusy || !editTitle.trim()}
                className="flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
              >
                {editBusy && <Loader2 size={14} className="animate-spin" />}
                Save changes
              </button>
            </div>
          </div>
        </Modal>
      )}

      {prerenderDoc && (
        <PrerenderModal
          docId={prerenderDoc.id}
          title={prerenderDoc.title}
          currentIdx={prerenderDoc.progressSentenceIndex}
          onClose={() => {
            setPrerenderDoc(null);
            void refresh();
          }}
        />
      )}

      {shareDoc && (
        <ShareModal doc={shareDoc} onClose={() => setShareDoc(null)} />
      )}

      {previewShare && (
        <Modal
          title={previewShare.title}
          onClose={() => {
            setPreviewShare(null);
            setPreviewText(null);
          }}
        >
          <p className="mb-3 text-xs text-zinc-500 dark:text-zinc-400">
            Shared by @{previewShare.ownerUsername} ·{" "}
            {previewShare.wordCount.toLocaleString()} words · read-only preview
          </p>
          {previewLoading ? (
            <p className="flex items-center gap-2 py-6 text-sm text-zinc-500">
              <Loader2 size={15} className="animate-spin" /> Loading preview…
            </p>
          ) : previewText ? (
            <div className="max-h-[50vh] overflow-y-auto whitespace-pre-wrap text-sm leading-relaxed text-zinc-800 dark:text-zinc-200">
              {previewText}
            </div>
          ) : (
            <p className="py-6 text-center text-sm text-zinc-500">
              Could not load preview.
            </p>
          )}
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => void copySharedToLibrary(previewShare)}
              disabled={copyingId === previewShare.id}
              className="flex min-h-[44px] items-center gap-1 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
            >
              {copyingId === previewShare.id && (
                <Loader2 size={14} className="animate-spin" />
              )}
              Copy to library
            </button>
          </div>
        </Modal>
      )}

      {batchStudioOpen && (
        <BatchAudiobookModal
          existingDocs={docs}
          onCreatedDocs={() => void refresh()}
          onClose={() => setBatchStudioOpen(false)}
        />
      )}

      {(selectMode || selected.size > 0) && (
        <div className="pointer-events-none fixed inset-x-0 bottom-4 z-40 flex justify-center px-4">
          <div
            className="pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-2 rounded-2xl border border-zinc-200 bg-white/95 px-3 py-2 shadow-xl backdrop-blur animate-fade-up dark:border-zinc-700 dark:bg-zinc-900/95"
            role="toolbar"
            aria-label="Batch actions for selected documents"
          >
            <span className="rounded-full bg-zinc-900 px-2.5 py-1 text-xs font-semibold tabular-nums text-white dark:bg-zinc-100 dark:text-zinc-900">
              {selected.size} selected
            </span>
            <button
              type="button"
              onClick={
                selected.size > 0 && selected.size >= filtered.length
                  ? clearSelectedOnly
                  : selectAllVisible
              }
              disabled={batchBusy || filtered.length === 0}
              className="flex min-h-[44px] items-center gap-1 rounded-lg border border-zinc-300 px-2.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              {selected.size > 0 && selected.size >= filtered.length
                ? "Clear"
                : "Select all"}
            </button>
            <label className="flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-lg border border-zinc-300 px-2.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800">
              <FolderIcon size={14} />
              <select
                value=""
                disabled={batchBusy || selected.size === 0}
                onChange={(e) => {
                  void moveSelected(e.target.value || null);
                  e.target.value = "";
                }}
                className="cursor-pointer bg-transparent outline-none disabled:cursor-not-allowed dark:bg-zinc-900"
                aria-label="Move selected to folder"
              >
                <option value="" disabled>
                  Move to Folder
                </option>
                <option value="">Unfiled</option>
                {folders.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              onClick={() => void exportSelected()}
              disabled={batchBusy || selected.size === 0}
              className="flex min-h-[44px] items-center gap-1.5 rounded-lg border border-zinc-300 px-2.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              {batchBusy ? (
                <Loader2 size={14} className="animate-spin" />
              ) : (
                <Download size={14} />
              )}
              Export Selected (.json)
            </button>
            <button
              type="button"
              onClick={queueSelected}
              disabled={batchBusy || selected.size === 0}
              className="flex min-h-[44px] items-center gap-1.5 rounded-lg border border-zinc-300 px-2.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              <ListPlus size={14} />
              Queue Selected
            </button>
            <button
              type="button"
              onClick={deleteSelected}
              disabled={batchBusy || selected.size === 0}
              className="flex min-h-[44px] items-center gap-1.5 rounded-lg border border-red-200 px-2.5 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50 disabled:opacity-50 dark:border-red-900 dark:text-red-400 dark:hover:bg-red-950/50"
            >
              <Trash2 size={14} />
              Delete Selected
            </button>
            <button
              type="button"
              onClick={cancelSelection}
              className="flex min-h-[44px] items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-zinc-500 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800"
              aria-label="Cancel selection"
            >
              <X size={14} />
              Cancel
            </button>
          </div>
        </div>
      )}

      {confirmAction && (
        <Modal
          title={confirmAction.title}
          onClose={() => {
            if (!confirmBusy) setConfirmAction(null);
          }}
        >
          <div className="space-y-4">
            <p className="text-sm text-zinc-600 dark:text-zinc-300">
              {confirmAction.message}
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmAction(null)}
                disabled={confirmBusy}
                className="min-h-[44px] rounded-lg px-4 py-2 text-sm font-medium text-zinc-600 hover:bg-zinc-100 disabled:opacity-50 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={confirmBusy}
                onClick={async () => {
                  setConfirmBusy(true);
                  try {
                    await confirmAction.onConfirm();
                    setConfirmAction(null);
                  } finally {
                    setConfirmBusy(false);
                  }
                }}
                className="flex min-h-[44px] items-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50"
              >
                {confirmBusy && <Loader2 size={14} className="animate-spin" />}
                {confirmAction.confirmLabel}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
