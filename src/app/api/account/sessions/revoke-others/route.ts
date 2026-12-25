import { NextRequest, NextResponse } from "next/server";
import {
  checkOriginCsrf,
  isMultiUser,
  SESSION_COOKIE,
  withUser,
} from "@/lib/auth";
import { apiError, toApiError } from "@/lib/http";
import {
  resolveSession,
  revokeOtherSessions,
  UserAuthError,
} from "@/lib/users";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function withNoStore(res: NextResponse): NextResponse {
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}

export const POST = withUser(async (req: NextRequest, _ctx, user) => {
  try {
    const csrf = checkOriginCsrf(req);
    if (csrf) return withNoStore(csrf);
    if (!isMultiUser()) return withNoStore(apiError("Not found.", 404));
    if (user.authMethod !== "session") {
      return withNoStore(
        apiError("Session management requires session authentication.", 403),
      );
    }
    const raw = req.cookies.get(SESSION_COOKIE)?.value ?? "";
    const current = raw ? resolveSession(raw) : null;
    const revoked = revokeOtherSessions(user.userId, current?.sessionId ?? "");
    return withNoStore(NextResponse.json({ ok: true, revoked }));
  } catch (err) {
    if (err instanceof UserAuthError) {
      return withNoStore(apiError(err.message, err.status));
    }
    return toApiError(err);
  }
});
