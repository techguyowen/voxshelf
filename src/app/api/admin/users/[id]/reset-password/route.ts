import { NextRequest, NextResponse } from "next/server";
import { checkOriginCsrf, isMultiUser, withAdmin } from "@/lib/auth";
import { apiError, toApiError } from "@/lib/http";
import {
  changeUserPassword,
  getUserRecordById,
  revokeAllUserSessions,
  UserAuthError,
} from "@/lib/users";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function withNoStore(res: NextResponse): NextResponse {
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}

export const POST = withAdmin<{ params: Promise<{ id: string }> }>(
  async (req, { params }, _user) => {
    try {
      const csrf = checkOriginCsrf(req);
      if (csrf) return withNoStore(csrf);
      if (!isMultiUser()) return withNoStore(apiError("Not found.", 404));
      const { id } = await params;
      const body = (await req.json().catch(() => null)) as {
        newPassword?: unknown;
      } | null;
      const newPassword =
        typeof body?.newPassword === "string" ? body.newPassword : "";
      if (!newPassword) {
        return withNoStore(apiError("newPassword is required.", 400));
      }
      const target = getUserRecordById(id);
      if (!target) return withNoStore(apiError("User not found.", 404));
      if (target.authSource !== "local") {
        return withNoStore(
          apiError("Password reset is only available for local accounts.", 400),
        );
      }
      await changeUserPassword(id, newPassword);
      revokeAllUserSessions(id);
      return withNoStore(NextResponse.json({ ok: true }));
    } catch (err) {
      if (err instanceof UserAuthError) {
        return withNoStore(apiError(err.message, err.status));
      }
      return toApiError(err);
    }
  },
);
