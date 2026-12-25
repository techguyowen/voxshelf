import { NextRequest, NextResponse } from "next/server";
import { withUser } from "@/lib/auth";
import { toApiError } from "@/lib/http";
import { collectLibrary, SYNC_VERSION } from "@/lib/sync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/sync/library — lightweight peer catalog for the server browser.
 * Titles/metadata only, no text. Bearer-authed like push/pull.
 */
export const GET = withUser(async (req: NextRequest) => {
  try {
    return NextResponse.json({ v: SYNC_VERSION, ...collectLibrary() });
  } catch (err) {
    return toApiError(err);
  }
}, { requiredScope: "sync" });
