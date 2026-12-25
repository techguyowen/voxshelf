import { NextRequest, NextResponse } from "next/server";
import { withUser } from "@/lib/auth";
import { cacheStats, clearCache } from "@/lib/audioCache";
import { toApiError } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/cache — audio cache statistics. */
export const GET = withUser(async (req: NextRequest) => {
  try {
    return NextResponse.json(cacheStats());
  } catch (err) {
    return toApiError(err);
  }
});

/** DELETE /api/cache — clear all cached audio (files + index). */
export const DELETE = withUser(async (req: NextRequest) => {
  try {
    const result = clearCache();
    return NextResponse.json({ ok: true, ...result, stats: cacheStats() });
  } catch (err) {
    return toApiError(err);
  }
});
