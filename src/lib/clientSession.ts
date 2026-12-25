"use client";

import { setAmbientPreset, switchAmbientUser } from "./ambientAudio";
import { api } from "./client";
import { clearNowPlaying } from "./globalPlayer";
import {
  getActiveAudioCacheName,
  purgeOfflineDataForUser,
  setOfflineUserScope,
} from "./offlineStore";
import { purgeCurrentUserQueue, switchQueueUser } from "./queue";
import type { AuthMode, AuthStatus } from "./types";
import { setActiveStorageUser } from "./userStorage";
import { stopVoicePreview } from "./voicePreview";

export const SESSION_STORAGE_KEY = "vs-active-session";
const AUTH_CHANNEL_NAME = "voxshelf-auth";

export interface StoredClientSession {
  mode: AuthMode;
  userId: string | null;
  username?: string;
}

export function readStoredSession(): StoredClientSession | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredClientSession>;
    if (
      parsed.mode !== "open" &&
      parsed.mode !== "api-key" &&
      parsed.mode !== "multi-user"
    ) {
      return null;
    }
    return {
      mode: parsed.mode,
      userId: typeof parsed.userId === "string" ? parsed.userId : null,
      username: typeof parsed.username === "string" ? parsed.username : undefined,
    };
  } catch {
    return null;
  }
}

export function writeStoredSession(session: StoredClientSession): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
  } catch {
    // ignore
  }
}

function postToServiceWorker(msg: Record<string, unknown>): void {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  try {
    navigator.serviceWorker.controller?.postMessage(msg);
    void navigator.serviceWorker.ready
      .then((reg) => {
        reg.active?.postMessage(msg);
      })
      .catch(() => {});
  } catch {
    // ignore
  }
}

/** Silence all playback, ambient soundscapes, voice previews, and MediaSession. */
export function stopAllClientAudio(): void {
  clearNowPlaying();
  setAmbientPreset("off");
  stopVoicePreview();
}

export function broadcastAuthChange(userId: string | null): void {
  if (typeof BroadcastChannel === "undefined") return;
  try {
    const ch = new BroadcastChannel(AUTH_CHANNEL_NAME);
    ch.postMessage({ type: "auth-changed", userId });
    ch.close();
  } catch {
    // ignore
  }
}

export function subscribeAuthBroadcast(
  onChange: (userId: string | null) => void,
): () => void {
  if (typeof BroadcastChannel === "undefined") return () => {};
  try {
    const ch = new BroadcastChannel(AUTH_CHANNEL_NAME);
    ch.onmessage = (ev: MessageEvent) => {
      if (ev.data && typeof ev.data === "object" && ev.data.type === "auth-changed") {
        onChange(typeof ev.data.userId === "string" ? ev.data.userId : null);
      }
    };
    return () => {
      try {
        ch.close();
      } catch {
        // ignore
      }
    };
  } catch {
    return () => {};
  }
}

function resolveAuthUser(auth: AuthStatus): {
  userId: string | null;
  username?: string;
  multiUser: boolean;
} {
  if (auth.mode === "open") {
    return { userId: "default", multiUser: false };
  }
  if (auth.mode === "api-key") {
    return { userId: auth.authed ? "default" : null, multiUser: false };
  }
  if (auth.state === "authenticated") {
    return {
      userId: auth.user.id,
      username: auth.user.username,
      multiUser: true,
    };
  }
  return { userId: null, multiUser: true };
}

/**
 * Align client storage namespaces, offline caches, and service worker state
 * with the authenticated user. Purges the previous user's offline data if the
 * active account changed on a shared browser.
 */
export async function reconcileClientSession(auth: AuthStatus): Promise<void> {
  const { userId: nextUserId, username: nextUsername, multiUser } = resolveAuthUser(auth);
  const prev = readStoredSession();

  if (prev?.userId && prev.userId !== nextUserId) {
    stopAllClientAudio();
    await purgeOfflineDataForUser(prev.userId, prev.mode === "multi-user");
  }

  setActiveStorageUser(nextUserId, multiUser);
  setOfflineUserScope(nextUserId, multiUser);
  switchQueueUser();
  switchAmbientUser();

  postToServiceWorker({
    type: "SET_ACTIVE_USER_CACHE",
    cacheName: getActiveAudioCacheName(),
  });

  writeStoredSession({
    mode: auth.mode,
    userId: nextUserId,
    username: nextUsername,
  });
}

export async function performClientSignOut(
  currentUserId: string | null,
  multiUser: boolean,
): Promise<void> {
  stopAllClientAudio();
  const cacheName = getActiveAudioCacheName();
  purgeCurrentUserQueue();
  await purgeOfflineDataForUser(currentUserId, multiUser);
  postToServiceWorker({ type: "CLEAR_AUDIO_CACHE", cacheName });

  writeStoredSession({
    mode: multiUser ? "multi-user" : "api-key",
    userId: null,
  });

  try {
    await api.authLogout();
  } catch {
    // Session cookie may already be expired; proceed with redirect.
  }

  broadcastAuthChange(null);
  if (typeof window !== "undefined") {
    window.location.replace("/");
  }
}
