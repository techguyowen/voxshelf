import { NextRequest, NextResponse } from "next/server";
import { withAdmin } from "@/lib/auth";
import { toApiError } from "@/lib/http";
import { runSyncNow } from "@/lib/syncWorker";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/sync/now — run one full push/pull cycle and return the summary. */
export const POST = withAdmin(async (req: NextRequest) => {
  try {
    return NextResponse.json(await runSyncNow());
  } catch (err) {
    return toApiError(err);
  }
});
