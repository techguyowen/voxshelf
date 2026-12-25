import { NextRequest, NextResponse } from "next/server";
import {
  authCookieHeader,
  checkAuthRateLimit,
  checkOriginCsrf,
  clearAuthCookieHeader,
  clearAuthRateLimit,
  getAuthMode,
  getClientIp,
  isProxyOnly,
  keyMatches,
  recordAuthFailure,
  sessionCookieHeader,
} from "@/lib/auth";
import { apiError, toApiError } from "@/lib/http";
import {
  authenticateLocalUser,
  createSession,
  toPublicUser,
  UserAuthError,
} from "@/lib/users";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function withNoStore(res: NextResponse): NextResponse {
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export async function POST(req: NextRequest) {
  try {
    const csrf = checkOriginCsrf(req);
    if (csrf) return withNoStore(csrf);
    const mode = getAuthMode();
    if (mode === "open") {
      return withNoStore(NextResponse.json({ ok: true, locked: false }));
    }
    const body = (await req.json().catch(() => null)) as {
      key?: unknown;
      username?: unknown;
      password?: unknown;
    } | null;
    const ip = getClientIp(req);
    const rateKey =
      (typeof body?.username === "string" && body.username) ||
      (typeof body?.key === "string" && body.key) ||
      undefined;
    const limit = checkAuthRateLimit(ip, rateKey);
    if (!limit.allowed) {
      return withNoStore(
        NextResponse.json(
          { error: "Too many login attempts. Try again later." },
          {
            status: 429,
            headers: { "Retry-After": String(limit.retryAfterSec) },
          },
        ),
      );
    }
    if (mode === "api-key") {
      const key = typeof body?.key === "string" ? body.key : "";
      if (!keyMatches(key)) {
        recordAuthFailure(ip, rateKey);
        await delay(400);
        return withNoStore(apiError("Incorrect key.", 401));
      }
      clearAuthRateLimit(ip, rateKey);
      const res = withNoStore(NextResponse.json({ ok: true, locked: true }));
      res.headers.set("Set-Cookie", authCookieHeader(req));
      return res;
    }
    if (isProxyOnly()) {
      return withNoStore(apiError("Local login is disabled.", 403));
    }
    const username = typeof body?.username === "string" ? body.username : "";
    const password = typeof body?.password === "string" ? body.password : "";
    if (!username.trim() || !password) {
      return withNoStore(apiError("Username and password are required.", 400));
    }
    try {
      const user = await authenticateLocalUser(username, password);
      if (!user) {
        recordAuthFailure(ip, rateKey);
        await delay(400);
        return withNoStore(apiError("Invalid username or password.", 401));
      }
      clearAuthRateLimit(ip, rateKey);
      const { rawToken } = createSession(user.id, req.headers.get("user-agent"));
      const res = withNoStore(
        NextResponse.json({ ok: true, locked: true, user: toPublicUser(user) }),
      );
      res.headers.set("Set-Cookie", sessionCookieHeader(rawToken, req));
      res.headers.append("Set-Cookie", clearAuthCookieHeader(req));
      return res;
    } catch (err) {
      if (err instanceof UserAuthError) {
        recordAuthFailure(ip, rateKey);
        await delay(400);
        return withNoStore(apiError(err.message, err.status));
      }
      throw err;
    }
  } catch (err) {
    return toApiError(err);
  }
}
