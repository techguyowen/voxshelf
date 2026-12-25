import { NextRequest, NextResponse } from "next/server";
import { checkOriginCsrf, isMultiUser, withUser } from "@/lib/auth";
import { apiError, toApiError } from "@/lib/http";
import { revokeApiToken, UserAuthError } from "@/lib/users";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function withNoStore(res: NextResponse): NextResponse {
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}

export const DELETE = withUser<{ params: Promise<{ id: string }> }>(
  async (req, { params }, user) => {
    try {
      const csrf = checkOriginCsrf(req);
      if (csrf) return withNoStore(csrf);
      if (!isMultiUser()) return withNoStore(apiError("Not found.", 404));
      const { id } = await params;
      if (!revokeApiToken(user.userId, id)) {
        return withNoStore(apiError("Token not found.", 404));
      }
      return withNoStore(NextResponse.json({ ok: true }));
    } catch (err) {
      if (err instanceof UserAuthError) {
        return withNoStore(apiError(err.message, err.status));
      }
      return toApiError(err);
    }
  },
);
