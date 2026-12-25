import { NextRequest, NextResponse } from "next/server";
import { checkOriginCsrf, isMultiUser, withAdmin } from "@/lib/auth";
import { apiError, toApiError } from "@/lib/http";
import {
  getAllowServerGeminiKeyDefault,
  isRegistrationOpen,
  setAllowServerGeminiKeyDefault,
  setRegistrationOpen,
  UserAuthError,
} from "@/lib/users";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function withNoStore(res: NextResponse): NextResponse {
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}

export const PATCH = withAdmin(async (req: NextRequest) => {
  try {
    const csrf = checkOriginCsrf(req);
    if (csrf) return withNoStore(csrf);
    if (!isMultiUser()) return withNoStore(apiError("Not found.", 404));
    const body = (await req.json().catch(() => null)) as {
      registrationOpen?: unknown;
      allowServerGeminiKeyDefault?: unknown;
    } | null;
    if (body?.registrationOpen !== undefined) {
      if (typeof body.registrationOpen !== "boolean") {
        return withNoStore(apiError("registrationOpen must be a boolean.", 400));
      }
      setRegistrationOpen(body.registrationOpen);
    }
    if (body?.allowServerGeminiKeyDefault !== undefined) {
      if (typeof body.allowServerGeminiKeyDefault !== "boolean") {
        return withNoStore(
          apiError("allowServerGeminiKeyDefault must be a boolean.", 400),
        );
      }
      setAllowServerGeminiKeyDefault(body.allowServerGeminiKeyDefault);
    }
    return withNoStore(
      NextResponse.json({
        registrationOpen: isRegistrationOpen(),
        allowServerGeminiKeyDefault: getAllowServerGeminiKeyDefault(),
      }),
    );
  } catch (err) {
    if (err instanceof UserAuthError) {
      return withNoStore(apiError(err.message, err.status));
    }
    return toApiError(err);
  }
});
