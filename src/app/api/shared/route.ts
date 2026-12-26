import { NextRequest, NextResponse } from "next/server";
import { isMultiUser, withUser } from "@/lib/auth";
import { apiError, toApiError } from "@/lib/http";
import { listSharedWithMe, UserAuthError } from "@/lib/users";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function withNoStore(res: NextResponse): NextResponse {
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}

export const GET = withUser(async (_req: NextRequest, _ctx, user) => {
  try {
    if (!isMultiUser()) return withNoStore(apiError("Not found.", 404));
    return withNoStore(
      NextResponse.json({ shares: listSharedWithMe(user.userId) }),
    );
  } catch (err) {
    if (err instanceof UserAuthError) {
      return withNoStore(apiError(err.message, err.status));
    }
    return toApiError(err);
  }
});
