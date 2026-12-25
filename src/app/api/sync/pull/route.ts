import { NextRequest, NextResponse } from "next/server";
import { withUser } from "@/lib/auth";
import { apiError, toApiError } from "@/lib/http";
import {
  collectChanges,
  normalizeCursors,
  normalizeTables,
  SYNC_VERSION,
} from "@/lib/sync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/sync/pull — { v, cursors, tables? }.
 * Returns rows newer than the caller's cursors, plus fresh cursors.
 */
export const POST = withUser(async (req: NextRequest) => {
  try {
    const body = (await req.json()) as {
      v?: number;
      cursors?: unknown;
      tables?: unknown;
    };
    if (body.v !== SYNC_VERSION) {
      return apiError(
        `Unsupported sync version (want ${SYNC_VERSION}). Update both sides.`,
        400,
      );
    }
    const result = collectChanges(
      normalizeCursors(body.cursors),
      normalizeTables(body.tables),
    );
    return NextResponse.json({
      v: SYNC_VERSION,
      ...result,
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    return toApiError(err);
  }
}, { requiredScope: "sync" });
