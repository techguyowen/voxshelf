import { createHash, timingSafeEqual } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import type { AuthMode, AuthStatus, PublicUser, UserRole } from "./types";
import {
  currentUserScope,
  DEFAULT_SINGLE_SCOPE,
  runWithUserScope,
  type UserScope,
} from "./userContext";
import {
  countUsers,
  isMultiUserActive,
  isRegistrationOpen,
  resolveApiToken,
  resolveOrProvisionProxyUser,
  resolveSession,
  toPublicUser,
  userRecordToScope,
} from "./users";

export const AUTH_COOKIE = "vs-auth";
export const SESSION_COOKIE = "vs-session";
const COOKIE_MAX_AGE = 30 * 24 * 3600; // 30 days

const RATE_WINDOW_MS = 15 * 60_000;
const RATE_LIMIT_KEY = 10;
const RATE_LIMIT_IP = 30;

interface RateLimitState {
  byKey: Map<string, number[]>;
  byIp: Map<string, number[]>;
}

const RATE_STATE_KEY = Symbol.for("voxshelf.authRateLimit");
const globalStore = globalThis as Record<symbol, RateLimitState | undefined>;

function getRateState(): RateLimitState {
  let state = globalStore[RATE_STATE_KEY];
  if (!state) {
    state = { byKey: new Map(), byIp: new Map() };
    globalStore[RATE_STATE_KEY] = state;
  }
  return state;
}

export function getAuthMode(): AuthMode {
  if (isMultiUserActive()) return "multi-user";
  if ((process.env.API_KEY || "").trim().length > 0) return "api-key";
  return "open";
}

export function isMultiUser(): boolean {
  return getAuthMode() === "multi-user";
}

export function isLocked(): boolean {
  return getAuthMode() !== "open";
}

export function isProxyAuthEnabled(): boolean {
  return (process.env.TRUSTED_AUTH_HEADER || "").trim().length > 0;
}

export function isProxyOnly(): boolean {
  return (
    isProxyAuthEnabled() &&
    (process.env.TRUSTED_AUTH_FALLBACK_LOCAL || "").trim() !== "1"
  );
}

export function keyMatches(candidate: string | null | undefined): boolean {
  const expected = (process.env.API_KEY || "").trim();
  if (!expected || !candidate) return false;
  const a = createHash("sha256").update(candidate).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

function bearerKey(req: NextRequest): string | null {
  const header = req.headers.get("authorization");
  if (!header) return null;
  const m = /^Bearer (.+)$/.exec(header.trim());
  return m?.[1]?.trim() || null;
}

export function isSecureRequest(req?: NextRequest): boolean {
  if (!req) return false;
  const forwardedProto = req.headers.get("x-forwarded-proto");
  if (forwardedProto) {
    const first = forwardedProto.split(",")[0]?.trim().toLowerCase();
    if (first === "https") return true;
    if (first === "http") return false;
  }
  if (req.nextUrl?.protocol === "https:") return true;
  return req.url.startsWith("https://");
}

export function authCookieHeader(req?: NextRequest): string {
  const key = (process.env.API_KEY || "").trim();
  const secure = isSecureRequest(req) ? "; Secure" : "";
  return `${AUTH_COOKIE}=${encodeURIComponent(key)}; Path=/; Max-Age=${COOKIE_MAX_AGE}; HttpOnly; SameSite=Lax${secure}`;
}

export function clearAuthCookieHeader(req?: NextRequest): string {
  const secure = isSecureRequest(req) ? "; Secure" : "";
  return `${AUTH_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure}`;
}

export function sessionCookieHeader(rawToken: string, req: NextRequest): string {
  const secure = isSecureRequest(req) ? "; Secure" : "";
  return `${SESSION_COOKIE}=${encodeURIComponent(rawToken)}; Path=/; Max-Age=${COOKIE_MAX_AGE}; HttpOnly; SameSite=Lax${secure}`;
}

export function clearSessionCookieHeader(req?: NextRequest): string {
  const secure = isSecureRequest(req) ? "; Secure" : "";
  return `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure}`;
}

const STATE_CHANGING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function checkOriginCsrf(req: NextRequest): NextResponse | null {
  if (!STATE_CHANGING_METHODS.has(req.method.toUpperCase())) return null;
  const origin = req.headers.get("origin");
  if (!origin) return null;

  let originHost: string;
  try {
    originHost = new URL(origin).host.toLowerCase();
  } catch {
    return NextResponse.json(
      { error: "Cross-origin request rejected." },
      { status: 403 },
    );
  }

  const allowedHosts = new Set<string>();
  const forwardedHost = req.headers
    .get("x-forwarded-host")
    ?.split(",")[0]
    ?.trim()
    .toLowerCase();
  if (forwardedHost) allowedHosts.add(forwardedHost);
  const host = req.headers.get("host")?.trim().toLowerCase();
  if (host) allowedHosts.add(host);
  if (allowedHosts.size === 0 && req.nextUrl?.host) {
    allowedHosts.add(req.nextUrl.host.toLowerCase());
  }

  if (allowedHosts.has(originHost)) return null;
  return NextResponse.json(
    { error: "Cross-origin request rejected." },
    { status: 403 },
  );
}

// ---------------------------------------------------------------------------
// Sliding-window auth failure rate limiter
// ---------------------------------------------------------------------------

export function getClientIp(req: NextRequest): string {
  const xff = req.headers.get("x-forwarded-for");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = req.headers.get("x-real-ip")?.trim();
  return realIp || "unknown";
}

function pruneBucket(
  map: Map<string, number[]>,
  bucketKey: string,
  now: number,
): number[] {
  const list = map.get(bucketKey);
  if (!list || list.length === 0) return [];
  const cutoff = now - RATE_WINDOW_MS;
  const fresh = list.filter((ts) => ts > cutoff);
  if (fresh.length === 0) map.delete(bucketKey);
  else if (fresh.length !== list.length) map.set(bucketKey, fresh);
  return fresh;
}

export function checkAuthRateLimit(
  ip: string,
  key?: string,
  now = Date.now(),
): { allowed: boolean; retryAfterSec: number } {
  const state = getRateState();
  const ipHits = pruneBucket(state.byIp, ip, now);
  if (ipHits.length >= RATE_LIMIT_IP) {
    const retryAfterSec = Math.max(
      1,
      Math.ceil((ipHits[0] + RATE_WINDOW_MS - now) / 1000),
    );
    return { allowed: false, retryAfterSec };
  }
  if (key) {
    const composite = `${ip}::${key.toLowerCase()}`;
    const keyHits = pruneBucket(state.byKey, composite, now);
    if (keyHits.length >= RATE_LIMIT_KEY) {
      const retryAfterSec = Math.max(
        1,
        Math.ceil((keyHits[0] + RATE_WINDOW_MS - now) / 1000),
      );
      return { allowed: false, retryAfterSec };
    }
  }
  return { allowed: true, retryAfterSec: 0 };
}

export function recordAuthFailure(
  ip: string,
  key?: string,
  now = Date.now(),
): void {
  const state = getRateState();
  const ipHits = pruneBucket(state.byIp, ip, now);
  ipHits.push(now);
  state.byIp.set(ip, ipHits);

  if (key) {
    const composite = `${ip}::${key.toLowerCase()}`;
    const keyHits = pruneBucket(state.byKey, composite, now);
    keyHits.push(now);
    state.byKey.set(composite, keyHits);
  }
}

export function clearAuthRateLimit(ip: string, key?: string): void {
  const state = getRateState();
  if (key) {
    state.byKey.delete(`${ip}::${key.toLowerCase()}`);
  } else {
    state.byIp.delete(ip);
  }
}

export function resetAuthRateLimits(): void {
  const state = getRateState();
  state.byKey.clear();
  state.byIp.clear();
}

// ---------------------------------------------------------------------------
// Principal resolution & route wrappers
// ---------------------------------------------------------------------------

function readProxyHeaders(req: NextRequest): {
  username: string;
  displayName?: string;
  groups?: string[];
} | null {
  const userHeader = (process.env.TRUSTED_AUTH_HEADER || "").trim();
  if (!userHeader) return null;
  const rawUser = req.headers.get(userHeader)?.trim();
  if (!rawUser) return null;

  const nameHeader = (process.env.TRUSTED_AUTH_NAME_HEADER || "").trim();
  const displayName = nameHeader
    ? req.headers.get(nameHeader)?.trim() || undefined
    : undefined;

  const groupsHeader = (process.env.TRUSTED_AUTH_GROUPS_HEADER || "").trim();
  const rawGroups = groupsHeader ? req.headers.get(groupsHeader) : null;
  const groups = rawGroups
    ? rawGroups
        .split(/[,;]/)
        .map((g) => g.trim())
        .filter(Boolean)
    : undefined;

  return { username: rawUser, displayName, groups };
}

export type AuthResolution =
  | { ok: true; scope: UserScope; user: PublicUser | null }
  | { ok: false; response: NextResponse };

export function resolveRequestAuth(
  req: NextRequest,
  opts?: { requiredRole?: UserRole; requiredScope?: "sync" | "api" },
): AuthResolution {
  const mode = getAuthMode();
  if (mode === "open") {
    return { ok: true, scope: DEFAULT_SINGLE_SCOPE, user: null };
  }

  if (mode === "api-key") {
    const candidate =
      bearerKey(req) ?? req.cookies.get(AUTH_COOKIE)?.value ?? null;
    if (!keyMatches(candidate)) {
      return {
        ok: false,
        response: NextResponse.json({ error: "Unauthorized." }, { status: 401 }),
      };
    }
    return {
      ok: true,
      scope: {
        ...DEFAULT_SINGLE_SCOPE,
        authMode: "api-key",
        authMethod: "api-key",
      },
      user: null,
    };
  }

  // multi-user mode
  const bearer = bearerKey(req);
  if (bearer && bearer.startsWith("vxs_")) {
    const resolved = resolveApiToken(bearer);
    if (!resolved) {
      return {
        ok: false,
        response: NextResponse.json({ error: "Unauthorized." }, { status: 401 }),
      };
    }
    if (opts?.requiredScope && !resolved.scopes.includes(opts.requiredScope)) {
      return {
        ok: false,
        response: NextResponse.json(
          { error: "Insufficient token scope." },
          { status: 403 },
        ),
      };
    }
    const scope = userRecordToScope(
      resolved.user,
      "api-token",
      resolved.scopes,
    );
    if (opts?.requiredRole === "admin" && scope.role !== "admin") {
      return {
        ok: false,
        response: NextResponse.json(
          { error: "Admin access required." },
          { status: 403 },
        ),
      };
    }
    return { ok: true, scope, user: toPublicUser(resolved.user) };
  }

  if (isProxyAuthEnabled()) {
    const proxyInput = readProxyHeaders(req);
    if (proxyInput) {
      const res = resolveOrProvisionProxyUser(proxyInput);
      if (!res.ok) {
        return {
          ok: false,
          response: NextResponse.json(
            { error: res.error },
            { status: res.status },
          ),
        };
      }
      const scope = userRecordToScope(res.user, "proxy-header");
      if (opts?.requiredRole === "admin" && scope.role !== "admin") {
        return {
          ok: false,
          response: NextResponse.json(
            { error: "Admin access required." },
            { status: 403 },
          ),
        };
      }
      return { ok: true, scope, user: toPublicUser(res.user) };
    }
    if (isProxyOnly()) {
      return {
        ok: false,
        response: NextResponse.json({ error: "Unauthorized." }, { status: 401 }),
      };
    }
  }

  const rawSession = req.cookies.get(SESSION_COOKIE)?.value ?? null;
  if (rawSession) {
    const resolved = resolveSession(rawSession);
    if (resolved) {
      const scope = userRecordToScope(resolved.user, "session");
      if (opts?.requiredRole === "admin" && scope.role !== "admin") {
        return {
          ok: false,
          response: NextResponse.json(
            { error: "Admin access required." },
            { status: 403 },
          ),
        };
      }
      return { ok: true, scope, user: toPublicUser(resolved.user) };
    }
  }

  return {
    ok: false,
    response: NextResponse.json({ error: "Unauthorized." }, { status: 401 }),
  };
}

export function withUser<C = unknown>(
  handler: (
    req: NextRequest,
    ctx: C,
    user: UserScope,
  ) => Promise<Response> | Response,
  opts?: { requiredScope?: "sync" | "api" },
): (req: NextRequest, ctx: C) => Promise<Response> | Response {
  return (req: NextRequest, ctx: C) => {
    const resolved = resolveRequestAuth(req, opts);
    if (!resolved.ok) return resolved.response;
    if (resolved.scope.authMethod === "session") {
      const csrfDenied = checkOriginCsrf(req);
      if (csrfDenied) return csrfDenied;
    }
    return runWithUserScope(resolved.scope, () =>
      handler(req, ctx, resolved.scope),
    );
  };
}

export function withAdmin<C = unknown>(
  handler: (
    req: NextRequest,
    ctx: C,
    user: UserScope,
  ) => Promise<Response> | Response,
): (req: NextRequest, ctx: C) => Promise<Response> | Response {
  return (req: NextRequest, ctx: C) => {
    const resolved = resolveRequestAuth(req, { requiredRole: "admin" });
    if (!resolved.ok) return resolved.response;
    if (resolved.scope.authMethod === "session") {
      const csrfDenied = checkOriginCsrf(req);
      if (csrfDenied) return csrfDenied;
    }
    return runWithUserScope(resolved.scope, () =>
      handler(req, ctx, resolved.scope),
    );
  };
}

export function getAuthStatusForRequest(req: NextRequest): AuthStatus {
  const mode = getAuthMode();
  if (mode === "open") {
    return {
      mode: "open",
      locked: false,
      authed: true,
      user: null,
      canEnableMultiUser: true,
    };
  }
  if (mode === "api-key") {
    const authed = keyMatches(
      bearerKey(req) ?? req.cookies.get(AUTH_COOKIE)?.value ?? null,
    );
    return {
      mode: "api-key",
      locked: true,
      authed,
      user: null,
      canEnableMultiUser: authed,
    };
  }

  // multi-user mode
  if (isProxyAuthEnabled()) {
    const proxyInput = readProxyHeaders(req);
    if (proxyInput) {
      const res = resolveOrProvisionProxyUser(proxyInput);
      if (res.ok) {
        return {
          mode: "multi-user",
          state: "authenticated",
          locked: true,
          authed: true,
          user: toPublicUser(res.user),
          via: "proxy-header",
          registrationOpen: isRegistrationOpen(),
        };
      }
      return {
        mode: "multi-user",
        state: "unauthenticated",
        locked: true,
        authed: false,
        user: null,
        registrationOpen: false,
        proxyOnly: isProxyOnly(),
      };
    }
    if (isProxyOnly()) {
      return {
        mode: "multi-user",
        state: "unauthenticated",
        locked: true,
        authed: false,
        user: null,
        registrationOpen: false,
        proxyOnly: true,
      };
    }
  }

  if (countUsers() === 0) {
    return {
      mode: "multi-user",
      state: "setup-required",
      locked: true,
      authed: false,
      user: null,
    };
  }

  const rawSession = req.cookies.get(SESSION_COOKIE)?.value ?? null;
  if (rawSession) {
    const resolved = resolveSession(rawSession);
    if (resolved) {
      return {
        mode: "multi-user",
        state: "authenticated",
        locked: true,
        authed: true,
        user: toPublicUser(resolved.user),
        via: "session",
        registrationOpen: isRegistrationOpen(),
      };
    }
  }

  return {
    mode: "multi-user",
    state: "unauthenticated",
    locked: true,
    authed: false,
    user: null,
    registrationOpen: isRegistrationOpen(),
    proxyOnly: isProxyOnly(),
  };
}

/**
 * Legacy single-user auth check kept during transition to withUser/withAdmin.
 * Fails closed (500) if invoked without a bound user scope in multi-user mode.
 */
export function requireAuth(req: NextRequest): NextResponse | null {
  const mode = getAuthMode();
  if (mode === "multi-user") {
    if (currentUserScope()) return null;
    return NextResponse.json(
      { error: "Multi-user route requires withUser() wrapper." },
      { status: 500 },
    );
  }
  if (mode === "open") return null;
  const candidate =
    bearerKey(req) ?? req.cookies.get(AUTH_COOKIE)?.value ?? null;
  if (keyMatches(candidate)) return null;
  return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
}
