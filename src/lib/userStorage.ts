"use client";

// User-scoped localStorage wrapper.
// In single-user mode keys stay unprefixed; in multi-user mode each user
// gets an isolated `u:<userId>:<key>` namespace so preferences never leak
// across accounts on shared browsers.

let activeUserId: string | null = null;
let isMultiUser = false;

export function setActiveStorageUser(
  userId: string | null,
  multiUser: boolean,
): void {
  activeUserId = userId;
  isMultiUser = multiUser;
}

export function scopedKey(base: string): string {
  if (!isMultiUser || !activeUserId || activeUserId === "default") {
    return base;
  }
  return `u:${activeUserId}:${base}`;
}

export function getUserItem(
  base: string,
  legacyFallbackKey?: string,
): string | null {
  if (typeof window === "undefined") return null;
  try {
    const val = window.localStorage.getItem(scopedKey(base));
    if (val !== null) return val;
    if (
      legacyFallbackKey &&
      (!isMultiUser || !activeUserId || activeUserId === "default")
    ) {
      return window.localStorage.getItem(legacyFallbackKey);
    }
    return null;
  } catch {
    return null;
  }
}

export function setUserItem(base: string, value: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(scopedKey(base), value);
  } catch {
    // Private browsing or quota limits.
  }
}

export function removeUserItem(base: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(scopedKey(base));
  } catch {
    // ignore
  }
}
