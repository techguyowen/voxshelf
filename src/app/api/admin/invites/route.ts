import { NextRequest, NextResponse } from "next/server";
import { checkOriginCsrf, isMultiUser, withAdmin } from "@/lib/auth";
import { apiError, toApiError } from "@/lib/http";
import { createInvite, listInvites, UserAuthError } from "@/lib/users";
import type { UserRole } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function withNoStore(res: NextResponse): NextResponse {
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}

export const GET = withAdmin(async (_req: NextRequest) => {
  try {
    if (!isMultiUser()) return withNoStore(apiError("Not found.", 404));
    return withNoStore(NextResponse.json({ invites: listInvites() }));
  } catch (err) {
    if (err instanceof UserAuthError) {
      return withNoStore(apiError(err.message, err.status));
    }
    return toApiError(err);
  }
});

export const POST = withAdmin(async (req: NextRequest, _ctx, user) => {
  try {
    const csrf = checkOriginCsrf(req);
    if (csrf) return withNoStore(csrf);
    if (!isMultiUser()) return withNoStore(apiError("Not found.", 404));
    const body = (await req.json().catch(() => null)) as {
      role?: unknown;
      maxUses?: unknown;
      expiresInDays?: unknown;
    } | null;
    let role: UserRole | undefined;
    if (body?.role !== undefined) {
      if (body.role !== "user" && body.role !== "admin") {
        return withNoStore(apiError("role must be 'user' or 'admin'.", 400));
      }
      role = body.role;
    }
    let maxUses: number | undefined;
    if (body?.maxUses !== undefined) {
      if (typeof body.maxUses !== "number") {
        return withNoStore(apiError("maxUses must be a number.", 400));
      }
      maxUses = body.maxUses;
    }
    let expiresInDays: number | null | undefined;
    if (body?.expiresInDays !== undefined) {
      if (
        body.expiresInDays !== null &&
        typeof body.expiresInDays !== "number"
      ) {
        return withNoStore(apiError("expiresInDays must be a number or null.", 400));
      }
      expiresInDays = body.expiresInDays as number | null;
    }
    const { invite, code } = createInvite(user.userId, {
      role,
      maxUses,
      expiresInDays,
    });
    return withNoStore(NextResponse.json({ invite, code }, { status: 201 }));
  } catch (err) {
    if (err instanceof UserAuthError) {
      return withNoStore(apiError(err.message, err.status));
    }
    return toApiError(err);
  }
});
