import { NextRequest, NextResponse } from "next/server";
import { checkOriginCsrf, isMultiUser, withUser } from "@/lib/auth";
import { apiError, toApiError } from "@/lib/http";
import {
  countUserSessions,
  getUserRecordById,
  toPublicUser,
  updateUser,
  UserAuthError,
} from "@/lib/users";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function withNoStore(res: NextResponse): NextResponse {
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}

export const GET = withUser(async (req: NextRequest, _ctx, user) => {
  try {
    if (!isMultiUser()) return withNoStore(apiError("Not found.", 404));
    const rec = getUserRecordById(user.userId);
    if (!rec) return withNoStore(apiError("User not found.", 404));
    return withNoStore(
      NextResponse.json({
        user: toPublicUser(rec),
        sessionsCount: countUserSessions(user.userId),
      }),
    );
  } catch (err) {
    if (err instanceof UserAuthError) {
      return withNoStore(apiError(err.message, err.status));
    }
    return toApiError(err);
  }
});

export const PATCH = withUser(async (req: NextRequest, _ctx, user) => {
  try {
    const csrf = checkOriginCsrf(req);
    if (csrf) return withNoStore(csrf);
    if (!isMultiUser()) return withNoStore(apiError("Not found.", 404));
    const body = (await req.json().catch(() => null)) as {
      displayName?: unknown;
    } | null;
    if (typeof body?.displayName !== "string" || !body.displayName.trim()) {
      return withNoStore(apiError("displayName is required.", 400));
    }
    const updated = await updateUser(user.userId, {
      displayName: body.displayName,
    });
    return withNoStore(NextResponse.json({ user: updated }));
  } catch (err) {
    if (err instanceof UserAuthError) {
      return withNoStore(apiError(err.message, err.status));
    }
    return toApiError(err);
  }
});
