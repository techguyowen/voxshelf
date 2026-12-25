import { NextRequest, NextResponse } from "next/server";
import {
  checkAuthRateLimit,
  checkOriginCsrf,
  getClientIp,
  isMultiUser,
  isProxyOnly,
  sessionCookieHeader,
} from "@/lib/auth";
import { apiError, toApiError } from "@/lib/http";
import {
  createSession,
  createUser,
  isRegistrationOpen,
  UserAuthError,
} from "@/lib/users";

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
    const body = (await req.json().catch(() => null)) as {
      username?: unknown;
      displayName?: unknown;
      password?: unknown;
    } | null;
    const ip = getClientIp(req);
    const rateKey =
      (typeof body?.username === "string" && body.username) || undefined;
    const limit = checkAuthRateLimit(ip, rateKey);
    if (!limit.allowed) {
      return withNoStore(
        NextResponse.json(
          { error: "Too many attempts. Try again later." },
          {
            status: 429,
            headers: { "Retry-After": String(limit.retryAfterSec) },
          },
        ),
      );
    }
    if (!isMultiUser() || !isRegistrationOpen() || isProxyOnly()) {
      return withNoStore(apiError("Registration is not available.", 403));
    }
    const username = typeof body?.username === "string" ? body.username : "";
    const password = typeof body?.password === "string" ? body.password : "";
    const displayName =
      typeof body?.displayName === "string" ? body.displayName : undefined;
    if (!username.trim() || !password) {
      return withNoStore(apiError("Username and password are required.", 400));
    }
    const user = await createUser({
      username,
      displayName,
      password,
      role: "user",
      authSource: "local",
    });
    const { rawToken } = createSession(user.id, req.headers.get("user-agent"));
    const res = withNoStore(NextResponse.json({ ok: true, user }, { status: 201 }));
    res.headers.set("Set-Cookie", sessionCookieHeader(rawToken, req));
    return res;
  } catch (err) {
    if (err instanceof UserAuthError) {
      return withNoStore(apiError(err.message, err.status));
    }
    return toApiError(err);
  }
}
