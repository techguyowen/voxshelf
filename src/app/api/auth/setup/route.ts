import { NextRequest, NextResponse } from "next/server";
import {
  AUTH_COOKIE,
  checkOriginCsrf,
  clearAuthCookieHeader,
  getAuthMode,
  keyMatches,
  sessionCookieHeader,
} from "@/lib/auth";
import { apiError, toApiError } from "@/lib/http";
import { createSession, setupFirstAdmin, UserAuthError } from "@/lib/users";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function withNoStore(res: NextResponse): NextResponse {
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}

export async function POST(req: NextRequest) {
  try {
    const csrf = checkOriginCsrf(req);
    if (csrf) return withNoStore(csrf);
    if (getAuthMode() === "api-key") {
      const bearer =
        /^Bearer (.+)$/.exec(req.headers.get("authorization")?.trim() ?? "")?.[1]?.trim() ?? null;
      const candidate = bearer ?? req.cookies.get(AUTH_COOKIE)?.value ?? null;
      if (!keyMatches(candidate)) {
        return withNoStore(apiError("Unauthorized.", 401));
      }
    }
    const body = (await req.json().catch(() => null)) as {
      username?: unknown;
      displayName?: unknown;
      password?: unknown;
    } | null;
    const username = typeof body?.username === "string" ? body.username : "";
    const password = typeof body?.password === "string" ? body.password : "";
    const displayName =
      typeof body?.displayName === "string" ? body.displayName : undefined;
    if (!username.trim() || !password) {
      return withNoStore(apiError("Username and password are required.", 400));
    }
    const user = await setupFirstAdmin({ username, displayName, password });
    const { rawToken } = createSession(
      user.id,
      req.headers.get("user-agent"),
    );
    const res = withNoStore(NextResponse.json({ ok: true, user }, { status: 201 }));
    res.headers.set("Set-Cookie", sessionCookieHeader(rawToken, req));
    res.headers.append("Set-Cookie", clearAuthCookieHeader(req));
    return res;
  } catch (err) {
    if (err instanceof UserAuthError) {
      return withNoStore(apiError(err.message, err.status));
    }
    return toApiError(err);
  }
}
