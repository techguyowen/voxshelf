"use client";

import {
  BookOpenText,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  Eye,
  EyeOff,
  FolderOpen,
  Github,
  KeyRound,
  Loader2,
  LogOut,
  Plus,
  RefreshCw,
  Search,
  Server,
  Sparkles,
  Trash2,
  TriangleAlert,
  UserPlus,
} from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ApiError, api, formatBytes } from "@/lib/client";
import { formatChars, formatUsd } from "@/lib/pricing";
import type {
  AdminUserSummary,
  ApiTokenSummary,
  AuthStatus,
  CacheStats,
  InviteSummary,
  ModelInfo,
  ModelsResponse,
  PublicSettings,
  SyncStatusDto,
  UserRole,
  VoiceInfo,
} from "@/lib/types";
import { APP_VERSION } from "@/lib/version";
import { GEMINI_VOICES } from "@/lib/voices";
import { useUI } from "./AppShell";
import { Modal } from "./Modal";
import { PronunciationModal } from "./PronunciationModal";
import { ServerBrowserModal } from "./ServerBrowserModal";
import { useToast } from "./Toast";
import { VoicePreviewButton } from "./VoicePreviewButton";

const inputCls =
  "w-full rounded-lg border border-zinc-300 px-3 py-2 text-base sm:text-sm outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 dark:border-zinc-700 dark:bg-zinc-900";

export type SettingsTab = "speech" | "servers" | "sync" | "data" | "account" | "users" | "about";

const SETTINGS_TABS: { id: SettingsTab; label: string }[] = [
  { id: "speech", label: "Speech & Models" },
  { id: "servers", label: "API & Local Servers" },
  { id: "sync", label: "Library Sync" },
  { id: "data", label: "Cache & Data" },
  { id: "account", label: "Account" },
  { id: "users", label: "Users" },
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
          placeholder="Personal sync token (vxs_…) or server API key"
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
                        ? " — authentication failed; enter a personal sync token (vxs_…) or the server API key above."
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

function formatDateTime(iso: string | null): string {
  if (!iso) return "never";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "never" : d.toLocaleString();
}

function randomPassword(length = 16): string {
  const chars =
    "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!@#$%&*";
  const buf = new Uint32Array(length);
  crypto.getRandomValues(buf);
  return Array.from(buf, (n) => chars[n % chars.length]).join("");
}

function RoleBadge({ role }: { role: UserRole }) {
  return role === "admin" ? (
    <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-700 dark:bg-emerald-900/60 dark:text-emerald-300">
      Admin
    </span>
  ) : (
    <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] font-bold text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
      User
    </span>
  );
}

function EnableMultiUserCard({ onEnabled }: { onEnabled: () => Promise<void> }) {
  const [show, setShow] = useState(false);
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();

  async function submit() {
    const name = username.trim();
    if (!name) {
      setError("Choose a username.");
      return;
    }
    if (password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }
    if (password !== confirm) {
      setError("Passwords do not match.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.authSetup({
        username: name,
        displayName: displayName.trim() || undefined,
        password,
      });
      toast.success("Multi-user accounts enabled.");
      setShow(false);
      await onEnabled();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Setup failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-xl border border-zinc-200 p-4 dark:border-zinc-800">
      <h4 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
        Enable Multi-User Accounts
      </h4>
      <p className="mt-1 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
        Give every person an isolated library with roles (admins manage users
        and server settings, users manage their own books) plus personal sync
        tokens for Desktop/Mobile apps. Existing library data will belong to
        the first admin account.
      </p>
      {!show ? (
        <button
          type="button"
          onClick={() => setShow(true)}
          className="mt-3 flex min-h-[44px] items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
        >
          <UserPlus size={15} />
          Set up first admin…
        </button>
      ) : (
        <form
          className="mt-3 space-y-2.5"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-zinc-600 dark:text-zinc-300">
                Username
              </span>
              <input
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="admin"
                autoComplete="username"
                spellCheck={false}
                className={inputCls}
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-zinc-600 dark:text-zinc-300">
                Display name (optional)
              </span>
              <input
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Alex"
                autoComplete="nickname"
                spellCheck={false}
                className={inputCls}
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-zinc-600 dark:text-zinc-300">
                Password (min 8)
              </span>
              <div className="relative">
                <input
                  type={showPw ? "text" : "password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  autoComplete="new-password"
                  spellCheck={false}
                  className={`${inputCls} pr-11`}
                />
                <button
                  type="button"
                  onClick={() => setShowPw((v) => !v)}
                  aria-label={showPw ? "Hide password" : "Show password"}
                  className="absolute right-1 top-1/2 flex min-h-[36px] min-w-[36px] -translate-y-1/2 items-center justify-center rounded text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
                >
                  {showPw ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-zinc-600 dark:text-zinc-300">
                Confirm password
              </span>
              <input
                type="password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                placeholder="••••••••"
                autoComplete="new-password"
                spellCheck={false}
                className={inputCls}
              />
            </label>
          </div>
          {error && (
            <p className="text-xs text-red-600 dark:text-red-400">{error}</p>
          )}
          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              disabled={busy}
              className="flex min-h-[44px] items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
            >
              {busy && <Loader2 size={15} className="animate-spin" />}
              Create admin account
            </button>
            <button
              type="button"
              onClick={() => {
                setShow(false);
                setError(null);
              }}
              className="min-h-[44px] rounded-lg px-4 py-2 text-sm font-medium text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              Cancel
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

type AuthedMultiUser = Extract<
  AuthStatus,
  { mode: "multi-user"; state: "authenticated" }
>;

function AccountSection({
  auth,
  refreshAuth,
  isAdmin,
}: {
  auth: AuthedMultiUser;
  refreshAuth: () => Promise<void>;
  isAdmin: boolean;
}) {
  const toast = useToast();
  const [displayName, setDisplayName] = useState(auth.user.displayName);
  const [savingName, setSavingName] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [pwBusy, setPwBusy] = useState(false);
  const [pwError, setPwError] = useState<string | null>(null);
  const [sessionsCount, setSessionsCount] = useState<number | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [tokens, setTokens] = useState<ApiTokenSummary[]>([]);
  const [tokensLoading, setTokensLoading] = useState(true);
  const [newLabel, setNewLabel] = useState("");
  const [creating, setCreating] = useState(false);
  const [revealed, setRevealed] = useState<{ label: string; secret: string } | null>(null);
  const [revokingToken, setRevokingToken] = useState<string | null>(null);
  const isLocal = auth.user.authSource === "local";

  useEffect(() => {
    setDisplayName(auth.user.displayName);
  }, [auth.user.displayName]);

  useEffect(() => {
    let live = true;
    api
      .getAccount()
      .then((r) => {
        if (live) setSessionsCount(r.sessionsCount);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  async function loadTokens() {
    try {
      const r = await api.listApiTokens();
      setTokens(r.tokens);
    } catch {
      // Token list is best-effort; creation errors still surface.
    } finally {
      setTokensLoading(false);
    }
  }

  useEffect(() => {
    void loadTokens();
  }, []);

  async function copyText(text: string, message: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(message);
    } catch {
      toast.error("Copy failed — select the text manually.");
    }
  }

  async function saveName() {
    const name = displayName.trim();
    if (!name) {
      toast.error("Display name cannot be empty.");
      return;
    }
    setSavingName(true);
    try {
      await api.updateAccount({ displayName: name });
      toast.success("Display name saved.");
      await refreshAuth();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to save.");
    } finally {
      setSavingName(false);
    }
  }

  async function changePw() {
    if (!currentPassword) {
      setPwError("Enter your current password.");
      return;
    }
    if (newPassword.length < 8) {
      setPwError("New password must be at least 8 characters.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setPwError("New passwords do not match.");
      return;
    }
    setPwBusy(true);
    setPwError(null);
    try {
      const r = await api.changePassword({ currentPassword, newPassword });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setSessionsCount((n) => (n === null ? n : Math.max(1, n - r.revokedOtherSessions)));
      toast.success("Password changed.");
    } catch (e) {
      setPwError(e instanceof Error ? e.message : "Password change failed.");
    } finally {
      setPwBusy(false);
    }
  }

  async function revokeOthers() {
    setRevoking(true);
    try {
      const r = await api.revokeOtherSessions();
      setSessionsCount(1);
      toast.success(
        r.revoked > 0
          ? `Signed out ${r.revoked} other device${r.revoked === 1 ? "" : "s"}.`
          : "No other devices signed in.",
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to sign out others.");
    } finally {
      setRevoking(false);
    }
  }

  async function createToken() {
    const label = newLabel.trim();
    if (!label) {
      toast.error("Give the token a label first.");
      return;
    }
    setCreating(true);
    try {
      const r = await api.createApiToken({ label });
      setRevealed({ label: r.token.label, secret: r.secret });
      setNewLabel("");
      setTokens((list) => [r.token, ...list]);
      toast.success("Token generated — copy it now.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to create token.");
    } finally {
      setCreating(false);
    }
  }

  async function revokeToken(id: string) {
    setRevokingToken(id);
    try {
      await api.revokeApiToken(id);
      setTokens((list) => list.filter((t) => t.id !== id));
      toast.success("Token revoked.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to revoke token.");
    } finally {
      setRevokingToken(null);
    }
  }

  return (
    <div className="space-y-5">
      <Section title="Profile">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="font-mono text-zinc-700 dark:text-zinc-200">
            @{auth.user.username}
          </span>
          <RoleBadge role={auth.user.role} />
          {auth.user.authSource === "proxy" && (
            <span className="rounded-full bg-sky-100 px-2 py-0.5 text-[10px] font-bold text-sky-700 dark:bg-sky-900/60 dark:text-sky-300">
              SSO
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <label className="min-w-[200px] flex-1">
            <span className="mb-1 block text-xs font-medium text-zinc-600 dark:text-zinc-300">
              Display name
            </span>
            <input
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              spellCheck={false}
              autoComplete="nickname"
              className={`${inputCls} min-h-[44px]`}
            />
          </label>
          <button
            type="button"
            onClick={() => void saveName()}
            disabled={savingName || displayName.trim() === auth.user.displayName}
            className="flex min-h-[44px] items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
          >
            {savingName && <Loader2 size={15} className="animate-spin" />}
            Save
          </button>
        </div>
      </Section>

      <Section title="Password & Sessions">
        {isLocal ? (
          <>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-zinc-600 dark:text-zinc-300">
                  Current password
                </span>
                <input
                  type="password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  autoComplete="current-password"
                  spellCheck={false}
                  className={inputCls}
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-zinc-600 dark:text-zinc-300">
                  New password
                </span>
                <input
                  type="password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  autoComplete="new-password"
                  spellCheck={false}
                  className={inputCls}
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-zinc-600 dark:text-zinc-300">
                  Confirm new
                </span>
                <input
                  type="password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  autoComplete="new-password"
                  spellCheck={false}
                  className={inputCls}
                />
              </label>
            </div>
            {pwError && (
              <p className="text-xs text-red-600 dark:text-red-400">{pwError}</p>
            )}
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void changePw()}
                disabled={pwBusy}
                className="flex min-h-[44px] items-center gap-1.5 rounded-lg border border-zinc-300 px-3 py-2 text-sm font-medium hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:hover:bg-zinc-800"
              >
                {pwBusy && <Loader2 size={14} className="animate-spin" />}
                Change password
              </button>
              <button
                type="button"
                onClick={() => void revokeOthers()}
                disabled={revoking}
                className="flex min-h-[44px] items-center gap-1.5 rounded-lg border border-zinc-300 px-3 py-2 text-sm font-medium hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:hover:bg-zinc-800"
              >
                {revoking && <Loader2 size={14} className="animate-spin" />}
                Sign out other devices
                {sessionsCount !== null && sessionsCount > 1 && (
                  <span className="rounded-full bg-zinc-100 px-1.5 py-0.5 text-[11px] font-bold tabular-nums text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                    {sessionsCount - 1}
                  </span>
                )}
              </button>
            </div>
            {sessionsCount !== null && (
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                {sessionsCount} active session{sessionsCount === 1 ? "" : "s"}.
              </p>
            )}
          </>
        ) : (
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            Signed in via SSO — your password and sessions are managed by your
            identity provider.
          </p>
        )}
      </Section>

      <Section title="Personal Sync Tokens">
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          {isAdmin
            ? "Desktop and mobile apps authenticate with a personal token instead of your password."
            : "Desktop and mobile apps sync with a personal token: generate one here, then paste it as the API key in that app's Library Sync settings."}
        </p>
        <div className="flex flex-wrap gap-2">
          <input
            type="text"
            value={newLabel}
            onChange={(e) => setNewLabel(e.target.value)}
            placeholder="Token label, e.g. My phone"
            aria-label="New token label"
            spellCheck={false}
            autoComplete="off"
            className={`${inputCls} min-h-[44px] min-w-[200px] flex-1`}
          />
          <button
            type="button"
            onClick={() => void createToken()}
            disabled={creating}
            className="flex min-h-[44px] items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
          >
            {creating && <Loader2 size={15} className="animate-spin" />}
            <Plus size={15} />
            Generate token
          </button>
        </div>
        {revealed && (
          <div className="rounded-lg border border-emerald-300 bg-emerald-50 p-3 dark:border-emerald-800 dark:bg-emerald-950/40">
            <p className="text-xs font-semibold text-emerald-800 dark:text-emerald-200">
              New token for “{revealed.label}” — copy it now, it won&apos;t be
              shown again.
            </p>
            <div className="mt-2 flex items-center gap-2">
              <code className="min-w-0 flex-1 break-all rounded bg-white px-2 py-1.5 font-mono text-xs text-zinc-900 dark:bg-zinc-900 dark:text-zinc-100">
                {revealed.secret}
              </code>
              <button
                type="button"
                onClick={() => void copyText(revealed.secret, "Token copied.")}
                className="flex min-h-[44px] shrink-0 items-center gap-1 rounded-lg border border-emerald-300 px-3 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 dark:border-emerald-700 dark:text-emerald-200 dark:hover:bg-emerald-950"
              >
                <Copy size={13} />
                Copy
              </button>
            </div>
          </div>
        )}
        {tokensLoading ? (
          <p className="flex items-center gap-1.5 text-xs text-zinc-500">
            <Loader2 size={13} className="animate-spin" /> Loading tokens…
          </p>
        ) : tokens.length === 0 ? (
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            No tokens yet.
          </p>
        ) : (
          <ul className="space-y-2">
            {tokens.map((t) => (
              <li
                key={t.id}
                className="flex flex-wrap items-center gap-2 rounded-lg border border-zinc-200 px-3 py-2 text-xs dark:border-zinc-800"
              >
                <span className="font-medium text-zinc-800 dark:text-zinc-100">
                  {t.label}
                </span>
                <code className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[11px] text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                  {t.tokenPrefix}…
                </code>
                <span className="text-zinc-500 dark:text-zinc-400">
                  created {formatDateTime(t.createdAt)} · last used{" "}
                  {formatDateTime(t.lastUsedAt)}
                </span>
                <button
                  type="button"
                  onClick={() => void revokeToken(t.id)}
                  disabled={revokingToken === t.id}
                  className="ml-auto flex min-h-[36px] items-center gap-1 rounded-lg border border-zinc-300 px-2.5 py-1 text-xs font-medium text-red-600 hover:bg-red-50 disabled:opacity-50 dark:border-zinc-700 dark:text-red-400 dark:hover:bg-red-950/40"
                >
                  {revokingToken === t.id && (
                    <Loader2 size={12} className="animate-spin" />
                  )}
                  Revoke
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}

function UserCard({
  u,
  isSelf,
  onChanged,
}: {
  u: AdminUserSummary;
  isSelf: boolean;
  onChanged: () => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [showReset, setShowReset] = useState(false);
  const [resetPw, setResetPw] = useState("");
  const [showDelete, setShowDelete] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState("");
  const [quotaMb, setQuotaMb] = useState(
    u.quotaBytes ? String(Math.round(u.quotaBytes / 1024 / 1024)) : "",
  );
  const initial = ((u.displayName || u.username || "?")[0] ?? "?").toUpperCase();

  async function saveQuota() {
    const trimmed = quotaMb.trim();
    const mb = trimmed === "" ? NaN : Number(trimmed);
    if (trimmed !== "" && !(mb >= 0)) {
      toast.error("Quota must be a number of MB (blank = unlimited).");
      return;
    }
    await mutate("Quota saved.", () =>
      api.adminUpdateUser(u.id, {
        quotaBytes:
          trimmed === "" || mb === 0 ? null : Math.round(mb * 1024 * 1024),
      }),
    );
  }

  async function mutate(label: string, fn: () => Promise<unknown>) {
    setBusy(true);
    try {
      await fn();
      toast.success(label);
      onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Update failed.");
    } finally {
      setBusy(false);
    }
  }

  async function copyText(text: string, message: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(message);
    } catch {
      toast.error("Copy failed — select the text manually.");
    }
  }

  async function resetPassword() {
    if (resetPw.length < 8) {
      toast.error("New password must be at least 8 characters.");
      return;
    }
    setBusy(true);
    try {
      await api.adminResetUserPassword(u.id, resetPw);
      toast.success(`Password reset for @${u.username}.`);
      setShowReset(false);
      setResetPw("");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Reset failed.");
    } finally {
      setBusy(false);
    }
  }

  async function deleteUser() {
    if (deleteConfirm.trim() !== u.username) {
      toast.error(`Type "${u.username}" to confirm.`);
      return;
    }
    setBusy(true);
    try {
      await api.adminDeleteUser(u.id);
      toast.success(`Deleted @${u.username}.`);
      onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Delete failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
      <div className="flex items-center gap-2.5">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-zinc-200 text-sm font-bold text-zinc-700 dark:bg-zinc-700 dark:text-zinc-200">
          {initial}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            {u.displayName || u.username}
          </p>
          <p className="truncate text-xs text-zinc-500 dark:text-zinc-400">
            @{u.username} · {u.docCount} doc{u.docCount === 1 ? "" : "s"} ·{" "}
            {formatBytes(u.storageBytes ?? 0)}
            {u.quotaBytes ? ` / ${formatBytes(u.quotaBytes)}` : ""} · last
            login {formatDateTime(u.lastLoginAt)}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap justify-end gap-1">
          {u.role === "admin" && <RoleBadge role="admin" />}
          {u.disabled && (
            <span className="rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-bold text-red-700 dark:bg-red-950/60 dark:text-red-300">
              Disabled
            </span>
          )}
          {u.authSource === "proxy" && (
            <span className="rounded-full bg-sky-100 px-2 py-0.5 text-[10px] font-bold text-sky-700 dark:bg-sky-900/60 dark:text-sky-300">
              SSO
            </span>
          )}
          {isSelf && (
            <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] font-bold text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
              You
            </span>
          )}
        </div>
      </div>

      <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-zinc-100 pt-2.5 text-xs dark:border-zinc-800/60">
        <label className="flex items-center gap-1.5 text-zinc-600 dark:text-zinc-300">
          <input
            type="checkbox"
            checked={u.allowServerGeminiKey}
            disabled={busy}
            onChange={() =>
              void mutate(
                "Server Gemini key preference saved.",
                () =>
                  api.adminUpdateUser(u.id, {
                    allowServerGeminiKey: !u.allowServerGeminiKey,
                  }),
              )
            }
            className="h-4 w-4 accent-emerald-600"
          />
          Server Gemini key
        </label>
        <label className="flex items-center gap-1.5 text-zinc-600 dark:text-zinc-300">
          Role
          <select
            value={u.role}
            disabled={busy || isSelf}
            onChange={(e) =>
              void mutate("Role updated.", () =>
                api.adminUpdateUser(u.id, { role: e.target.value as UserRole }),
              )
            }
            className="rounded-md border border-zinc-300 bg-transparent px-1.5 py-1 text-xs disabled:opacity-50 dark:border-zinc-700"
          >
            <option value="user">user</option>
            <option value="admin">admin</option>
          </select>
        </label>
        <label className="flex items-center gap-1.5 text-zinc-600 dark:text-zinc-300">
          Quota
          <input
            type="number"
            min="0"
            value={quotaMb}
            disabled={busy}
            onChange={(e) => setQuotaMb(e.target.value)}
            placeholder="MB"
            aria-label={`Disk quota in MB for @${u.username} (blank = unlimited)`}
            className="w-20 rounded-md border border-zinc-300 bg-transparent px-1.5 py-1 text-xs disabled:opacity-50 dark:border-zinc-700"
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => void saveQuota()}
            className="rounded-md border border-zinc-300 px-2 py-1 text-xs font-medium hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:hover:bg-zinc-800"
          >
            Save
          </button>
        </label>
        <button
          type="button"
          disabled={busy || isSelf}
          onClick={() =>
            void mutate(u.disabled ? "User enabled." : "User disabled.", () =>
              api.adminUpdateUser(u.id, { disabled: !u.disabled }),
            )
          }
          className="rounded-md border border-zinc-300 px-2 py-1 text-xs font-medium hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:hover:bg-zinc-800"
        >
          {u.disabled ? "Enable" : "Disable"}
        </button>
        {u.authSource === "local" && (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setShowReset((v) => !v);
              setResetPw("");
            }}
            className="rounded-md border border-zinc-300 px-2 py-1 text-xs font-medium hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:hover:bg-zinc-800"
          >
            Reset password
          </button>
        )}
        <button
          type="button"
          disabled={busy || isSelf}
          onClick={() => {
            setShowDelete((v) => !v);
            setDeleteConfirm("");
          }}
          className="rounded-md border border-red-200 px-2 py-1 text-xs font-medium text-red-600 hover:bg-red-50 disabled:opacity-50 dark:border-red-900/60 dark:text-red-400 dark:hover:bg-red-950/40"
        >
          Delete
        </button>
      </div>

      {showReset && (
        <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg bg-zinc-50 p-2 dark:bg-zinc-800/50">
          <input
            type="text"
            value={resetPw}
            onChange={(e) => setResetPw(e.target.value)}
            placeholder="New password (min 8)"
            spellCheck={false}
            autoComplete="off"
            className={`${inputCls} min-w-[160px] flex-1`}
          />
          <button
            type="button"
            onClick={() => setResetPw(randomPassword())}
            className="min-h-[36px] rounded-md border border-zinc-300 px-2.5 py-1 text-xs font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
          >
            Generate
          </button>
          <button
            type="button"
            disabled={!resetPw}
            onClick={() => void copyText(resetPw, "Password copied.")}
            aria-label="Copy new password"
            className="flex min-h-[36px] min-w-[36px] items-center justify-center rounded-md border border-zinc-300 px-2 py-1 text-xs hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:hover:bg-zinc-800"
          >
            <Copy size={13} />
          </button>
          <button
            type="button"
            disabled={busy || !resetPw}
            onClick={() => void resetPassword()}
            className="flex min-h-[36px] items-center gap-1 rounded-md bg-emerald-600 px-3 py-1 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
          >
            {busy && <Loader2 size={12} className="animate-spin" />}
            Save
          </button>
        </div>
      )}

      {showDelete && (
        <div className="mt-2 rounded-lg bg-red-50 p-2 dark:bg-red-950/30">
          <p className="text-xs text-red-700 dark:text-red-300">
            Type <strong className="font-mono">{u.username}</strong> to confirm
            deletion and all of their documents.
          </p>
          <div className="mt-1.5 flex gap-2">
            <input
              type="text"
              value={deleteConfirm}
              onChange={(e) => setDeleteConfirm(e.target.value)}
              placeholder={u.username}
              spellCheck={false}
              autoComplete="off"
              className={inputCls}
            />
            <button
              type="button"
              disabled={busy || deleteConfirm.trim() !== u.username}
              onClick={() => void deleteUser()}
              className="flex shrink-0 items-center gap-1 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
            >
              {busy && <Loader2 size={12} className="animate-spin" />}
              Delete
            </button>
          </div>
        </div>
      )}
    </li>
  );
}

function InvitesSection() {
  const toast = useToast();
  const [invites, setInvites] = useState<InviteSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [role, setRole] = useState<UserRole>("user");
  const [maxUses, setMaxUses] = useState("1");
  const [expiresDays, setExpiresDays] = useState("7");
  const [creating, setCreating] = useState(false);
  const [revealed, setRevealed] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);

  async function load() {
    try {
      const r = await api.adminListInvites();
      setInvites(r.invites);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to load invites.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function create() {
    const uses = Math.max(1, Math.floor(Number(maxUses) || 1));
    const expTrimmed = expiresDays.trim();
    const expDays = expTrimmed === "" ? null : Math.floor(Number(expTrimmed));
    if (expTrimmed !== "" && !(expDays !== null && expDays >= 0)) {
      toast.error("Expiry must be a number of days (blank = never).");
      return;
    }
    setCreating(true);
    try {
      const r = await api.adminCreateInvite({
        role,
        maxUses: uses,
        expiresInDays: expDays ?? undefined,
      });
      setRevealed(r.code);
      toast.success("Invite code created.");
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to create invite.");
    } finally {
      setCreating(false);
    }
  }

  async function revoke(id: string) {
    setRevoking(id);
    try {
      await api.adminRevokeInvite(id);
      toast.success("Invite revoked.");
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to revoke invite.");
    } finally {
      setRevoking(null);
    }
  }

  return (
    <Section title="Invite codes">
      <div className="flex flex-wrap items-end gap-2">
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-zinc-600 dark:text-zinc-300">
            Role
          </span>
          <select
            value={role}
            onChange={(e) => setRole(e.target.value as UserRole)}
            className={`${inputCls} min-h-[44px] w-28`}
          >
            <option value="user">user</option>
            <option value="admin">admin</option>
          </select>
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-zinc-600 dark:text-zinc-300">
            Max uses
          </span>
          <input
            type="number"
            min="1"
            value={maxUses}
            onChange={(e) => setMaxUses(e.target.value)}
            className={`${inputCls} min-h-[44px] w-24`}
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-zinc-600 dark:text-zinc-300">
            Expires in days <span className="font-normal">(blank = never)</span>
          </span>
          <input
            type="number"
            min="0"
            value={expiresDays}
            onChange={(e) => setExpiresDays(e.target.value)}
            placeholder="never"
            className={`${inputCls} min-h-[44px] w-32`}
          />
        </label>
        <button
          type="button"
          onClick={() => void create()}
          disabled={creating}
          className="flex min-h-[44px] items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
        >
          {creating && <Loader2 size={15} className="animate-spin" />}
          Create invite
        </button>
      </div>
      {revealed && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2.5 dark:border-emerald-800 dark:bg-emerald-950/50">
          <p className="min-w-0 flex-1 font-mono text-sm font-semibold break-all text-emerald-900 dark:text-emerald-200">
            {revealed}
          </p>
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard
                .writeText(revealed)
                .then(() => toast.success("Invite code copied."))
                .catch(() =>
                  toast.error("Copy failed — select the code manually."),
                );
            }}
            className="flex min-h-[36px] items-center gap-1 rounded-md bg-emerald-600 px-2.5 text-xs font-semibold text-white hover:bg-emerald-700 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
          >
            <Copy size={13} /> Copy
          </button>
          <button
            type="button"
            onClick={() => setRevealed(null)}
            className="min-h-[36px] rounded-md px-2.5 text-xs font-medium text-emerald-800 hover:bg-emerald-100 dark:text-emerald-300 dark:hover:bg-emerald-900/50"
          >
            Dismiss
          </button>
        </div>
      )}
      {loading ? (
        <p className="flex items-center gap-2 py-2 text-xs text-zinc-500">
          <Loader2 size={14} className="animate-spin" /> Loading invites…
        </p>
      ) : invites.length === 0 ? (
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          No invite codes yet.
        </p>
      ) : (
        <ul className="space-y-2">
          {invites.map((inv) => {
            const revoked = inv.revokedAt !== null;
            const expired =
              !revoked &&
              inv.expiresAt !== null &&
              new Date(inv.expiresAt).getTime() < Date.now();
            return (
              <li
                key={inv.id}
                className="flex flex-wrap items-center gap-2 rounded-xl border border-zinc-200 px-3 py-2 text-xs dark:border-zinc-800"
              >
                <span className="font-mono font-semibold text-zinc-800 dark:text-zinc-100">
                  {inv.codePrefix}…
                </span>
                <RoleBadge role={inv.role} />
                <span className="text-zinc-500 dark:text-zinc-400">
                  {inv.uses}/{inv.maxUses} uses
                </span>
                <span
                  className={
                    revoked || expired
                      ? "font-medium text-red-600 dark:text-red-400"
                      : "text-zinc-500 dark:text-zinc-400"
                  }
                >
                  {revoked
                    ? "revoked"
                    : inv.expiresAt
                      ? `expires ${formatDateTime(inv.expiresAt)}`
                      : "never expires"}
                </span>
                {!revoked && (
                  <button
                    type="button"
                    disabled={revoking === inv.id}
                    onClick={() => void revoke(inv.id)}
                    className="ml-auto flex min-h-[36px] items-center gap-1 rounded-md border border-red-200 px-2.5 font-medium text-red-600 hover:bg-red-50 disabled:opacity-50 dark:border-red-900/60 dark:text-red-400 dark:hover:bg-red-950/40"
                  >
                    {revoking === inv.id && (
                      <Loader2 size={12} className="animate-spin" />
                    )}
                    Revoke
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}

function UsersSection({ auth }: { auth: AuthedMultiUser }) {
  const toast = useToast();
  const [users, setUsers] = useState<AdminUserSummary[]>([]);
  const [registrationOpen, setRegistrationOpen] = useState(false);
  const [allowDefault, setAllowDefault] = useState(false);
  const [sharedCache, setSharedCache] = useState(false);
  const [serverKeyConfigured, setServerKeyConfigured] = useState(false);
  const [loading, setLoading] = useState(true);
  const [showNew, setShowNew] = useState(false);
  const [nuName, setNuName] = useState("");
  const [nuDisplay, setNuDisplay] = useState("");
  const [nuRole, setNuRole] = useState<UserRole>("user");
  const [nuPassword, setNuPassword] = useState("");
  const [nuQuotaMb, setNuQuotaMb] = useState("");
  const [nuAllowKey, setNuAllowKey] = useState(false);
  const [nuBusy, setNuBusy] = useState(false);
  const [allowInit, setAllowInit] = useState(false);

  async function load() {
    try {
      const r = await api.adminListUsers();
      setUsers(r.users);
      setRegistrationOpen(r.registrationOpen);
      setAllowDefault(r.allowServerGeminiKeyDefault);
      setSharedCache(r.sharedAudioCache ?? false);
      setServerKeyConfigured(r.serverKeyConfigured);
      if (!allowInit) {
        setNuAllowKey(r.allowServerGeminiKeyDefault);
        setAllowInit(true);
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to load users.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function savePolicy(patch: {
    registrationOpen?: boolean;
    allowServerGeminiKeyDefault?: boolean;
    sharedAudioCache?: boolean;
  }) {
    try {
      const r = await api.adminUpdateAuthSettings(patch);
      setRegistrationOpen(r.registrationOpen);
      setAllowDefault(r.allowServerGeminiKeyDefault);
      if (r.sharedAudioCache !== undefined) setSharedCache(r.sharedAudioCache);
      toast.success("Server policy saved.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to save policy.");
    }
  }

  async function copyText(text: string, message: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(message);
    } catch {
      toast.error("Copy failed — select the text manually.");
    }
  }

  async function createUser() {
    const name = nuName.trim();
    if (!name) {
      toast.error("Choose a username.");
      return;
    }
    if (nuPassword.length < 8) {
      toast.error("Password must be at least 8 characters.");
      return;
    }
    const quotaTrimmed = nuQuotaMb.trim();
    const quotaMb = quotaTrimmed === "" ? NaN : Number(quotaTrimmed);
    if (quotaTrimmed !== "" && !(quotaMb >= 0)) {
      toast.error("Quota must be a number of MB (blank = unlimited).");
      return;
    }
    setNuBusy(true);
    try {
      await api.adminCreateUser({
        username: name,
        displayName: nuDisplay.trim() || undefined,
        password: nuPassword,
        role: nuRole,
        allowServerGeminiKey: nuAllowKey,
        quotaBytes:
          quotaTrimmed === "" || quotaMb === 0
            ? null
            : Math.round(quotaMb * 1024 * 1024),
      });
      toast.success(`Created @${name}.`);
      setShowNew(false);
      setNuName("");
      setNuDisplay("");
      setNuRole("user");
      setNuPassword("");
      setNuQuotaMb("");
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to create user.");
    } finally {
      setNuBusy(false);
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center gap-2 py-10 text-sm text-zinc-500">
        <Loader2 className="animate-spin" size={18} /> Loading users…
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <Section title="Server policy">
        <label className="flex min-h-[44px] cursor-pointer items-center gap-2 rounded-lg border border-zinc-200 px-3 py-2 text-sm hover:bg-zinc-50 dark:border-zinc-800 dark:hover:bg-zinc-800/50">
          <input
            type="checkbox"
            checked={registrationOpen}
            onChange={(e) => void savePolicy({ registrationOpen: e.target.checked })}
            className="h-4 w-4 accent-emerald-600"
          />
          <span className="font-medium">Allow self-registration</span>
        </label>
        <div className="rounded-lg border border-zinc-200 px-3 py-2 dark:border-zinc-800">
          <label className="flex min-h-[44px] cursor-pointer items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={allowDefault}
              onChange={(e) =>
                void savePolicy({ allowServerGeminiKeyDefault: e.target.checked })
              }
              className="h-4 w-4 accent-emerald-600"
            />
            <span className="font-medium">
              Allow new users to use server Gemini API key by default
            </span>
          </label>
          <p className="mt-1 flex items-center gap-1.5 pl-6 text-xs text-zinc-500 dark:text-zinc-400">
            Server key (GEMINI_API_KEY)
            <span
              className={`rounded-full px-1.5 py-px text-[10px] font-bold ${
                serverKeyConfigured
                  ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/60 dark:text-emerald-300"
                  : "bg-zinc-100 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400"
              }`}
            >
              {serverKeyConfigured ? "set" : "not set"}
            </span>
          </p>
        </div>
        <div className="rounded-lg border border-zinc-200 px-3 py-2 dark:border-zinc-800">
          <label className="flex min-h-[44px] cursor-pointer items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={sharedCache}
              onChange={(e) =>
                void savePolicy({ sharedAudioCache: e.target.checked })
              }
              className="h-4 w-4 accent-emerald-600"
            />
            <span className="font-medium">Shared deduplicated audio cache</span>
          </label>
          <p className="mt-1 pl-6 text-xs text-zinc-500 dark:text-zinc-400">
            Deduplicate synthesized TTS WAV files across users on disk while
            keeping each user&apos;s library private.
          </p>
        </div>
      </Section>

      <Section title="Users">
        {!showNew ? (
          <button
            type="button"
            onClick={() => setShowNew(true)}
            className="flex min-h-[44px] items-center gap-1.5 rounded-lg border border-zinc-300 px-3 py-2 text-sm font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
          >
            <UserPlus size={15} />
            New user
          </button>
        ) : (
          <div className="space-y-2.5 rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-zinc-600 dark:text-zinc-300">
                  Username
                </span>
                <input
                  type="text"
                  value={nuName}
                  onChange={(e) => setNuName(e.target.value)}
                  placeholder="sam"
                  autoComplete="off"
                  spellCheck={false}
                  className={inputCls}
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-zinc-600 dark:text-zinc-300">
                  Display name (optional)
                </span>
                <input
                  type="text"
                  value={nuDisplay}
                  onChange={(e) => setNuDisplay(e.target.value)}
                  placeholder="Sam"
                  autoComplete="off"
                  spellCheck={false}
                  className={inputCls}
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-zinc-600 dark:text-zinc-300">
                  Role
                </span>
                <select
                  value={nuRole}
                  onChange={(e) => setNuRole(e.target.value as UserRole)}
                  className={`${inputCls} min-h-[44px]`}
                >
                  <option value="user">user</option>
                  <option value="admin">admin</option>
                </select>
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-zinc-600 dark:text-zinc-300">
                  Quota (MB) <span className="font-normal">(optional, blank = unlimited)</span>
                </span>
                <input
                  type="number"
                  min="0"
                  value={nuQuotaMb}
                  onChange={(e) => setNuQuotaMb(e.target.value)}
                  placeholder="e.g. 500"
                  autoComplete="off"
                  spellCheck={false}
                  className={inputCls}
                />
              </label>
              <div>
                <span className="mb-1 block text-xs font-medium text-zinc-600 dark:text-zinc-300">
                  Password
                </span>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={nuPassword}
                    onChange={(e) => setNuPassword(e.target.value)}
                    placeholder="min 8 characters"
                    autoComplete="off"
                    spellCheck={false}
                    className={`${inputCls} min-w-0 flex-1`}
                  />
                  <button
                    type="button"
                    onClick={() => setNuPassword(randomPassword())}
                    className="shrink-0 rounded-lg border border-zinc-300 px-2.5 py-1 text-xs font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
                  >
                    Generate
                  </button>
                  <button
                    type="button"
                    disabled={!nuPassword}
                    onClick={() => void copyText(nuPassword, "Password copied.")}
                    aria-label="Copy password"
                    className="flex shrink-0 items-center justify-center rounded-lg border border-zinc-300 px-2.5 py-1 hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:hover:bg-zinc-800"
                  >
                    <Copy size={14} />
                  </button>
                </div>
              </div>
            </div>
            <label className="flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-300">
              <input
                type="checkbox"
                checked={nuAllowKey}
                onChange={(e) => setNuAllowKey(e.target.checked)}
                className="h-4 w-4 accent-emerald-600"
              />
              Allow server Gemini key
            </label>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void createUser()}
                disabled={nuBusy}
                className="flex min-h-[44px] items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
              >
                {nuBusy && <Loader2 size={15} className="animate-spin" />}
                Create user
              </button>
              <button
                type="button"
                onClick={() => setShowNew(false)}
                className="min-h-[44px] rounded-lg px-4 py-2 text-sm font-medium text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
        <ul className="space-y-2.5">
          {users.map((u) => (
            <UserCard
              key={u.id}
              u={u}
              isSelf={u.id === auth.user.id}
              onChanged={() => void load()}
            />
          ))}
        </ul>
        {users.length === 0 && (
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            No users found.
          </p>
        )}
      </Section>

      <InvitesSection />
    </div>
  );
}

type HealthData = Awaited<ReturnType<typeof api.health>>;

export function SettingsModal({
  onClose,
  onSaved,
  initialTab,
}: {
  onClose: () => void;
  onSaved: () => void;
  initialTab?: SettingsTab;
}) {
  const { auth, refreshAuth, signOut } = useUI();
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
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab ?? "speech");

  useEffect(() => {
    if (initialTab) setActiveTab(initialTab);
  }, [initialTab]);

  const isMultiUser = auth.mode === "multi-user" && auth.state === "authenticated";
  const isAdmin =
    !isMultiUser ||
    (auth.mode === "multi-user" &&
      auth.state === "authenticated" &&
      auth.user.role === "admin");
  const canEditLocalServers = settings?.canEditLocalServers ?? isAdmin;
  const visibleTabs = useMemo(() => {
    const ids: SettingsTab[] = !isMultiUser
      ? ["speech", "servers", "sync", "data", "account", "about"]
      : isAdmin
        ? ["speech", "servers", "sync", "data", "account", "users", "about"]
        : ["speech", "servers", "data", "account", "about"];
    return SETTINGS_TABS.filter((t) => ids.includes(t.id));
  }, [isMultiUser, isAdmin]);

  useEffect(() => {
    if (!visibleTabs.some((t) => t.id === activeTab)) {
      setActiveTab("speech");
    }
  }, [visibleTabs, activeTab]);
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
        ...(canEditLocalServers ? { ollamaUrl, localLlmUrl, localTtsUrl } : {}),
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
        keyTouched ||
        (canEditLocalServers &&
          (ollamaUrl !== (settings.ollamaUrl ?? "") ||
            localLlmUrl !== (settings.localLlmUrl ?? "") ||
            localTtsUrl !== (settings.localTtsUrl ?? "")))),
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
            className="flex flex-wrap gap-1 border-b border-zinc-200 pb-2 dark:border-zinc-800"
          >
            {visibleTabs.map((t) => (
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
                {isMultiUser ? (
                  <>
                    <p
                      className={`rounded-lg px-3 py-2 text-xs font-medium ${
                        settings?.canUseServerGeminiKey &&
                        settings?.serverKeyConfigured
                          ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                          : "bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300"
                      }`}
                    >
                      {settings?.canUseServerGeminiKey &&
                      settings?.serverKeyConfigured
                        ? "The server Gemini key is enabled for your account."
                        : "The server Gemini key is not enabled for your account."}
                    </p>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">
                      A personal key saved above is only yours — it overrides
                      the server key for your account. Get one free at
                      aistudio.google.com/apikey.
                    </p>
                  </>
                ) : (
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    {settings?.serverKeyConfigured
                      ? "A server-side GEMINI_API_KEY is configured; a key saved here overrides it."
                      : "Optional — free local NLP and local WAV voices work out of the box. Add a key (free at aistudio.google.com/apikey) only for Gemini cloud voices and multimodal Vision/Audio upgrades."}
                  </p>
                )}
              </Section>

              <Section title="Local Model Servers (Optional)">
                {!canEditLocalServers && (
                  <p className="rounded-lg bg-zinc-100 px-3 py-2 text-xs text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                    Local server endpoints are managed by your server
                    administrator.
                  </p>
                )}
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
                      disabled={!canEditLocalServers}
                      className={`${inputCls} min-h-[44px] disabled:opacity-60`}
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
                      disabled={!canEditLocalServers}
                      className={`${inputCls} min-h-[44px] disabled:opacity-60`}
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
                      disabled={!canEditLocalServers}
                      className={`${inputCls} min-h-[44px] disabled:opacity-60`}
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

          {activeTab === "account" && (
            <div className="space-y-5">
              {!isMultiUser ? (
                <Section title="Accounts">
                  <EnableMultiUserCard onEnabled={refreshAuth} />
                </Section>
              ) : auth.mode === "multi-user" &&
                auth.state === "authenticated" ? (
                <>
                  <AccountSection
                    auth={auth}
                    refreshAuth={refreshAuth}
                    isAdmin={isAdmin}
                  />
                  <Section title="Sign out">
                    {auth.via !== "proxy-header" ? (
                      <button
                        type="button"
                        onClick={() => void signOut()}
                        className="flex min-h-[44px] items-center gap-1.5 rounded-lg border border-zinc-300 px-3 py-2 text-sm font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
                      >
                        <LogOut size={15} />
                        Sign out of @{auth.user.username}
                      </button>
                    ) : (
                      <p className="text-xs text-zinc-500 dark:text-zinc-400">
                        Signed in via SSO.
                      </p>
                    )}
                  </Section>
                </>
              ) : null}
            </div>
          )}

          {activeTab === "users" &&
            auth.mode === "multi-user" &&
            auth.state === "authenticated" &&
            auth.user.role === "admin" && <UsersSection auth={auth} />}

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
