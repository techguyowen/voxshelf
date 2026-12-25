import { readFileSync } from "fs";
import { NextRequest, NextResponse } from "next/server";
import { withUser } from "@/lib/auth";
import { getCachedAudio } from "@/lib/audioCache";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/audio/[hash] — stream a cached WAV file (immutable, cacheable). */
export const GET = withUser<{ params: Promise<{ hash: string }> }>(async (req, { params }, _user) => {
  const { hash } = await params;
  const cached = getCachedAudio(hash);
  if (!cached) {
    return NextResponse.json({ error: "Audio not found." }, { status: 404 });
  }
  const data = readFileSync(cached.filePath);
  return new NextResponse(data as unknown as BodyInit, {
    status: 200,
    headers: {
      "Content-Type": "audio/wav",
      "Content-Length": String(data.length),
      "Cache-Control": "private, max-age=31536000, immutable",
      Vary: "Cookie, Authorization",
      "Accept-Ranges": "bytes",
      "Content-Disposition": `inline; filename="${hash}.wav"`,
    },
  });
});
