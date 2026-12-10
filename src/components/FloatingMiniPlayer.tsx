"use client";

import { AlertCircle, Expand, ListMusic, Loader2, Pause, Play, RotateCcw, RotateCw, X } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import {
  clearNowPlaying,
  getEngine,
  getNowPlaying,
  subscribe,
  type NowPlayingMeta,
} from "@/lib/globalPlayer";
import { haptic } from "@/lib/haptics";
import { getQueueState, subscribeQueue } from "@/lib/queue";
import type { PlaybackQueueState } from "@/lib/types";
import { useUI } from "./AppShell";

export function FloatingMiniPlayer() {
  const pathname = usePathname();
  const { openQueue } = useUI();
  const [meta, setMeta] = useState<NowPlayingMeta | null>(() =>
    typeof window === "undefined" ? null : getNowPlaying(),
  );
  const [queue, setQueue] = useState<PlaybackQueueState>(() =>
    typeof window === "undefined" ? { items: [], autoAdvance: true } : getQueueState(),
  );

  useEffect(() => subscribe(setMeta), []);
  useEffect(() => subscribeQueue(setQueue), []);

  if (!meta) return null;
  // The full reader is visible — no need for the mini-player.
  if (pathname === `/reader/${meta.docId}`) return null;

  const engine = getEngine()?.docId === meta.docId ? getEngine()?.controls : null;
  const playing = meta.status === "playing";
  const loading = meta.status === "loading";
  const isError = meta.status === "error";
  const pct =
    meta.sentenceCount > 0
      ? Math.min(100, ((meta.sentenceIdx + meta.clipProgress) / meta.sentenceCount) * 100)
      : 0;

  return (
    <div className="fixed inset-x-0 bottom-0 z-40 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      <div className="mx-auto w-full max-w-3xl overflow-hidden rounded-xl border border-zinc-200 bg-white/95 shadow-lg backdrop-blur dark:border-zinc-700 dark:bg-zinc-900/95">
        <div
          className="h-0.5 w-full bg-zinc-200 dark:bg-zinc-800"
          role="progressbar"
          aria-valuenow={Math.round(pct)}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label="Overall progress"
        >
          <div className={`h-full ${isError ? "bg-red-500" : "bg-emerald-500"}`} style={{ width: `${pct}%` }} />
        </div>
        <div className="flex items-center gap-1 px-2 py-1.5">
          <button
            onClick={() => {
              haptic();
              engine?.skip(-15);
            }}
            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
            aria-label="Back 15 seconds"
            title="Back 15s"
          >
            <RotateCcw size={18} />
          </button>
          <button
            onClick={() => {
              haptic();
              engine?.toggle();
            }}
            disabled={loading}
            aria-busy={loading || undefined}
            className={`flex h-11 w-11 min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-full text-white disabled:opacity-70 dark:text-zinc-950 ${
              isError
                ? "bg-red-600 hover:bg-red-700 dark:bg-red-500 dark:hover:bg-red-400"
                : "bg-emerald-600 hover:bg-emerald-700 dark:bg-emerald-500 dark:hover:bg-emerald-400"
            }`}
            aria-label={loading ? "Loading audio" : playing ? "Pause" : isError ? "Retry playback" : "Play"}
          >
            {loading ? (
              <Loader2 size={19} className="animate-spin" />
            ) : playing ? (
              <Pause size={19} />
            ) : (
              <Play size={19} className="ml-0.5" />
            )}
          </button>
          <button
            onClick={() => {
              haptic();
              engine?.skip(15);
            }}
            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
            aria-label="Forward 15 seconds"
            title="Forward 15s"
          >
            <RotateCw size={18} />
          </button>

          <div className="ml-1 min-w-0 flex-1">
            <p className="flex items-center gap-1.5 truncate text-xs font-semibold leading-tight">
              <span className="truncate">{meta.title}</span>
              <span className="shrink-0 rounded-full bg-zinc-200 px-1.5 py-px text-[10px] font-bold tabular-nums text-zinc-700 dark:bg-zinc-700 dark:text-zinc-200">
                {meta.speed.toFixed(1)}×
              </span>
              {loading && (
                <span className="shrink-0 rounded-full bg-emerald-100 px-1.5 py-px text-[10px] font-semibold text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">
                  Loading
                </span>
              )}
              {isError && (
                <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-red-100 px-1.5 py-px text-[10px] font-semibold text-red-700 dark:bg-red-950 dark:text-red-300">
                  <AlertCircle size={10} /> Error
                </span>
              )}
            </p>
            <p
              className={`truncate text-[11px] leading-tight ${
                isError
                  ? "text-red-600 dark:text-red-400"
                  : "text-zinc-500 dark:text-zinc-400"
              }`}
            >
              {isError
                ? `Playback error at S${meta.sentenceIdx + 1}/${meta.sentenceCount} — tap Play to retry`
                : loading
                  ? `Synthesizing sentence ${meta.sentenceIdx + 1} of ${meta.sentenceCount}…`
                  : `S${meta.sentenceIdx + 1}/${meta.sentenceCount} · ${meta.snippet}`}
            </p>
          </div>

          <button
            onClick={openQueue}
            className="relative flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-lg text-zinc-500 hover:bg-zinc-100 hover:text-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
            aria-label={queue.items.length > 0 ? `Open listening queue (${queue.items.length} queued)` : "Open listening queue"}
            title="Listening queue"
          >
            <ListMusic size={18} />
            {queue.items.length > 0 && (
              <span className="absolute right-0.5 top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-emerald-600 px-1 text-[9px] font-bold tabular-nums text-white dark:bg-emerald-500 dark:text-zinc-950">
                {queue.items.length > 99 ? "99+" : queue.items.length}
              </span>
            )}
          </button>
          <Link
            href={`/reader/${meta.docId}`}
            className="flex min-h-[44px] shrink-0 items-center gap-1 rounded-lg bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-white"
            title="Expand reader"
          >
            <Expand size={13} />
            <span className="hidden sm:inline">Reader</span>
          </Link>
          <button
            onClick={() => clearNowPlaying()}
            className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
            aria-label="Dismiss mini player"
            title="Stop and dismiss"
          >
            <X size={16} />
          </button>
        </div>
      </div>
    </div>
  );
}
