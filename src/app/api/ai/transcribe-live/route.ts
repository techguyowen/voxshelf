import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth";
import { createLiveTranscribeSessionToken } from "@/lib/gemini";
import { toApiError } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/ai/transcribe-live — Mint a single-use ephemeral token for gemini-transcribe-live-1. */
export async function POST(req: NextRequest) {
  const denied = requireAuth(req);
  if (denied) return denied;
  try {
    const body = (await req.json().catch(() => ({}))) as {
      key?: string;
      model?: string;
      languageCodes?: string[];
    };
    const session = await createLiveTranscribeSessionToken({
      key: body.key,
      model: body.model,
      languageCodes: body.languageCodes,
    });
    return NextResponse.json(session);
  } catch (err) {
    return toApiError(err);
  }
}
