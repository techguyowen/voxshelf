"use client";

import { AudioLines, BarChart3, ChevronDown, Github, Headphones, HelpCircle, Keyboard, ListMusic, Lock, LogOut, Moon, Plus, Search, Settings, Sun, UserRound, Users } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/client";
import { getQueueState, subscribeQueue } from "@/lib/queue";
import { useUI } from "./AppShell";
import { useTheme } from "./ThemeContext";

function UserMenu({
  displayName,
  username,
  role,
  via,
}: {
  displayName: string;
  username: string;
  role: "admin" | "user";
  via: "session" | "proxy-header";
}) {
  const { openSettings, signOut } = useUI();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const initial = ((displayName || username || "?")[0] ?? "?").toUpperCase();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open ]);

  return (
    <div ref={wrapRef} className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`User menu for ${username}`}
        className="flex min-h-[44px] items-center gap-1.5 rounded-full border border-zinc-200 py-1 pl-1 pr-2 text-xs font-medium text-zinc-700 hover:bg-zinc-100 sm:min-h-0 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
      >
        <span className="flex h-[26px] w-[26px] items-center justify-center rounded-full bg-emerald-600 text-xs font-bold text-white dark:bg-emerald-500 dark:text-zinc-950">
          {initial}
        </span>
        <span className="hidden max-w-24 truncate sm:inline">{username}</span>
        <ChevronDown size={14} className="text-zinc-400" />
      </button>
      {open && (
        <div
          role="menu"
          className="absolute right-0 top-full z-50 mt-2 w-60 rounded-xl border border-zinc-200 bg-white p-1.5 shadow-lg dark:border-zinc-700 dark:bg-zinc-900"
        >
          <div className="px-2.5 py-2">
            <p className="truncate text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              {displayName || username}
            </p>
            <p className="truncate text-xs text-zinc-500 dark:text-zinc-400">
              @{username}
            </p>
            <div className="mt-1.5 flex flex-wrap gap-1">
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                  role === "admin"
                    ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/60 dark:text-emerald-300"
                    : "bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300"
                }`}
              >
                {role === "admin" ? "Admin" : "User"}
              </span>
              {via === "proxy-header" && (
                <span className="rounded-full bg-sky-100 px-2 py-0.5 text-[10px] font-bold text-sky-700 dark:bg-sky-900/60 dark:text-sky-300">
                  SSO
                </span>
              )}
            </div>
          </div>
          <button
            role="menuitem"
            onClick={() => {
              setOpen(false);
              openSettings("account");
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <UserRound size={15} />
            Account &amp; Sync Tokens
          </button>
          {role === "admin" && (
            <button
              role="menuitem"
              onClick={() => {
                setOpen(false);
                openSettings("users");
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              <Users size={15} />
              Manage Users
            </button>
          )}
          <div className="my-1 border-t border-zinc-200 dark:border-zinc-800" />
          {via !== "proxy-header" ? (
            <button
              role="menuitem"
              onClick={() => void signOut()}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              <LogOut size={15} />
              Sign out
            </button>
          ) : (
            <p className="px-2.5 py-2 text-xs text-zinc-400 dark:text-zinc-500">
              Signed in via SSO
            </p>
          )}
        </div>
      )}
    </div>
  );
}

export function Header({
  onImport,
  onSettings,
  onShortcuts,
  settingsRev,
}: {
  onImport: () => void;
  onSettings: () => void;
  onShortcuts: () => void;
  settingsRev: number;
}) {
  const { theme, toggle } = useTheme();
  const { openStats, openTutorial, openCommandPalette, openBatchAudiobook, openQueue, auth, signOut } = useUI();
  const [hasKey, setHasKey] = useState<boolean | null>(null);
  const [queueCount, setQueueCount] = useState(() =>
    typeof window === "undefined" ? 0 : getQueueState().items.length,
  );

  useEffect(() => subscribeQueue((s) => setQueueCount(s.items.length)), []);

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

  return (
    <header className="sticky top-0 z-40 border-b border-zinc-200 bg-white/90 backdrop-blur dark:border-zinc-800 dark:bg-zinc-950/90">
      <div className="mx-auto flex h-14 w-full max-w-6xl items-center gap-2 px-3 sm:px-6">
        <Link href="/" className="flex items-center gap-2" aria-label="VoxShelf home">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-600 text-white dark:bg-emerald-500 dark:text-zinc-950">
            <AudioLines size={18} strokeWidth={2.5} />
          </span>
          <span className="text-lg font-bold tracking-tight">
            VoxShelf
          </span>
        </Link>

        <nav className="ml-2 hidden items-center gap-1 sm:flex">
          <Link
            href="/"
            className="rounded-lg px-3 py-1.5 text-sm font-medium text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
          >
            Library
          </Link>
        </nav>

        <div className="ml-auto flex items-center gap-1 sm:gap-2">
          <button
            onClick={openCommandPalette}
            className="flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-full border border-zinc-200 px-2.5 py-1 text-xs font-medium text-zinc-600 hover:bg-zinc-100 sm:min-h-0 sm:min-w-0 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
            aria-label="Search library or run a command (Command K)"
            title="Search / Command Palette (⌘K)"
          >
            <Search size={15} />
            <span className="hidden sm:inline">Search</span>
            <kbd className="hidden rounded border border-zinc-300 px-1.5 py-0.5 text-[10px] font-semibold text-zinc-500 md:inline dark:border-zinc-700 dark:text-zinc-400">
              ⌘K
            </kbd>
          </button>

          <button
            onClick={openBatchAudiobook}
            className="flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-full border border-zinc-200 px-2.5 py-1 text-xs font-medium text-zinc-600 hover:bg-zinc-100 sm:min-h-0 sm:min-w-0 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
            aria-label="Batch audiobooks"
            title="Batch Audiobooks — convert books into audiobooks"
          >
            <Headphones size={15} />
            <span className="hidden lg:inline">Batch Audiobooks</span>
          </button>

          <button
            onClick={openQueue}
            className="relative flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg p-2 text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 sm:min-h-0 sm:min-w-0 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            aria-label={queueCount > 0 ? `Open listening queue (${queueCount} queued)` : "Open listening queue"}
            title="Listening queue"
          >
            <ListMusic size={19} />
            {queueCount > 0 && (
              <span className="absolute -right-0.5 -top-0.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-emerald-600 px-1 text-[10px] font-bold tabular-nums text-white dark:bg-emerald-500 dark:text-zinc-950">
                {queueCount > 99 ? "99+" : queueCount}
              </span>
            )}
          </button>

          <button
            onClick={onSettings}
            aria-label={
              hasKey === null
                ? "Settings (checking API status)"
                : hasKey
                  ? "Settings (Gemini API key configured)"
                  : "Settings (no Gemini API key — click to add one)"
            }
            title={
              hasKey === null
                ? "Settings — checking API status…"
                : hasKey
                  ? "Settings — Gemini API key configured"
                  : "Settings — no Gemini API key, click to add one"
            }
            className="flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-full border border-zinc-200 px-2.5 py-1 text-xs font-medium text-zinc-600 hover:bg-zinc-100 sm:min-h-0 sm:min-w-0 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            <Settings size={15} />
            <span
              className={`h-2 w-2 rounded-full ${
                hasKey === null
                  ? "bg-zinc-400"
                  : hasKey
                    ? "bg-emerald-500"
                    : "bg-amber-500"
              }`}
              aria-hidden="true"
            />
            <span className="hidden sm:inline">
              {hasKey === null ? "Settings" : hasKey ? "API ready" : "No API key"}
            </span>
          </button>

          <button
            onClick={toggle}
            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg p-2 text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 sm:min-h-0 sm:min-w-0 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            aria-label={theme === "light" ? "Switch to dark mode" : "Switch to light mode"}
            title={theme === "light" ? "Dark mode" : "Light mode"}
          >
            {theme === "light" ? <Moon size={19} /> : <Sun size={19} />}
          </button>

          <button
            onClick={onShortcuts}
            className="hidden min-h-[44px] min-w-[44px] items-center justify-center rounded-lg p-2 text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 md:flex md:min-h-0 md:min-w-0 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            aria-label="Keyboard shortcuts"
            title="Keyboard shortcuts (?)"
          >
            <Keyboard size={19} />
          </button>

          <button
            onClick={openStats}
            className="hidden min-h-[44px] min-w-[44px] items-center justify-center rounded-lg p-2 text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 md:flex md:min-h-0 md:min-w-0 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            aria-label="Reading stats"
            title="Reading stats"
          >
            <BarChart3 size={19} />
          </button>

          <button
            onClick={openTutorial}
            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg p-2 text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 sm:min-h-0 sm:min-w-0 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            aria-label="Product Guide & Tutorial"
            title="Product Guide & Tutorial"
          >
            <HelpCircle size={19} />
          </button>

          <a
            href="https://github.com/techguyowen/voxshelf"
            target="_blank"
            rel="noopener noreferrer"
            className="hidden rounded-lg p-2 text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 lg:flex dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            aria-label="GitHub repository"
            title="GitHub repository"
          >
            <Github size={19} />
          </a>

          {auth.mode === "api-key" && (
            <button
              onClick={() => void signOut()}
              className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg p-2 text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 sm:min-h-0 sm:min-w-0 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
              aria-label="Lock now"
              title="Lock now (clears this browser's access)"
            >
              <Lock size={19} />
            </button>
          )}

          {auth.mode === "multi-user" && auth.state === "authenticated" && (
            <UserMenu
              displayName={auth.user.displayName}
              username={auth.user.username}
              role={auth.user.role}
              via={auth.via}
            />
          )}

          <button
            onClick={() => onImport()}
            className="flex min-h-[44px] items-center gap-1.5 rounded-lg bg-emerald-600 px-2.5 py-1.5 sm:min-h-0 sm:px-3 sm:py-2 text-xs sm:text-sm font-semibold text-white shadow-sm hover:bg-emerald-700 active:scale-95 transition dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
            aria-label="Import document (I)"
            title="Import document (I)"
          >
            <Plus size={17} strokeWidth={2.5} />
            <span>Import</span>
          </button>
        </div>
      </div>
    </header>
  );
}
