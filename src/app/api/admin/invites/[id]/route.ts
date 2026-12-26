import { NextRequest, NextResponse } from "next/server";
import { checkOriginCsrf, isMultiUser, withAdmin } from "@/lib/auth";
import { apiError, toApiError } from "@/lib/http";
import { revokeInvite, UserAuthError } from "@/lib/users";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function withNoStore(res: NextResponse): NextResponse {
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}

export const DELETE = withAdmin<{ params: Promise<{ id: string }> }>(
  async (req, { params }) => {
    try {
      const csrf = checkOriginCsrf(req);
      if (csrf) return withNoStore(csrf);
      if (!isMultiUser()) return withNoStore(apiError("Not found.", 404));
      const { id } = await params;
      if (!revokeInvite(id)) return withNoStore(apiError("Invite not found.", 404));
      return withNoStore(NextResponse.json({ ok: true }));
    } catch (err) {
      if (err instanceof UserAuthError) {
        return withNoStore(apiError(err.message, err.status));
      }
      return toApiError(err);
    }
  },
);
