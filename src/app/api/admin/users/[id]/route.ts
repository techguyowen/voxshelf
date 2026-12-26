import { NextRequest, NextResponse } from "next/server";
import { checkOriginCsrf, isMultiUser, withAdmin } from "@/lib/auth";
import { apiError, toApiError } from "@/lib/http";
import { deleteUser, updateUser, UserAuthError } from "@/lib/users";
import type { UserRole } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function withNoStore(res: NextResponse): NextResponse {
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}

export const PATCH = withAdmin<{ params: Promise<{ id: string }> }>(
  async (req, { params }, user) => {
    try {
      const csrf = checkOriginCsrf(req);
      if (csrf) return withNoStore(csrf);
      if (!isMultiUser()) return withNoStore(apiError("Not found.", 404));
      const { id } = await params;
      const body = (await req.json().catch(() => null)) as {
        displayName?: unknown;
        role?: unknown;
        disabled?: unknown;
        allowServerGeminiKey?: unknown;
        quotaBytes?: unknown;
      } | null;
      const patch: {
        displayName?: string;
        role?: UserRole;
        disabled?: boolean;
        allowServerGeminiKey?: boolean;
        quotaBytes?: number | null;
      } = {};
      if (body?.displayName !== undefined) {
        if (typeof body.displayName !== "string" || !body.displayName.trim()) {
          return withNoStore(apiError("displayName must be a non-empty string.", 400));
        }
        patch.displayName = body.displayName;
      }
      if (body?.role !== undefined) {
        if (body.role !== "user" && body.role !== "admin") {
          return withNoStore(apiError("role must be 'user' or 'admin'.", 400));
        }
        patch.role = body.role;
      }
      if (body?.disabled !== undefined) {
        if (typeof body.disabled !== "boolean") {
          return withNoStore(apiError("disabled must be a boolean.", 400));
        }
        patch.disabled = body.disabled;
      }
      if (body?.allowServerGeminiKey !== undefined) {
        if (typeof body.allowServerGeminiKey !== "boolean") {
          return withNoStore(apiError("allowServerGeminiKey must be a boolean.", 400));
        }
        patch.allowServerGeminiKey = body.allowServerGeminiKey;
      }
      if (body?.quotaBytes !== undefined) {
        if (body.quotaBytes !== null && typeof body.quotaBytes !== "number") {
          return withNoStore(apiError("quotaBytes must be null or a non-negative integer.", 400));
        }
        patch.quotaBytes = body.quotaBytes as number | null;
      }
      const updated = await updateUser(id, patch);
      return withNoStore(NextResponse.json({ user: updated }));
    } catch (err) {
      if (err instanceof UserAuthError) {
        return withNoStore(apiError(err.message, err.status));
      }
      return toApiError(err);
    }
  },
);

export const DELETE = withAdmin<{ params: Promise<{ id: string }> }>(
  async (req, { params }, user) => {
    try {
      const csrf = checkOriginCsrf(req);
      if (csrf) return withNoStore(csrf);
      if (!isMultiUser()) return withNoStore(apiError("Not found.", 404));
      const { id } = await params;
      deleteUser(id, user.userId);
      return withNoStore(NextResponse.json({ ok: true }));
    } catch (err) {
      if (err instanceof UserAuthError) {
        return withNoStore(apiError(err.message, err.status));
      }
      return toApiError(err);
    }
  },
);
