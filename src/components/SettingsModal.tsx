"use client";

import {
  BookOpenText,
  Check,
  CheckCircle2,
  ChevronDown,
  Eye,
  EyeOff,
  FolderOpen,
  Github,
  KeyRound,
  Loader2,
  RefreshCw,
  Search,
  Server,
  Sparkles,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { ApiError, api, formatBytes } from "@/lib/client";
import { formatChars, formatUsd } from "@/lib/pricing";
import type {
  CacheStats,
  ModelInfo,
  ModelsResponse,
  PublicSettings,
  SyncStatusDto,
  VoiceInfo,
} from "@/lib/types";
import { APP_VERSION } from "@/lib/version";
import { GEMINI_VOICES } from "@/lib/voices";
import { Modal } from "./Modal";
import { PronunciationModal } from "./PronunciationModal";
import { ServerBrowserModal } from "./ServerBrowserModal";
import { useToast } from "./Toast";
import { VoicePreviewButton } from "./VoicePreviewButton";

const inputCls =
  "w-full rounded-lg border border-zinc-300 px-3 py-2 text-base sm:text-sm outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 dark:border-zinc-700 dark:bg-zinc-900";

type SettingsTab = "speech" | "servers" | "sync" | "data" | "about";

const SETTINGS_TABS: { id: SettingsTab; label: string }[] = [
  { id: "speech", label: "Speech & Models" },
  { id: "servers", label: "API & Local Servers" },
  { id: "sync", label: "Library Sync" },
  { id: "data", label: "Cache & Data" },
  { id: "about", label: "Pricing & About" },
];

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="border-b border-zinc-200 pb-5 last:border-0 last:pb-0 dark:border-zinc-800">
      <h3 className="mb-3 text-sm font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
        {title}
      </h3>
      <div className="space-y-3">{children}</div>
    </section>
  );
}

function Badge({
  children,
  tone,
}: {
  children: React.ReactNode;
  tone: "recommended" | "fast" | "muted";
}) {
  const cls =
    tone === "recommended"
      ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300"
      : tone === "fast"
        ? "bg-sky-100 text-sky-700 dark:bg-sky-900/50 dark:text-sky-300"
        : "bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300";
  return (
    <span
      className={`inline-block shrink-0 rounded-full px-1.5 py-px text-[10px] font-semibold leading-4 ${cls}`}
    >
      {children}
    </span>
  );
}

function isFreeModel(model: ModelInfo): boolean {
  return Boolean(
    model.free ||
      (model.provider && model.provider !== "gemini") ||
      model.id.startsWith("builtin:") ||
      model.id.startsWith("ollama:") ||
      model.id.startsWith("local:"),
  );
}

function ModelBadges({ model }: { model: ModelInfo }) {
  return (
    <>
      {isFreeModel(model) && <Badge tone="recommended">(Free)</Badge>}
      {model.isRecommended && <Badge tone="recommended">Recommended</Badge>}
      {model.speed === "fast" && <Badge tone="fast">Fast</Badge>}
      {model.category === "vision" && <Badge tone="muted">Vision</Badge>}
    </>
  );
}

/**
 * Searchable model picker with a manual "Custom" input for fine-tuned IDs.
 * Expands inline (not as an overlay) so it works inside the scrolling modal.
 */
function ModelSelector({
  label,
  value,
  onChange,
  models,
  loading,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  models: ModelInfo[];
  loading: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [custom, setCustom] = useState(false);
  const autoCustomDone = useRef(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const labelId = useId();

  const selected = models.find((m) => m.id === value);

  // If the saved value isn't a known model (e.g. a fine-tuned ID), open the
  // custom input once the lists arrive instead of showing a blank picker.
  useEffect(() => {
    if (!autoCustomDone.current && models.length > 0 && value && !selected) {
      autoCustomDone.current = true;
      setCustom(true);
    }
  }, [models, value, selected]);

  useEffect(() => {
    if (open && !custom) searchRef.current?.focus();
  }, [open, custom]);

  const q = query.trim().toLowerCase();
  const filtered = q
    ? models.filter((m) =>
        `${m.id} ${m.name} ${m.description ?? ""}`.toLowerCase().includes(q),
      )
    : models;
  const freeFiltered = filtered.filter(isFreeModel);
  const cloudFiltered = filtered.filter((m) => !isFreeModel(m));

  function pick(id: string) {
    onChange(id);
    setCustom(false);
    setOpen(false);
    setQuery("");
  }

  function renderOption(m: ModelInfo) {
    return (
      <button
        key={m.id}
        type="button"
        onClick={() => pick(m.id)}
        title={m.description ?? m.id}
        className={`flex w-full items-start justify-between gap-2 px-3 py-2 text-left hover:bg-zinc-100 dark:hover:bg-zinc-800 ${
          m.id === value ? "bg-emerald-50 dark:bg-emerald-950/40" : ""
        }`}
      >
        <span className="min-w-0">
          <span className="flex flex-wrap items-center gap-1.5 text-[13px] font-medium">
            <span className="truncate">{m.name}</span>
            <ModelBadges model={m} />
          </span>
          <span className="block truncate font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
            {m.id}
          </span>
          {m.description && (
            <span className="block truncate text-[11px] text-zinc-500 dark:text-zinc-400">
              {m.description}
            </span>
          )}
        </span>
        {m.id === value && (
          <Check
            size={15}
            className="mt-0.5 shrink-0 text-emerald-600 dark:text-emerald-400"
          />
        )}
      </button>
    );
  }

  return (
    <div>
      <div className="mb-1 flex items-center justify-between gap-2">
        <span id={labelId} className="block text-xs font-medium text-zinc-600 dark:text-zinc-300">
          {label}
        </span>
        <button
          type="button"
          onClick={() => {
            setCustom((v) => !v);
            setOpen(false);
          }}
          className="rounded px-1.5 py-0.5 text-[11px] font-medium text-zinc-500 underline-offset-2 hover:bg-zinc-100 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
        >
          {custom ? "Choose from list" : "Custom model"}
        </button>
      </div>

      {custom ? (
        <input
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="e.g. tunedModels/my-fine-tune"
          className={inputCls}
          aria-labelledby={labelId}
          spellCheck={false}
          autoComplete="off"
        />
      ) : (
        <div>
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            className={`${inputCls} flex min-h-[44px] items-center justify-between gap-2 text-left`}
            aria-expanded={open}
            aria-labelledby={labelId}
          >
            <span className="flex min-w-0 flex-wrap items-center gap-1.5">
              {loading && models.length === 0 ? (
                <span className="text-zinc-400">Loading models…</span>
              ) : selected ? (
                <>
                  <span className="truncate font-medium">{selected.name}</span>
                  <ModelBadges model={selected} />
                </>
              ) : value ? (
                <>
                  <span className="truncate font-mono text-[13px]">{value}</span>
                  <Badge tone="muted">custom</Badge>
                </>
              ) : (
                <span className="text-zinc-400">Select a model…</span>
              )}
            </span>
            <ChevronDown
              size={16}
              className={`shrink-0 text-zinc-400 transition-transform ${open ? "rotate-180" : ""}`}
            />
          </button>

          {open && (
            <div className="mt-1 overflow-hidden rounded-lg border border-zinc-300 dark:border-zinc-700">
              <div className="relative border-b border-zinc-200 dark:border-zinc-800">
                <Search
                  size={14}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400"
                />
                <input
                  ref={searchRef}
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder='Search models… e.g. "flash" or "pro"'
                  className="w-full bg-transparent py-2 pl-9 pr-3 text-sm outline-none placeholder:text-zinc-400"
                  autoComplete="off"
                  spellCheck={false}
                />
              </div>
              <div className="max-h-56 overflow-y-auto bg-white dark:bg-zinc-900">
                {filtered.length === 0 ? (
                  <p className="px-3 py-4 text-center text-xs text-zinc-500">
                    {models.length === 0
                      ? "No models loaded yet."
                      : `No models match "${query.trim()}".`}
                  </p>
                ) : (
                  <>
                    {freeFiltered.length > 0 && (
                      <div role="group" aria-label="Free & Local / Offline">
                        <div className="sticky top-0 border-b border-zinc-200 bg-zinc-50 px-3 py-1 text-[10px] font-semibold uppercase tracking-wide text-emerald-700 dark:border-zinc-800 dark:bg-zinc-950 dark:text-emerald-400">
                          Free &amp; Local / Offline
                        </div>
                        {freeFiltered.map(renderOption)}
                      </div>
                    )}
                    {cloudFiltered.length > 0 && (
                      <div role="group" aria-label="Gemini Cloud">
                        <div className="sticky top-0 border-b border-zinc-200 bg-zinc-50 px-3 py-1 text-[10px] font-semibold uppercase tracking-wide text-zinc-500 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400">
                          Gemini Cloud
                        </div>
                        {cloudFiltered.map(renderOption)}
                      </div>
                    )}
                  </>
                )}
              </div>
              <p className="border-t border-zinc-200 px-3 py-1.5 text-[11px] text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                {filtered.length} of {models.length} models
                {q && ` matching "${query.trim()}"`}
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function formatSyncTime(iso: string | null): string {
  if (!iso) return "never";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "never" : d.toLocaleString();
}

function SyncSection() {
  const [status, setStatus] = useState<SyncStatusDto | null>(null);
  const [url, setUrl] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [syncKey, setSyncKey] = useState("");
  const [keyTouched, setKeyTouched] = useState(false);
  const [mode, setMode] = useState<"full" | "selective">("full");
  const [browserOpen, setBrowserOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  async function refresh() {
    try {
      const s = await api.syncStatus();
      setStatus(s);
      setUrl(s.serverUrl);
      setEnabled(s.enabled);
      setMode(s.mode);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load sync status.");
    }
  }

  useEffect(() => {
    void refresh();
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, []);

  function pollAfterSave() {
    if (pollRef.current) clearInterval(pollRef.current);
    let n = 0;
    pollRef.current = setInterval(() => {
      n += 1;
      void refresh();
      if (n >= 5 && pollRef.current) clearInterval(pollRef.current);
    }, 3000);
  }

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const patch: {
        serverUrl: string;
        enabled: boolean;
        apiKey?: string;
        mode: "full" | "selective";
      } = { serverUrl: url, enabled, mode };
      if (keyTouched) patch.apiKey = syncKey;
      const s = await api.syncConfig(patch);
      setStatus(s);
      setKeyTouched(false);
      setSyncKey("");
      toast.success(s.serverUrl ? "Sync server saved — syncing…" : "Sync disabled (standalone mode).");
      if (s.serverUrl && s.enabled) pollAfterSave();
    } catch (e) {
      const message = e instanceof Error ? e.message : "Failed to save sync settings.";
      setError(message);
      toast.error(message);
    } finally {
      setBusy(false);
    }
  }

  async function syncNow() {
    setSyncing(true);
    setError(null);
    try {
      const r = await api.syncNow();
      await refresh();
      window.dispatchEvent(new Event("voxshelf:library-changed"));
      if (r.ok) {
        toast.success(`Synced: ${r.pushed} sent, ${r.pulled} received.`);
      } else {
        toast.error(r.error || "Sync failed.");
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : "Sync failed.";
      setError(message);
      toast.error(message);
    } finally {
      setSyncing(false);
    }
  }

  const last = status?.lastResult ?? null;
  const skewMins = last?.skewMs === undefined ? null : Math.round(last.skewMs / 60000);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2 sm:flex-nowrap">
        <div className="relative min-w-0 flex-1">
          <Server
            size={16}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400"
          />
          <input
            type="text"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="http://192.168.1.10:48291"
            className={`${inputCls} min-h-[44px] pl-9`}
            autoComplete="off"
            spellCheck={false}
            aria-label="Sync server URL"
          />
        </div>
        <button
          onClick={syncNow}
          disabled={syncing || !status?.serverUrl}
          className="flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-lg border border-zinc-300 px-3 py-2 text-sm font-medium hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:hover:bg-zinc-800"
        >
          {syncing ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
          Sync now
        </button>
      </div>
      <label className="flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-300">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => setEnabled(e.target.checked)}
          className="h-4 w-4 accent-emerald-600"
        />
        Sync automatically in the background
      </label>
      <div>
        <input
          type="password"
          value={keyTouched ? syncKey : status?.syncKeySet ? "••••••••" : ""}
          onChange={(e) => {
            setSyncKey(e.target.value);
            setKeyTouched(true);
          }}
          placeholder="Server API key (only if that server is locked)"
          className={inputCls}
          autoComplete="off"
          spellCheck={false}
          aria-label="Sync server API key"
        />
      </div>
      <fieldset>
        <legend className="mb-1 text-xs font-medium text-zinc-500 dark:text-zinc-400">
          What this device pulls from the server
        </legend>
        <div className="space-y-1.5">
          <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-zinc-200 px-3 py-2 text-sm hover:bg-zinc-50 dark:border-zinc-800 dark:hover:bg-zinc-800/50">
            <input
              type="radio"
              name="sync-mode"
              checked={mode === "full"}
              onChange={() => setMode("full")}
              className="mt-0.5 h-4 w-4 accent-emerald-600"
            />
            <span>
              <span className="font-medium">Full library</span>
              <span className="block text-xs text-zinc-500 dark:text-zinc-400">
                Everything on the server syncs here automatically.
              </span>
            </span>
          </label>
          <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-zinc-200 px-3 py-2 text-sm hover:bg-zinc-50 dark:border-zinc-800 dark:hover:bg-zinc-800/50">
            <input
              type="radio"
              name="sync-mode"
              checked={mode === "selective"}
              onChange={() => setMode("selective")}
              className="mt-0.5 h-4 w-4 accent-emerald-600"
            />
            <span>
              <span className="font-medium">Selected only</span>
              <span className="block text-xs text-zinc-500 dark:text-zinc-400">
                Only downloaded documents and folders stay in sync.
                {status && status.selection.docs.length + status.selection.folders.length > 0
                  ? ` (${status.selection.docs.length} docs · ${status.selection.folders.length} folders picked)`
                  : ""}
              </span>
            </span>
          </label>
        </div>
      </fieldset>
      {status?.serverUrl && (
        <div>
          <button
            onClick={() => setBrowserOpen(true)}
            className="flex items-center gap-1.5 rounded-lg border border-zinc-300 px-3 py-2 text-sm font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
          >
            <FolderOpen size={15} />
            Browse server library…
          </button>
        </div>
      )}
      <div>
        <button
          onClick={save}
          disabled={busy}
          className="flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
        >
          {busy && <Loader2 size={15} className="animate-spin" />}
          Save sync settings
        </button>
      </div>
      {error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}
      <div className="rounded-lg border border-zinc-200 px-3 py-2.5 text-xs text-zinc-600 dark:border-zinc-800 dark:text-zinc-300">
        {!status ? (
          <span className="flex items-center gap-1.5">
            <Loader2 size={13} className="animate-spin" /> Loading sync status…
          </span>
        ) : !status.serverUrl ? (
          <span>
            Standalone mode — your library lives only on this device. Enter a
            server URL above to sync with your Docker server or another device.
          </span>
        ) : (
          <span className="space-y-1">
            <span className="block">
              {status.enabled ? "Syncing with " : "Paused — last synced with "}
              <span className="font-mono">{status.serverUrl}</span>
              {" · "}last sync {formatSyncTime(status.lastSyncAt)}
            </span>
            {last && (
              <span className="block">
                {last.ok
                  ? `${last.pushed} sent · ${last.pulled} received${last.conflicts > 0 ? ` · ${last.conflicts} conflict${last.conflicts === 1 ? "" : "s"} (newest won)` : ""}`
                  : `Last sync failed: ${last.error || "unknown error"}${
                      /401|Unauthorized/i.test(last.error || "")
                        ? " — that server is locked; enter its API key above."
                        : ""
                    }`}
                {status.pendingLocal > 0 && ` · ${status.pendingLocal} local change${status.pendingLocal === 1 ? "" : "s"} waiting`}
              </span>
            )}
            {skewMins !== null && Math.abs(skewMins) >= 5 && (
              <span className="block font-medium text-amber-600 dark:text-amber-400">
                Device clocks differ by ~{Math.abs(skewMins)} min — sync order
                follows timestamps, so enable automatic time on both devices.
              </span>
            )}
          </span>
        )}
      </div>
      <p className="text-xs text-zinc-500 dark:text-zinc-400">
        {status?.mode === "selective"
          ? "Selective mode: this device pulls only its picked documents and folders (settings always sync). Anything you create here still uploads to the server."
          : "Syncs documents, progress, bookmarks, highlights, folders, podcast scripts, settings, and reading stats. Audio cache and your API key stay on this device."}
      </p>
      {browserOpen && (
        <ServerBrowserModal
          onClose={() => setBrowserOpen(false)}
          onChanged={() => {
            void refresh();
            window.dispatchEvent(new Event("voxshelf:library-changed"));
          }}
        />
      )}
    </div>
  );
}

type HealthData = Awaited<ReturnType<typeof api.health>>;

export function SettingsModal({
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: () => void;
}) {
  const [settings, setSettings] = useState<PublicSettings | null>(null);
  const [stats, setStats] = useState<CacheStats | null>(null);
  const [health, setHealth] = useState<HealthData | null>(null);
  const [cloudVoices, setCloudVoices] = useState<VoiceInfo[]>(GEMINI_VOICES);
  const [localVoices, setLocalVoices] = useState<VoiceInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedTick, setSavedTick] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [keyTouched, setKeyTouched] = useState(false);
  const [testingKey, setTestingKey] = useState(false);
  const [keyStatus, setKeyStatus] = useState<
    { ok: boolean; message: string } | null
  >(null);
  const [voice, setVoice] = useState("Kore");
  const [speed, setSpeed] = useState(1);
  const [ttsModel, setTtsModel] = useState("");
  const [textModel, setTextModel] = useState("");
  const [ollamaUrl, setOllamaUrl] = useState("");
  const [localLlmUrl, setLocalLlmUrl] = useState("");
  const [localTtsUrl, setLocalTtsUrl] = useState("");
  const [activeTab, setActiveTab] = useState<SettingsTab>("speech");
  const [redetecting, setRedetecting] = useState(false);
  const [confirmClearCache, setConfirmClearCache] = useState(false);
  const [modelLists, setModelLists] = useState<ModelsResponse | null>(null);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [pronOpen, setPronOpen] = useState(false);
  const [pronCount, setPronCount] = useState<number | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const geminiKeyId = useId();
  const toast = useToast();

  useEffect(() => {
    let live = true;
    setModelsLoading(true);
    Promise.all([
      api.settings(),
      api.cacheStats(),
      api.models(),
      api.voices().catch(() => null),
      api.health().catch(() => null),
    ])
      .then(([s, c, m, v, h]) => {
        if (!live) return;
        setSettings(s);
        setStats(c);
        setVoice(s.defaultVoice);
        setSpeed(s.defaultSpeed);
        setTtsModel(s.ttsModel);
        setTextModel(s.textModel);
        setOllamaUrl(s.ollamaUrl ?? "");
        setLocalLlmUrl(s.localLlmUrl ?? "");
        setLocalTtsUrl(s.localTtsUrl ?? "");
        setModelLists(m);
        if (m.error) setModelsError(m.error);
        if (v) {
          if (v.voices?.length) setCloudVoices(v.voices);
          setLocalVoices(v.localVoices ?? []);
        }
        if (h) setHealth(h);
        setLoading(false);
        setModelsLoading(false);
      })
      .catch((e) => {
        if (!live) return;
        setError(e instanceof Error ? e.message : "Failed to load settings.");
        setLoading(false);
        setModelsLoading(false);
      });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (pronOpen) return;
    api
      .listPronunciations()
      .then((res) => setPronCount(res.rules.length))
      .catch(() => {});
  }, [pronOpen]);

  async function fetchModels() {
    setModelsLoading(true);
    setModelsError(null);
    try {
      // Pass the freshly typed key if there is one; otherwise the server
      // falls back to the stored setting and then the environment key.
      const res = await api.models(
        keyTouched && apiKey.trim() ? apiKey : undefined,
      );
      setModelLists(res);
      if (res.error) setModelsError(res.error);
    } catch (e) {
      setModelsError(
        e instanceof Error ? e.message : "Failed to fetch models.",
      );
    } finally {
      setModelsLoading(false);
    }
  }

  async function testKey() {
    setTestingKey(true);
    setKeyStatus(null);
    try {
      const res = await api.models(
        keyTouched && apiKey.trim() ? apiKey : undefined,
      );
      if (res.live) {
        const count = res.ttsModels.length + res.textModels.length;
        const message = `Valid Key ✓ (${count} models active)`;
        setKeyStatus({ ok: true, message });
        setModelLists(res);
        setModelsError(null);
        toast.success(message);
      } else {
        const message = res.error || "Key check failed: no live models returned.";
        setKeyStatus({ ok: false, message });
        toast.error(message);
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : "Key check failed.";
      setKeyStatus({ ok: false, message });
      toast.error(message);
    } finally {
      setTestingKey(false);
    }
  }

  async function redetectLocalServers() {
    setRedetecting(true);
    setModelsError(null);
    try {
      const [m, v, h] = await Promise.all([
        api.models(keyTouched && apiKey.trim() ? apiKey : undefined),
        api.voices().catch(() => null),
        api.health().catch(() => null),
      ]);
      setModelLists(m);
      if (m.error) setModelsError(m.error);
      if (v) {
        if (v.voices?.length) setCloudVoices(v.voices);
        setLocalVoices(v.localVoices ?? []);
      }
      if (h) setHealth(h);
      const urlsChanged =
        settings !== null &&
        (ollamaUrl !== (settings.ollamaUrl ?? "") ||
          localLlmUrl !== (settings.localLlmUrl ?? "") ||
          localTtsUrl !== (settings.localTtsUrl ?? ""));
      toast.success(
        urlsChanged
          ? "Probed saved endpoints. Click Save settings to apply edited URLs."
          : "Local server status refreshed.",
      );
    } catch (e) {
      const message =
        e instanceof Error ? e.message : "Failed to test local servers.";
      toast.error(message);
    } finally {
      setRedetecting(false);
    }
  }

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const patch: Parameters<typeof api.updateSettings>[0] = {
        defaultVoice: voice,
        defaultSpeed: speed,
        ttsModel,
        textModel,
        ollamaUrl,
        localLlmUrl,
        localTtsUrl,
      };
      if (keyTouched) patch.geminiApiKey = apiKey;
      const s = await api.updateSettings(patch);
      setSettings(s);
      setOllamaUrl(s.ollamaUrl);
      setLocalLlmUrl(s.localLlmUrl);
      setLocalTtsUrl(s.localTtsUrl);
      setKeyTouched(false);
      const [m, v, h] = await Promise.all([
        api.models().catch(() => null),
        api.voices().catch(() => null),
        api.health().catch(() => null),
      ]);
      if (m) {
        setModelLists(m);
        if (m.error) setModelsError(m.error);
      }
      if (v) {
        if (v.voices?.length) setCloudVoices(v.voices);
        setLocalVoices(v.localVoices ?? []);
      }
      if (h) setHealth(h);
      setSavedTick(true);
      onSaved();
      setTimeout(() => setSavedTick(false), 2000);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save settings.");
    } finally {
      setSaving(false);
    }
  }

  async function clearCache() {
    setClearing(true);
    try {
      await api.clearCache();
      setStats(await api.cacheStats());
      setConfirmClearCache(false);
      toast.success("Audio cache cleared.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to clear cache.");
    } finally {
      setClearing(false);
    }
  }

  async function onImportFile(file: File) {
    setImporting(true);
    setError(null);
    try {
      const data = JSON.parse(await file.text()) as unknown;
      const res = await api.importData(data);
      toast.success(`Import complete: ${res.imported} imported, ${res.skipped} skipped.`);
    } catch (e) {
      setError(
        e instanceof ApiError ? e.message : "Invalid import file.",
      );
    } finally {
      setImporting(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  const builtinActive = health?.capabilities?.builtinNlp ?? true;
  const ollamaOnline =
    health?.capabilities?.ollamaOnline ?? modelLists?.localStatus?.ollamaOnline ?? false;
  const localLlmOnline =
    health?.capabilities?.localLlmOnline ?? modelLists?.localStatus?.localLlmOnline ?? false;
  const localTtsEngine =
    health?.capabilities?.localTtsEngine ?? modelLists?.localStatus?.localTtsEngine ?? null;
  const localTtsActive = Boolean(
    (health?.capabilities?.localTts ?? Boolean(localTtsEngine)) && localTtsEngine,
  );
  const voiceListed =
    localVoices.some((v) => (v.id || v.name) === voice) ||
    cloudVoices.some((v) => v.name === voice);
  const hasApiKey = Boolean(settings?.hasApiKey);
  const isDirty = Boolean(
    settings &&
      (voice !== settings.defaultVoice ||
        speed !== settings.defaultSpeed ||
        ttsModel !== settings.ttsModel ||
        textModel !== settings.textModel ||
        ollamaUrl !== (settings.ollamaUrl ?? "") ||
        localLlmUrl !== (settings.localLlmUrl ?? "") ||
        localTtsUrl !== (settings.localTtsUrl ?? "") ||
        keyTouched),
  );

  return (
    <Modal title="Settings" onClose={onClose} wide>
      {loading ? (
        <div className="flex items-center justify-center gap-2 py-10 text-sm text-zinc-500">
          <Loader2 className="animate-spin" size={18} /> Loading…
        </div>
      ) : (
        <div className="space-y-5">
          {error && (
            <div className="flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950/50 dark:text-red-300">
              <TriangleAlert size={16} className="mt-0.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div
            role="tablist"
            aria-label="Settings categories"
            className="flex gap-1 overflow-x-auto border-b border-zinc-200 pb-2 dark:border-zinc-800"
          >
            {SETTINGS_TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={activeTab === t.id}
                onClick={() => setActiveTab(t.id)}
                className={`min-h-[44px] whitespace-nowrap rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
                  activeTab === t.id
                    ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                    : "text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {activeTab === "speech" && (
            <div className="space-y-5">
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5 dark:border-emerald-900/60 dark:bg-emerald-950/30">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Sparkles size={16} className="text-emerald-600 dark:text-emerald-400" />
                    <h3 className="text-xs font-bold uppercase tracking-wide text-emerald-900 dark:text-emerald-200">
                      Free Local AI &amp; Speech Status
                    </h3>
                  </div>
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-800 dark:bg-emerald-900/70 dark:text-emerald-200">
                    <CheckCircle2 size={11} /> Ready Offline
                  </span>
                </div>
                <p className="mt-1 text-xs text-emerald-900/80 dark:text-emerald-200/80">
                  Built-in offline NLP and local speech work out of the box with zero API cost. Click a local server row to configure.
                </p>
                <div className="mt-2.5 grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
                  <div className="flex min-h-[44px] items-center justify-between rounded-lg bg-white/80 px-2.5 py-1.5 dark:bg-zinc-900/70">
                    <span className="text-zinc-600 dark:text-zinc-300">Built-in Offline NLP</span>
                    <span className="flex items-center gap-1 font-semibold text-emerald-700 dark:text-emerald-400">
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                      {builtinActive ? "Active" : "Unavailable"}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab("servers")}
                    className="flex min-h-[44px] items-center justify-between rounded-lg bg-white/80 px-2.5 py-1.5 text-left transition hover:bg-white dark:bg-zinc-900/70 dark:hover:bg-zinc-900"
                    title="Configure Local WAV TTS in API & Local Servers"
                  >
                    <span className="text-zinc-600 dark:text-zinc-300">Local WAV TTS</span>
                    <span
                      className={`flex items-center gap-1 font-semibold ${
                        localTtsActive
                          ? "text-emerald-700 dark:text-emerald-400"
                          : "text-zinc-500 dark:text-zinc-400"
                      }`}
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          localTtsActive ? "bg-emerald-500" : "bg-zinc-400"
                        }`}
                      />
                      {localTtsActive ? localTtsEngine : "Browser only"}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab("servers")}
                    className="flex min-h-[44px] items-center justify-between rounded-lg bg-white/80 px-2.5 py-1.5 text-left transition hover:bg-white dark:bg-zinc-900/70 dark:hover:bg-zinc-900"
                    title="Configure Ollama in API & Local Servers"
                  >
                    <span className="text-zinc-600 dark:text-zinc-300">Ollama</span>
                    <span
                      className={`flex items-center gap-1 font-semibold ${
                        ollamaOnline
                          ? "text-emerald-700 dark:text-emerald-400"
                          : "text-zinc-500 dark:text-zinc-400"
                      }`}
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          ollamaOnline ? "bg-emerald-500" : "bg-zinc-400"
                        }`}
                      />
                      {ollamaOnline ? "Online" : "Offline"}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab("servers")}
                    className="flex min-h-[44px] items-center justify-between rounded-lg bg-white/80 px-2.5 py-1.5 text-left transition hover:bg-white dark:bg-zinc-900/70 dark:hover:bg-zinc-900"
                    title="Configure Local OpenAI LLM in API & Local Servers"
                  >
                    <span className="text-zinc-600 dark:text-zinc-300">Local OpenAI LLM</span>
                    <span
                      className={`flex items-center gap-1 font-semibold ${
                        localLlmOnline
                          ? "text-emerald-700 dark:text-emerald-400"
                          : "text-zinc-500 dark:text-zinc-400"
                      }`}
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          localLlmOnline ? "bg-emerald-500" : "bg-zinc-400"
                        }`}
                      />
                      {localLlmOnline ? "Online" : "Offline"}
                    </span>
                  </button>
                </div>
              </div>

              <Section title="Defaults">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="default-voice-select"
                      className="mb-1 block text-xs font-medium text-zinc-600 dark:text-zinc-300"
                    >
                      Default voice
                    </label>
                    <div className="flex gap-2">
                      <select
                        id="default-voice-select"
                        value={voice}
                        onChange={(e) => setVoice(e.target.value)}
                        className={`${inputCls} min-h-[44px] flex-1`}
                      >
                        {!voiceListed && <option value={voice}>{voice}</option>}
                        {localVoices.length > 0 && (
                          <optgroup label="Free Local WAV Voices (Offline)">
                            {localVoices.map((v) => {
                              const val = v.id || v.name;
                              return (
                                <option key={val} value={val}>
                                  {v.name}
                                  {v.description ? ` · ${v.description}` : ""}
                                </option>
                              );
                            })}
                          </optgroup>
                        )}
                        <optgroup
                          label={
                            !hasApiKey
                              ? "Gemini Cloud Voices (Requires API key)"
                              : "Gemini Cloud Voices"
                          }
                        >
                          {cloudVoices.map((v) => (
                            <option key={v.name} value={v.name}>
                              {v.name}
                              {v.description ? ` · ${v.description}` : ""}
                              {!hasApiKey ? " (Requires API key)" : ""}
                            </option>
                          ))}
                        </optgroup>
                      </select>
                      <VoicePreviewButton voice={voice} />
                    </div>
                  </div>
                  <label className="block">
                    <span className="mb-1 block text-xs font-medium text-zinc-600 dark:text-zinc-300">
                      Default speed: {speed.toFixed(1)}×
                    </span>
                    <input
                      type="range"
                      min={0.5}
                      max={4.5}
                      step={0.1}
                      value={speed}
                      onChange={(e) => setSpeed(Number(e.target.value))}
                      className="mt-2 w-full"
                    />
                  </label>
                </div>
              </Section>

              <Section title="Models">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={fetchModels}
                    disabled={modelsLoading}
                    className="flex min-h-[44px] items-center gap-1.5 rounded-lg border border-zinc-300 px-3 py-1.5 text-xs font-medium hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:hover:bg-zinc-800"
                  >
                    {modelsLoading ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : (
                      <RefreshCw size={14} />
                    )}
                    🔄 Fetch Live Models
                  </button>
                  {modelLists && (
                    <span
                      className={`flex items-center gap-1.5 text-[11px] ${
                        modelLists.live
                          ? "text-emerald-600 dark:text-emerald-400"
                          : "text-zinc-500 dark:text-zinc-400"
                      }`}
                    >
                      <span
                        className={`inline-block h-1.5 w-1.5 rounded-full ${
                          modelLists.live ? "bg-emerald-500" : "bg-zinc-400"
                        }`}
                      />
                      {modelLists.live
                        ? `Live from Gemini API (${modelLists.ttsModels.length + modelLists.textModels.length} models)`
                        : "Free local models + curated Gemini defaults"}
                    </span>
                  )}
                </div>
                {modelsError && (
                  <p className="text-xs text-amber-600 dark:text-amber-400">
                    Live lookup failed ({modelsError}); showing local &amp; curated defaults.
                  </p>
                )}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <ModelSelector
                    label="TTS model"
                    value={ttsModel}
                    onChange={setTtsModel}
                    models={modelLists?.ttsModels ?? []}
                    loading={modelsLoading}
                  />
                  <ModelSelector
                    label="Text / vision model"
                    value={textModel}
                    onChange={setTextModel}
                    models={modelLists?.textModels ?? []}
                    loading={modelsLoading}
                  />
                </div>
              </Section>

              <Section title="Pronunciation Dictionary">
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  Configure custom phonetic replacements for names, acronyms, and technical terms.
                </p>
                <button
                  type="button"
                  onClick={() => setPronOpen(true)}
                  className="flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-lg border border-zinc-300 px-3 py-2 text-sm font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
                >
                  <BookOpenText size={16} />
                  Manage Rules
                  {pronCount !== null && pronCount > 0 && (
                    <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-bold tabular-nums text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300">
                      {pronCount}
                    </span>
                  )}
                </button>
                {pronCount !== null && pronCount > 0 && (
                  <p className="flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                    <span className="inline-block h-1.5 w-1.5 rounded-full bg-emerald-500" />
                    {pronCount} phonetic rule{pronCount === 1 ? "" : "s"} active
                  </p>
                )}
              </Section>
            </div>
          )}

          {activeTab === "servers" && (
            <div className="space-y-5">
              <Section title="Gemini API key (optional)">
                <label
                  htmlFor={geminiKeyId}
                  className="block text-xs font-medium text-zinc-600 dark:text-zinc-300"
                >
                  Gemini API key
                </label>
                <div className="flex flex-wrap gap-2">
                  <div className="relative min-w-[200px] flex-1">
                    <KeyRound
                      size={16}
                      className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400"
                    />
                    <input
                      id={geminiKeyId}
                      type={showKey ? "text" : "password"}
                      value={keyTouched ? apiKey : settings?.hasApiKey ? "••••••••••••••••" : ""}
                      onChange={(e) => {
                        setApiKey(e.target.value);
                        setKeyTouched(true);
                        setKeyStatus(null);
                      }}
                      placeholder="AIza…"
                      className={`${inputCls} min-h-[44px] pl-9 pr-11`}
                      autoComplete="off"
                      spellCheck={false}
                    />
                    <button
                      type="button"
                      onClick={() => setShowKey((v) => !v)}
                      className="absolute right-1 top-1/2 flex min-h-[36px] min-w-[36px] -translate-y-1/2 items-center justify-center rounded p-1 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
                      aria-label={showKey ? "Hide key" : "Show key"}
                    >
                      {showKey ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={testKey}
                    disabled={testingKey}
                    className="flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-lg border border-zinc-300 px-3 py-2 text-sm font-medium hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:hover:bg-zinc-800"
                  >
                    {testingKey ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : (
                      <KeyRound size={14} />
                    )}
                    Test Key
                  </button>
                  {(settings?.hasApiKey || (keyTouched && apiKey.length > 0)) && (
                    <button
                      type="button"
                      onClick={() => {
                        setApiKey("");
                        setKeyTouched(true);
                        setKeyStatus({
                          ok: true,
                          message: "Key override cleared — click Save settings to apply.",
                        });
                      }}
                      className="min-h-[44px] shrink-0 rounded-lg border border-zinc-300 px-3 py-2 text-xs font-medium text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                    >
                      Clear key override
                    </button>
                  )}
                </div>
                {keyStatus && (
                  <div
                    role="status"
                    className={`rounded-lg px-3 py-2 text-xs font-medium ${
                      keyStatus.ok
                        ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                        : "bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300"
                    }`}
                  >
                    {keyStatus.message}
                  </div>
                )}
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  {settings?.serverKeyConfigured
                    ? "A server-side GEMINI_API_KEY is configured; a key saved here overrides it."
                    : "Optional — free local NLP and local WAV voices work out of the box. Add a key (free at aistudio.google.com/apikey) only for Gemini cloud voices and multimodal Vision/Audio upgrades."}
                </p>
              </Section>

              <Section title="Local Model Servers (Optional)">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="block">
                    <span className="mb-1 block text-xs font-medium text-zinc-600 dark:text-zinc-300">
                      Ollama URL
                    </span>
                    <input
                      type="url"
                      value={ollamaUrl}
                      onChange={(e) => setOllamaUrl(e.target.value)}
                      placeholder="http://127.0.0.1:11434"
                      className={`${inputCls} min-h-[44px]`}
                      spellCheck={false}
                      autoComplete="off"
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-xs font-medium text-zinc-600 dark:text-zinc-300">
                      Local OpenAI LLM URL
                    </span>
                    <input
                      type="url"
                      value={localLlmUrl}
                      onChange={(e) => setLocalLlmUrl(e.target.value)}
                      placeholder="http://127.0.0.1:1234/v1"
                      className={`${inputCls} min-h-[44px]`}
                      spellCheck={false}
                      autoComplete="off"
                    />
                  </label>
                  <label className="block sm:col-span-2">
                    <span className="mb-1 block text-xs font-medium text-zinc-600 dark:text-zinc-300">
                      Local TTS URL (Kokoro)
                    </span>
                    <input
                      type="url"
                      value={localTtsUrl}
                      onChange={(e) => setLocalTtsUrl(e.target.value)}
                      placeholder="http://127.0.0.1:8880"
                      className={`${inputCls} min-h-[44px]`}
                      spellCheck={false}
                      autoComplete="off"
                    />
                  </label>
                </div>
                <div className="rounded-lg bg-zinc-50 p-3 text-xs text-zinc-600 dark:bg-zinc-800/50 dark:text-zinc-300">
                  <p className="font-semibold text-zinc-800 dark:text-zinc-200">Quick Setup Hints</p>
                  <ul className="mt-1 list-disc space-y-1 pl-4">
                    <li>
                      <strong>Ollama:</strong> run <code className="font-mono">ollama serve</code> (default <code className="font-mono">http://127.0.0.1:11434</code>) and pull a model like <code className="font-mono">llama3.2</code>.
                    </li>
                    <li>
                      <strong>Kokoro TTS:</strong> run Kokoro-FastAPI on <code className="font-mono">http://127.0.0.1:8880</code> (OpenAI-compatible <code className="font-mono">/v1/audio/speech</code>).
                    </li>
                  </ul>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs text-zinc-500 dark:text-zinc-400">
                    Test active endpoints without saving, or click Save settings below to persist URL edits.
                  </span>
                  <button
                    type="button"
                    onClick={() => void redetectLocalServers()}
                    disabled={redetecting}
                    className="flex min-h-[44px] items-center gap-1.5 rounded-lg border border-zinc-300 px-3 py-1.5 text-xs font-medium hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:hover:bg-zinc-800"
                  >
                    {redetecting ? (
                      <Loader2 size={13} className="animate-spin" />
                    ) : (
                      <RefreshCw size={13} />
                    )}
                    Test Connection
                  </button>
                </div>
              </Section>
            </div>
          )}

          {activeTab === "sync" && (
            <Section title="Library sync">
              <SyncSection />
            </Section>
          )}

          {activeTab === "data" && (
            <div className="space-y-5">
              <Section title="Audio cache">
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-zinc-200 px-3 py-2.5 text-sm dark:border-zinc-800">
                  <span className="text-zinc-600 dark:text-zinc-300">
                    {stats ? (
                      <>
                        <strong className="font-semibold text-zinc-900 dark:text-zinc-100">
                          {stats.entries.toLocaleString()}
                        </strong>{" "}
                        clips · {formatBytes(stats.bytes)}
                      </>
                    ) : (
                      "—"
                    )}
                  </span>
                  {confirmClearCache ? (
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-red-600 dark:text-red-400">
                        Delete all cached audio?
                      </span>
                      <button
                        type="button"
                        onClick={() => void clearCache()}
                        disabled={clearing}
                        className="flex min-h-[44px] items-center gap-1 rounded-lg bg-red-600 px-3 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                      >
                        {clearing && <Loader2 size={13} className="animate-spin" />}
                        Confirm Clear
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmClearCache(false)}
                        className="min-h-[44px] rounded-lg px-2.5 text-xs font-medium text-zinc-500 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmClearCache(true)}
                      disabled={clearing}
                      className="flex min-h-[44px] items-center gap-1.5 rounded-lg border border-zinc-300 px-3 py-1.5 text-xs font-medium hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:hover:bg-zinc-800"
                    >
                      <Trash2 size={14} />
                      Clear cache
                    </button>
                  )}
                </div>
              </Section>

              <Section title="Data export / import">
                <div className="flex flex-wrap gap-2">
                  <a
                    href="/api/data/export"
                    className="flex min-h-[44px] items-center rounded-lg border border-zinc-300 px-3 py-2 text-sm font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
                  >
                    Export library (.json)
                  </a>
                  <button
                    type="button"
                    onClick={() => fileRef.current?.click()}
                    disabled={importing}
                    className="flex min-h-[44px] items-center gap-1.5 rounded-lg border border-zinc-300 px-3 py-2 text-sm font-medium hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:hover:bg-zinc-800"
                  >
                    {importing && <Loader2 size={14} className="animate-spin" />}
                    Import backup…
                  </button>
                  <input
                    ref={fileRef}
                    type="file"
                    accept="application/json,.json"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void onImportFile(f);
                    }}
                  />
                </div>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  Exports documents, reading progress and bookmarks. Audio cache is
                  not included (it rebuilds on demand).
                </p>
              </Section>
            </div>
          )}

          {activeTab === "about" && (
            <div className="space-y-5">
              <Section title="💰 Cost & pricing transparency">
                <div className="space-y-2 rounded-lg border border-zinc-200 px-3 py-2.5 text-sm dark:border-zinc-800">
                  <p className="text-zinc-700 dark:text-zinc-300">
                    <strong className="font-semibold text-zinc-900 dark:text-zinc-100">
                      Gemini Free Tier:
                    </strong>{" "}
                    free up to standard rate limits (15 RPM / 1M TPM) — plenty
                    for everyday listening.
                  </p>
                  <p className="text-zinc-700 dark:text-zinc-300">
                    <strong className="font-semibold text-zinc-900 dark:text-zinc-100">
                      Paid Tier:
                    </strong>{" "}
                    TTS ~$0.02 per 100k characters (a full novel is only a few
                    cents!). Text/OCR ~$0.075 / 1M tokens.
                  </p>
                  <p className="text-zinc-700 dark:text-zinc-300">
                    <strong className="font-semibold text-zinc-900 dark:text-zinc-100">
                      Value:
                    </strong>{" "}
                    Commercial TTS subscriptions often cost $100–$250/year, while
                    VoxShelf with your Gemini API key is essentially free or pennies per month.
                  </p>
                </div>
                <div className="grid grid-cols-1 gap-2 text-center sm:grid-cols-3">
                  <div className="rounded-lg bg-zinc-100 px-2 py-2.5 dark:bg-zinc-800/70">
                    <p className="text-base font-bold tabular-nums text-zinc-900 dark:text-zinc-100">
                      {stats ? formatChars(stats.servedChars ?? 0) : "—"}
                    </p>
                    <p className="mt-0.5 text-[11px] leading-tight text-zinc-500 dark:text-zinc-400">
                      chars synthesized
                    </p>
                  </div>
                  <div className="rounded-lg bg-zinc-100 px-2 py-2.5 dark:bg-zinc-800/70">
                    <p className="text-base font-bold tabular-nums text-zinc-900 dark:text-zinc-100">
                      {stats ? formatUsd(stats.estimatedCostUsd ?? 0) : "—"}
                    </p>
                    <p className="mt-0.5 text-[11px] leading-tight text-zinc-500 dark:text-zinc-400">
                      est. cost spent
                    </p>
                  </div>
                  <div className="rounded-lg bg-emerald-100 px-2 py-2.5 dark:bg-emerald-950/60">
                    <p className="text-base font-bold tabular-nums text-emerald-800 dark:text-emerald-300">
                      {stats ? formatUsd(stats.estimatedSavedUsd ?? 0) : "—"}
                    </p>
                    <p className="mt-0.5 text-[11px] leading-tight text-emerald-700 dark:text-emerald-400">
                      saved by caching
                    </p>
                  </div>
                </div>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  Every repeat play is served from your local disk cache instead of
                  a billable API call, so re-listening is always free.
                </p>
              </Section>

              <Section title="About & Open Source">
                <div className="flex flex-col gap-3 rounded-lg border border-zinc-200 p-3 sm:flex-row sm:items-center sm:justify-between dark:border-zinc-800 dark:bg-zinc-900/50">
                  <div className="space-y-0.5">
                    <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                      VoxShelf v{health?.version || APP_VERSION}
                    </p>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">
                      Free and open source · Licensed under GNU AGPLv3
                    </p>
                  </div>
                  <a
                    href="https://github.com/techguyowen/voxshelf"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-[44px] items-center gap-1.5 self-start rounded-lg border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 sm:self-auto dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    <Github size={14} />
                    GitHub Repository
                  </a>
                </div>
              </Section>
            </div>
          )}

          <div className="sticky bottom-0 z-10 -mx-4 flex flex-wrap items-center justify-between gap-2 border-t border-zinc-200 bg-white/95 px-4 py-3 backdrop-blur sm:-mx-6 sm:px-6 dark:border-zinc-800 dark:bg-zinc-900/95">
            <div className="text-xs">
              {isDirty ? (
                <span className="font-medium text-amber-600 dark:text-amber-400">
                  Unsaved changes
                </span>
              ) : savedTick ? (
                <span className="flex items-center gap-1 font-medium text-emerald-600 dark:text-emerald-400">
                  <Check size={15} /> Saved
                </span>
              ) : null}
            </div>
            <div className="ml-auto flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="min-h-[44px] rounded-lg px-4 py-2 text-sm font-medium text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={save}
                disabled={saving}
                className="flex min-h-[44px] items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
              >
                {saving && <Loader2 size={15} className="animate-spin" />}
                Save settings
              </button>
            </div>
          </div>
        </div>
      )}
      {pronOpen && <PronunciationModal onClose={() => setPronOpen(false)} />}
    </Modal>
  );
}
