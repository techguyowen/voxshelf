import { NextRequest, NextResponse } from "next/server";
import { checkOriginCsrf, isMultiUser, withUser } from "@/lib/auth";
import { apiError, toApiError } from "@/lib/http";
import { createApiToken, listApiTokens, UserAuthError } from "@/lib/users";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function withNoStore(res: NextResponse): NextResponse {
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}

export const GET = withUser(async (req: NextRequest, _ctx, user) => {
  try {
    if (!isMultiUser()) return withNoStore(apiError("Not found.", 404));
    return withNoStore(
      NextResponse.json({ tokens: listApiTokens(user.userId) }),
    );
  } catch (err) {
    if (err instanceof UserAuthError) {
      return withNoStore(apiError(err.message, err.status));
    }
    return toApiError(err);
  }
});

export const POST = withUser(async (req: NextRequest, _ctx, user) => {
  try {
    const csrf = checkOriginCsrf(req);
    if (csrf) return withNoStore(csrf);
    if (!isMultiUser()) return withNoStore(apiError("Not found.", 404));
    if (user.authMethod === "api-token") {
      return withNoStore(apiError("API tokens cannot create other tokens.", 403));
    }
    const body = (await req.json().catch(() => null)) as {
      label?: unknown;
      scopes?: unknown;
    } | null;
    if (typeof body?.label !== "string" || !body.label.trim()) {
      return withNoStore(apiError("label is required.", 400));
    }
    let scopes: ("sync" | "api")[] | undefined;
    if (body.scopes !== undefined) {
      if (
        !Array.isArray(body.scopes) ||
        !body.scopes.every((s) => s === "sync" || s === "api")
      ) {
        return withNoStore(apiError("scopes must be an array of 'sync' and/or 'api'.", 400));
      }
      scopes = body.scopes as ("sync" | "api")[];
    }
    const { rawToken, token } = createApiToken(user.userId, {
      label: body.label,
      scopes,
    });
    return withNoStore(
      NextResponse.json({ token, secret: rawToken }, { status: 201 }),
    );
  } catch (err) {
    if (err instanceof UserAuthError) {
      return withNoStore(apiError(err.message, err.status));
    }
    return toApiError(err);
  }
});
