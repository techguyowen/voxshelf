import { NextRequest, NextResponse } from "next/server";
import { withAdmin } from "@/lib/auth";
import { toApiError } from "@/lib/http";
import { getSyncStatus } from "@/lib/syncWorker";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/sync/status — local sync config + last-cycle summary. */
export const GET = withAdmin(async (req: NextRequest) => {
  try {
    return NextResponse.json(getSyncStatus());
  } catch (err) {
    return toApiError(err);
  }
});
