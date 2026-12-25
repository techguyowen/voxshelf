import { AsyncLocalStorage } from "node:async_hooks";
import type { AuthMode, UserRole } from "./types";

export interface UserScope {
  userId: string; // "default" or "usr_<uuid>"
  username: string;
  role: UserRole;
  authMode: AuthMode;
  storageRoot: "legacy" | "users";
  allowServerGeminiKey: boolean;
  authMethod: "open" | "api-key" | "session" | "api-token" | "proxy-header";
  tokenScopes?: ReadonlyArray<"sync" | "api">;
}

export const DEFAULT_SINGLE_SCOPE: UserScope = {
  userId: "default",
  username: "local",
  role: "admin",
  authMode: "open",
  storageRoot: "legacy",
  allowServerGeminiKey: true,
  authMethod: "open",
};

// Share one ALS across Next.js HMR reloads and separate server chunks.
const ALS_KEY = Symbol.for("voxshelf.userAls");
const globalStore = globalThis as Record<
  symbol,
  AsyncLocalStorage<UserScope> | undefined
>;
const userAls: AsyncLocalStorage<UserScope> =
  globalStore[ALS_KEY] ?? (globalStore[ALS_KEY] = new AsyncLocalStorage<UserScope>());

export function runWithUserScope<T>(scope: UserScope, fn: () => T): T {
  return userAls.run(scope, fn);
}

export function currentUserScope(): UserScope | null {
  return userAls.getStore() ?? null;
}

export function requireUserScope(multiUserActive = false): UserScope {
  const scope = userAls.getStore();
  if (scope) return scope;
  if (multiUserActive) {
    throw new Error("Missing user scope in multi-user mode.");
  }
  return DEFAULT_SINGLE_SCOPE;
}

export function currentUserId(): string {
  return userAls.getStore()?.userId ?? "default";
}
