import { NextRequest, NextResponse } from "next/server";
import { isMultiUser, withUser } from "@/lib/auth";
import { exportCombinedAudiobook, safeName } from "@/lib/audiobookExport";
import { getDocumentDetail } from "@/lib/documents";
import { apiError, toApiError } from "@/lib/http";
import type { AudiobookExportFormat, DocumentDetail } from "@/lib/types";
import { isValidVoice } from "@/lib/voices";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const FORMATS: AudiobookExportFormat[] = ["chapter-zip", "wav", "m4b"];

function withNoStore(res: NextResponse): NextResponse {
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}

export const POST = withUser(async (req: NextRequest) => {
  try {
    if (!isMultiUser()) return withNoStore(apiError("Not found.", 404));
    const body = (await req.json().catch(() => null)) as {
      docIds?: unknown;
      title?: unknown;
      author?: unknown;
      voice?: unknown;
      style?: unknown;
      format?: unknown;
    } | null;
    const docIds = body?.docIds;
    if (
      !Array.isArray(docIds) ||
      docIds.length < 2 ||
      docIds.length > 50 ||
      !docIds.every((d): d is string => typeof d === "string" && d.length > 0) ||
      new Set(docIds).size !== docIds.length
    ) {
      return withNoStore(apiError("docIds must be an array of 2..50 unique document ids.", 400));
    }
    const rawFormat =
      typeof body?.format === "string" ? body.format : "chapter-zip";
    if (!(FORMATS as string[]).includes(rawFormat)) {
      return withNoStore(apiError("Unknown format. Use chapter-zip, wav, or m4b.", 400));
    }
    const docs: DocumentDetail[] = [];
    for (const id of docIds) {
      const doc = getDocumentDetail(id);
      if (!doc) return withNoStore(apiError("Document not found.", 404));
      if (doc.sentences.length === 0) {
        return withNoStore(apiError("Document has no sentences.", 400));
      }
      docs.push(doc);
    }
    const voice =
      typeof body?.voice === "string" && body.voice
        ? body.voice
        : (docs[0]?.voice ?? "");
    if (!isValidVoice(voice)) return withNoStore(apiError("Unknown voice.", 400));
    const style = typeof body?.style === "string" ? body.style : "";
    const title =
      typeof body?.title === "string" && body.title.trim()
        ? body.title.trim().slice(0, 300)
        : docs.map((d) => d.title).join(" + ").slice(0, 300) || "Audiobook";
    const author = typeof body?.author === "string" ? body.author : null;
    const result = await exportCombinedAudiobook(docs, {
      title,
      author,
      voice,
      style,
      format: rawFormat as AudiobookExportFormat,
    });
    const filename = `${safeName(title)}.${result.ext}`;
    return new NextResponse(result.buffer as unknown as BodyInit, {
      status: 200,
      headers: {
        "Content-Type": result.mime,
        "Content-Length": String(result.buffer.length),
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (err) {
    return toApiError(err);
  }
});
