import { NextRequest, NextResponse } from "next/server";
import { checkOriginCsrf, isMultiUser, withAdmin } from "@/lib/auth";
import { apiError, toApiError } from "@/lib/http";
import {
  createUser,
  getAllowServerGeminiKeyDefault,
  isRegistrationOpen,
  isSharedAudioCacheEnabled,
  listAdminUsers,
  UserAuthError,
} from "@/lib/users";
import type { UserRole } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function withNoStore(res: NextResponse): NextResponse {
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}

export const GET = withAdmin(async (req: NextRequest) => {
  try {
    if (!isMultiUser()) return withNoStore(apiError("Not found.", 404));
    return withNoStore(
      NextResponse.json({
        users: listAdminUsers(),
        registrationOpen: isRegistrationOpen(),
        allowServerGeminiKeyDefault: getAllowServerGeminiKeyDefault(),
        sharedAudioCache: isSharedAudioCacheEnabled(),
        serverKeyConfigured: Boolean((process.env.GEMINI_API_KEY || "").trim()),
      }),
    );
  } catch (err) {
    if (err instanceof UserAuthError) {
      return withNoStore(apiError(err.message, err.status));
    }
    return toApiError(err);
  }
});

export const POST = withAdmin(async (req: NextRequest) => {
  try {
    const csrf = checkOriginCsrf(req);
    if (csrf) return withNoStore(csrf);
    if (!isMultiUser()) return withNoStore(apiError("Not found.", 404));
    const body = (await req.json().catch(() => null)) as {
      username?: unknown;
      displayName?: unknown;
      password?: unknown;
      role?: unknown;
      allowServerGeminiKey?: unknown;
      quotaBytes?: unknown;
    } | null;
    const username = typeof body?.username === "string" ? body.username : "";
    const password = typeof body?.password === "string" ? body.password : "";
    if (!username.trim() || !password) {
      return withNoStore(apiError("Username and password are required.", 400));
    }
    let role: UserRole | undefined;
    if (body?.role !== undefined) {
      if (body.role !== "user" && body.role !== "admin") {
        return withNoStore(apiError("role must be 'user' or 'admin'.", 400));
      }
      role = body.role;
    }
    let allowServerGeminiKey: boolean | undefined;
    if (body?.allowServerGeminiKey !== undefined) {
      if (typeof body.allowServerGeminiKey !== "boolean") {
        return withNoStore(apiError("allowServerGeminiKey must be a boolean.", 400));
      }
      allowServerGeminiKey = body.allowServerGeminiKey;
    }
    let displayName: string | undefined;
    if (body?.displayName !== undefined) {
      if (typeof body.displayName !== "string") {
        return withNoStore(apiError("displayName must be a string.", 400));
      }
      displayName = body.displayName;
    }
    let quotaBytes: number | null | undefined;
    if (body?.quotaBytes !== undefined) {
      if (body.quotaBytes !== null && typeof body.quotaBytes !== "number") {
        return withNoStore(apiError("quotaBytes must be null or a non-negative integer.", 400));
      }
      quotaBytes = body.quotaBytes as number | null;
    }
    const user = await createUser({
      username,
      displayName,
      password,
      role,
      allowServerGeminiKey,
      quotaBytes,
    });
    return withNoStore(NextResponse.json({ user }, { status: 201 }));
  } catch (err) {
    if (err instanceof UserAuthError) {
      return withNoStore(apiError(err.message, err.status));
    }
    return toApiError(err);
  }
});
