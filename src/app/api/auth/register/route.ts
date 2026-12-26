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
  consumeInviteCode,
  createSession,
  createUser,
  getUserRecordByUsername,
  isRegistrationOpen,
  UserAuthError,
  validatePassword,
  validateUsername,
} from "@/lib/users";
import type { UserRole } from "@/lib/types";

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
      inviteCode?: unknown;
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
    if (!isMultiUser() || isProxyOnly()) {
      return withNoStore(apiError("Registration is not available.", 403));
    }
    const username = typeof body?.username === "string" ? body.username : "";
    const password = typeof body?.password === "string" ? body.password : "";
    const displayName =
      typeof body?.displayName === "string" ? body.displayName : undefined;
    if (!username.trim() || !password) {
      return withNoStore(apiError("Username and password are required.", 400));
    }
    let role: UserRole = "user";
    const rawInvite = body?.inviteCode;
    if (typeof rawInvite === "string" && rawInvite.trim()) {
      // Validate credentials BEFORE consuming the invite so a typo in
      // username/password doesn't burn a single-use invite code.
      validateUsername(username);
      validatePassword(password);
      if (getUserRecordByUsername(username)) {
        return withNoStore(apiError("Username is already taken.", 409));
      }
      const consumed = consumeInviteCode(rawInvite.trim());
      role = consumed.role;
    } else if (!isRegistrationOpen()) {
      return withNoStore(
        apiError(
          "Self-registration is disabled. Provide an invite code or ask an administrator for an account.",
          403,
        ),
      );
    }
    const user = await createUser({
      username,
      displayName,
      password,
      role,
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
