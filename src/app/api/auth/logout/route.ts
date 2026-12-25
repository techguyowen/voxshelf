import { NextRequest, NextResponse } from "next/server";
import {
  checkOriginCsrf,
  clearAuthCookieHeader,
  clearSessionCookieHeader,
  isMultiUser,
  SESSION_COOKIE,
} from "@/lib/auth";
import { toApiError } from "@/lib/http";
import { revokeSession } from "@/lib/users";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function withNoStore(res: NextResponse): NextResponse {
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}

export async function POST(req: NextRequest) {
  try {
    const csrf = checkOriginCsrf(req);
    if (csrf) return withNoStore(csrf);
    const raw = req.cookies.get(SESSION_COOKIE)?.value;
    if (raw && isMultiUser()) {
      revokeSession(raw);
    }
    const res = withNoStore(NextResponse.json({ ok: true }));
    res.headers.append("Set-Cookie", clearSessionCookieHeader(req));
    res.headers.append("Set-Cookie", clearAuthCookieHeader(req));
    return res;
  } catch (err) {
    return toApiError(err);
  }
}
