import { NextRequest, NextResponse } from "next/server";
import { withUser } from "@/lib/auth";
import { getDefaultVoice } from "@/lib/settings";
import { toApiError } from "@/lib/http";
import { listLocalVoices } from "@/lib/localTts";
import { GEMINI_VOICES } from "@/lib/voices";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withUser(async (req: NextRequest) => {
  try {
    const localVoices = await listLocalVoices().catch(() => []);
    return NextResponse.json({ voices: GEMINI_VOICES, localVoices, default: getDefaultVoice() });
  } catch (err) {
    return toApiError(err);
  }
});
