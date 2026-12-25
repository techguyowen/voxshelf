import { NextRequest, NextResponse } from "next/server";
import { getAuthStatusForRequest } from "@/lib/auth";
import { toApiError } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    return NextResponse.json(getAuthStatusForRequest(req), {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (err) {
    return toApiError(err);
  }
}
