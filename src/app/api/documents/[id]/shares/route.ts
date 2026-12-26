import { NextRequest, NextResponse } from "next/server";
import { checkOriginCsrf, isMultiUser, withUser } from "@/lib/auth";
import { apiError, toApiError } from "@/lib/http";
import { getDocumentDetail } from "@/lib/documents";
import {
  listDocumentShares,
  shareDocument,
  unshareDocument,
  UserAuthError,
} from "@/lib/users";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function withNoStore(res: NextResponse): NextResponse {
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}

type Params = { params: Promise<{ id: string }> };

export const GET = withUser<Params>(async (_req, { params }, user) => {
  try {
    if (!isMultiUser()) return withNoStore(apiError("Not found.", 404));
    const { id } = await params;
    const doc = getDocumentDetail(id);
    if (!doc) return withNoStore(apiError("Document not found.", 404));
    return withNoStore(
      NextResponse.json({ shares: listDocumentShares(user.userId, id) }),
    );
  } catch (err) {
    if (err instanceof UserAuthError) {
      return withNoStore(apiError(err.message, err.status));
    }
    return toApiError(err);
  }
});

export const POST = withUser<Params>(async (req, { params }, user) => {
  try {
    const csrf = checkOriginCsrf(req);
    if (csrf) return withNoStore(csrf);
    if (!isMultiUser()) return withNoStore(apiError("Not found.", 404));
    const { id } = await params;
    const doc = getDocumentDetail(id);
    if (!doc) return withNoStore(apiError("Document not found.", 404));
    const body = (await req.json().catch(() => null)) as {
      target?: unknown;
    } | null;
    const target = typeof body?.target === "string" ? body.target : "";
    if (!target) {
      return withNoStore(apiError("target is required.", 400));
    }
    const share = shareDocument({
      ownerId: user.userId,
      docId: id,
      target,
      title: doc.title,
      author: doc.author,
      wordCount: doc.wordCount,
      sentenceCount: doc.sentenceCount,
    });
    return withNoStore(NextResponse.json({ share }, { status: 201 }));
  } catch (err) {
    if (err instanceof UserAuthError) {
      return withNoStore(apiError(err.message, err.status));
    }
    return toApiError(err);
  }
});

export const DELETE = withUser<Params>(async (req, { params }, user) => {
  try {
    const csrf = checkOriginCsrf(req);
    if (csrf) return withNoStore(csrf);
    if (!isMultiUser()) return withNoStore(apiError("Not found.", 404));
    await params;
    let shareId = req.nextUrl.searchParams.get("shareId") || "";
    if (!shareId) {
      const body = (await req.json().catch(() => null)) as {
        shareId?: unknown;
      } | null;
      if (typeof body?.shareId === "string") shareId = body.shareId;
    }
    if (!shareId) {
      return withNoStore(apiError("shareId is required.", 400));
    }
    if (!unshareDocument(user.userId, shareId)) {
      return withNoStore(apiError("Share not found.", 404));
    }
    return withNoStore(NextResponse.json({ ok: true }));
  } catch (err) {
    if (err instanceof UserAuthError) {
      return withNoStore(apiError(err.message, err.status));
    }
    return toApiError(err);
  }
});
