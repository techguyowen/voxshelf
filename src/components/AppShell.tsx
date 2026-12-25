"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { FloatingMiniPlayer } from "./FloatingMiniPlayer";
import { Header } from "./Header";
import { ToastProvider } from "./Toast";
import { AuthScreen } from "./AuthScreen";
import { api } from "@/lib/client";
import {
  performClientSignOut,
  readStoredSession,
  reconcileClientSession,
  stopAllClientAudio,
  subscribeAuthBroadcast,
} from "@/lib/clientSession";
import type { AuthStatus } from "@/lib/types";
import { getUserItem } from "@/lib/userStorage";
import { BatchAudiobookModal } from "./BatchAudiobookModal";
import { CommandPaletteModal } from "./CommandPaletteModal";
import { ImportModal, isImportTab, type ImportTab } from "./ImportModal";
import { KeyboardShortcutsModal } from "./KeyboardShortcutsModal";
import { QueueDrawer } from "./QueueDrawer";
import { SettingsModal, type SettingsTab } from "./SettingsModal";
import { StatsModal } from "./StatsModal";
import { TutorialModal } from "./TutorialModal";

interface UIContextValue {
  openImport: (tab?: ImportTab, initialFile?: File | null) => void;
  openSettings: (tab?: SettingsTab) => void;
  /** Bumped whenever settings are saved, so indicators refresh. */
  settingsRev: number;
  bumpSettings: () => void;
  shortcutsOpen: boolean;
  openShortcuts: () => void;
  closeShortcuts: () => void;
  openStats: () => void;
  openTutorial: () => void;
  openCommandPalette: () => void;
  openBatchAudiobook: () => void;
  openQueue: () => void;
  auth: AuthStatus;
  refreshAuth: () => Promise<void>;
  signOut: () => Promise<void>;
}

const UIContext = createContext<UIContextValue>({
  openImport: () => {},
  openSettings: () => {},
  settingsRev: 0,
  bumpSettings: () => {},
  shortcutsOpen: false,
  openShortcuts: () => {},
  closeShortcuts: () => {},
  openStats: () => {},
  openTutorial: () => {},
  openCommandPalette: () => {},
  openBatchAudiobook: () => {},
  openQueue: () => {},
  auth: { mode: "open", locked: false, authed: true, user: null, canEnableMultiUser: true },
  refreshAuth: async () => {},
  signOut: async () => {},
});

export function useUI() {
  return useContext(UIContext);
}

function isTypingTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

export function AppShell({ children }: { children: ReactNode }) {
  const [importOpen, setImportOpen] = useState(false);
  const [importTab, setImportTab] = useState<ImportTab | undefined>(undefined);
  const [importFile, setImportFile] = useState<File | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("speech");
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [statsOpen, setStatsOpen] = useState(false);
  const [tutorialOpen, setTutorialOpen] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [batchOpen, setBatchOpen] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [settingsRev, setSettingsRev] = useState(0);
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [offlineBlocked, setOfflineBlocked] = useState(false);
  const [offlineBanner, setOfflineBanner] = useState<string | null>(null);
  const shortcutHandledRef = useRef(false);
  const tutorialCheckedRef = useRef(false);

  const refreshAuth = useCallback(async () => {
    try {
      const status = await api.authStatus();
      await reconcileClientSession(status);
      setOfflineBlocked(false);
      setOfflineBanner(null);
      setAuth(status);
    } catch {
      const stored = readStoredSession();
      if (!stored || stored.mode === "open") {
        setOfflineBlocked(false);
        setOfflineBanner(null);
        setAuth({ mode: "open", locked: false, authed: true, user: null, canEnableMultiUser: true });
      } else if (stored.mode === "multi-user" && stored.userId) {
        const synthetic: AuthStatus = {
          mode: "multi-user",
          state: "authenticated",
          locked: true,
          authed: true,
          user: {
            id: stored.userId,
            username: stored.username ?? "offline",
            displayName: stored.username ?? "Offline",
            role: "user",
            authSource: "local",
            disabled: false,
            allowServerGeminiKey: false,
            createdAt: "",
            lastLoginAt: null,
          },
          via: "session",
          registrationOpen: false,
        };
        try {
          await reconcileClientSession(synthetic);
        } catch {
          // Offline storage alignment is best-effort.
        }
        setOfflineBlocked(false);
        setOfflineBanner(`Offline — viewing @${stored.username ?? "your"}'s downloaded books`);
        setAuth(synthetic);
      } else {
        setOfflineBlocked(true);
        setOfflineBanner(null);
        if (stored.mode === "api-key") {
          setAuth({ mode: "api-key", locked: true, authed: false, user: null, canEnableMultiUser: false });
        } else {
          setAuth({
            mode: "multi-user",
            state: "unauthenticated",
            locked: true,
            authed: false,
            user: null,
            registrationOpen: false,
            proxyOnly: false,
          });
        }
      }
    }
  }, []);

  useEffect(() => {
    void refreshAuth();
  }, [refreshAuth]);

  useEffect(() => {
    const onUnauthorized = () => {
      stopAllClientAudio();
      void refreshAuth();
    };
    window.addEventListener("voxshelf:unauthorized", onUnauthorized);
    return () => window.removeEventListener("voxshelf:unauthorized", onUnauthorized);
  }, [refreshAuth]);

  useEffect(
    () =>
      subscribeAuthBroadcast(() => {
        stopAllClientAudio();
        window.location.replace("/");
      }),
    [],
  );

  const signOut = useCallback(async () => {
    const multiUser = auth?.mode === "multi-user";
    const currentUserId =
      auth && auth.mode === "multi-user" && auth.state === "authenticated"
        ? auth.user.id
        : "default";
    await performClientSignOut(currentUserId, multiUser);
  }, [auth]);

  const openImport = useCallback((tab?: ImportTab, initialFile?: File | null) => {
    setImportTab(tab);
    setImportFile(initialFile ?? null);
    setImportOpen(true);
  }, []);
  const openSettings = useCallback((tab?: SettingsTab) => {
    if (tab) setSettingsTab(tab);
    setSettingsOpen(true);
  }, []);
  const openShortcuts = useCallback(() => setShortcutsOpen(true), []);
  const closeShortcuts = useCallback(() => setShortcutsOpen(false), []);
  const openStats = useCallback(() => setStatsOpen(true), []);
  const openTutorial = useCallback(() => setTutorialOpen(true), []);
  const openCommandPalette = useCallback(() => setCmdOpen(true), []);
  const openBatchAudiobook = useCallback(() => setBatchOpen(true), []);
  const openQueue = useCallback(() => setQueueOpen(true), []);
  const bumpSettings = useCallback(
    () => setSettingsRev((r) => r + 1),
    [],
  );

  // Register the PWA service worker (offline audio + assets).
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js").catch((err) => {
      console.warn("Service worker registration failed:", err);
    });
  }, []);

  // Handle PWA shortcut query params (?import=1&tab=..., ?batch=1, ?settings=1) on mount.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    let handled = false;

    if (params.get("import") === "1") {
      const rawTab = params.get("tab");
      const tab = rawTab && isImportTab(rawTab) ? rawTab : undefined;
      openImport(tab);
      params.delete("import");
      params.delete("tab");
      handled = true;
    }
    if (params.get("batch") === "1") {
      openBatchAudiobook();
      params.delete("batch");
      handled = true;
    }
    if (params.get("settings") === "1") {
      openSettings();
      params.delete("settings");
      handled = true;
    }

    if (handled) {
      shortcutHandledRef.current = true;
      const qs = params.toString();
      const nextUrl = `${window.location.pathname}${qs ? `?${qs}` : ""}${window.location.hash}`;
      window.history.replaceState(window.history.state, "", nextUrl);
    }
  }, [openImport, openBatchAudiobook, openSettings]);

  const authUserId = !auth
    ? null
    : auth.mode === "multi-user" && auth.state === "authenticated"
      ? auth.user.id
      : auth.authed
        ? "default"
        : null;

  useEffect(() => {
    tutorialCheckedRef.current = false;
  }, [authUserId]);

  // Open the onboarding tour automatically on first run once authenticated,
  // unless an explicit URL shortcut already opened another modal.
  useEffect(() => {
    if (!auth?.authed || tutorialCheckedRef.current) return;
    tutorialCheckedRef.current = true;
    if (shortcutHandledRef.current) return;
    try {
      if (getUserItem("voxshelf_tutorial_seen") === null) {
        setTutorialOpen(true);
      }
    } catch {
      // Private browsing / restricted storage: skip auto-open.
    }
  }, [auth?.authed, authUserId]);

  // Global "?" (Shift+/) toggles the shortcuts cheat sheet.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "?" || e.ctrlKey || e.metaKey || e.altKey) return;
      if (isTypingTarget(e.target)) return;
      e.preventDefault();
      setShortcutsOpen((v) => !v);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Global Cmd/Ctrl+K toggles the command palette.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.key === "k" || e.key === "K") && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setCmdOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Global "I" opens Import; Cmd/Ctrl+I works even while typing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const isI = e.key === "i" || e.key === "I";
      if (!isI) return;
      const isMod = e.metaKey || e.ctrlKey;
      if (isMod) {
        e.preventDefault();
        openImport();
        return;
      }
      if (e.altKey) return;
      if (isTypingTarget(e.target)) return;
      e.preventDefault();
      openImport();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openImport]);

  const value = useMemo(
    () => ({
      openImport,
      openSettings,
      settingsRev,
      bumpSettings,
      shortcutsOpen,
      openShortcuts,
      closeShortcuts,
      openStats,
      openTutorial,
      openCommandPalette,
      openBatchAudiobook,
      openQueue,
      auth: auth ?? { mode: "open", locked: false, authed: true, user: null, canEnableMultiUser: true } as AuthStatus,
      refreshAuth,
      signOut,
    }),
    [
      openImport,
      openSettings,
      settingsRev,
      bumpSettings,
      shortcutsOpen,
      openShortcuts,
      closeShortcuts,
      openStats,
      openTutorial,
      openCommandPalette,
      openBatchAudiobook,
      openQueue,
      auth,
      refreshAuth,
      signOut,
    ],
  );

  if (!auth) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center text-sm text-zinc-500">
        Loading…
      </div>
    );
  }

  if (offlineBlocked) {
    return (
      <ToastProvider>
        <div className="flex min-h-[80vh] items-center justify-center px-4">
          <div className="w-full max-w-sm rounded-xl border border-zinc-200 bg-white p-6 text-center dark:border-zinc-800 dark:bg-zinc-900">
            <h1 className="text-lg font-bold tracking-tight">Offline</h1>
            <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
              Offline — reconnect to sign in
            </p>
            <button
              type="button"
              onClick={() => void refreshAuth()}
              className="mt-4 w-full rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
            >
              Retry
            </button>
          </div>
        </div>
      </ToastProvider>
    );
  }

  if (!auth.authed) {
    return (
      <ToastProvider>
        <AuthScreen status={auth} onAuthenticated={() => void refreshAuth()} />
      </ToastProvider>
    );
  }

  return (
    <ToastProvider>
    <UIContext.Provider value={value}>
      {offlineBanner && (
        <div
          role="status"
          className="border-b border-amber-200 bg-amber-50 px-3 py-1.5 text-center text-xs font-medium text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-300"
        >
          {offlineBanner}
        </div>
      )}
      <Header
        onImport={openImport}
        onSettings={openSettings}
        onShortcuts={openShortcuts}
        settingsRev={settingsRev}
      />
      <main className="mx-auto w-full max-w-6xl px-3 pb-24 sm:px-6">
        {children}
      </main>
      {importOpen && (
        <ImportModal
          initialTab={importTab}
          initialFile={importFile}
          onClose={() => {
            setImportOpen(false);
            setImportTab(undefined);
            setImportFile(null);
          }}
        />
      )}
      {settingsOpen && (
        <SettingsModal
          initialTab={settingsTab}
          onClose={() => setSettingsOpen(false)}
          onSaved={bumpSettings}
        />
      )}
      {shortcutsOpen && (
        <KeyboardShortcutsModal onClose={closeShortcuts} />
      )}
      {statsOpen && <StatsModal onClose={() => setStatsOpen(false)} />}
      {tutorialOpen && (
        <TutorialModal
          onClose={() => setTutorialOpen(false)}
          onOpenImport={() => {
            setTutorialOpen(false);
            openImport();
          }}
          onOpenSettings={() => {
            setTutorialOpen(false);
            openSettings();
          }}
        />
      )}
      {cmdOpen && (
        <CommandPaletteModal
          onClose={() => setCmdOpen(false)}
          onOpenImport={(tab) => {
            setCmdOpen(false);
            openImport(tab);
          }}
          onOpenBatchAudiobook={() => {
            setCmdOpen(false);
            setBatchOpen(true);
          }}
          onOpenSettings={() => {
            setCmdOpen(false);
            openSettings();
          }}
          onOpenStats={() => {
            setCmdOpen(false);
            openStats();
          }}
          onOpenShortcuts={() => {
            setCmdOpen(false);
            openShortcuts();
          }}
          onOpenTutorial={() => {
            setCmdOpen(false);
            openTutorial();
          }}
        />
      )}
      {batchOpen && <BatchAudiobookModal onClose={() => setBatchOpen(false)} />}
      {queueOpen && <QueueDrawer onClose={() => setQueueOpen(false)} />}
      <FloatingMiniPlayer />
    </UIContext.Provider>
    </ToastProvider>
  );
}
