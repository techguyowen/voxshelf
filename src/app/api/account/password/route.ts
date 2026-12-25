import { NextRequest, NextResponse } from "next/server";
import {
  checkOriginCsrf,
  isMultiUser,
  SESSION_COOKIE,
  withUser,
} from "@/lib/auth";
import { apiError, toApiError } from "@/lib/http";
import {
  authenticateLocalUser,
  changeUserPassword,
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
        apiError("Password change requires session authentication.", 403),
      );
    }
    const body = (await req.json().catch(() => null)) as {
      currentPassword?: unknown;
      newPassword?: unknown;
    } | null;
    const currentPassword =
      typeof body?.currentPassword === "string" ? body.currentPassword : "";
    const newPassword =
      typeof body?.newPassword === "string" ? body.newPassword : "";
    if (!currentPassword || !newPassword) {
      return withNoStore(
        apiError("Current password and new password are required.", 400),
      );
    }
    const verified = await authenticateLocalUser(user.username, currentPassword);
    if (!verified) {
      return withNoStore(apiError("Current password is incorrect.", 401));
    }
    await changeUserPassword(user.userId, newPassword);
    const raw = req.cookies.get(SESSION_COOKIE)?.value ?? "";
    const current = raw ? resolveSession(raw) : null;
    const revokedOtherSessions = revokeOtherSessions(
      user.userId,
      current?.sessionId ?? "",
    );
    return withNoStore(NextResponse.json({ ok: true, revokedOtherSessions }));
  } catch (err) {
    if (err instanceof UserAuthError) {
      return withNoStore(apiError(err.message, err.status));
    }
    return toApiError(err);
  }
});
