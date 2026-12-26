import { NextRequest, NextResponse } from "next/server";
import { checkOriginCsrf, isMultiUser, withUser } from "@/lib/auth";
import { apiError, toApiError } from "@/lib/http";
import { createDocument, getDocumentDetail, getDocumentText } from "@/lib/documents";
import { runWithUserScope } from "@/lib/userContext";
import {
  getSharedDocumentRecord,
  getUserRecordById,
  userRecordToScope,
  UserAuthError,
} from "@/lib/users";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function withNoStore(res: NextResponse): NextResponse {
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}

type Params = { params: Promise<{ shareId: string }> };

export const GET = withUser<Params>(async (_req, { params }, user) => {
  try {
    if (!isMultiUser()) return withNoStore(apiError("Not found.", 404));
    const { shareId } = await params;
    const share = getSharedDocumentRecord(shareId, user.userId);
    if (!share) return withNoStore(apiError("Shared document not found.", 404));
    const owner = getUserRecordById(share.ownerId);
    if (!owner || owner.disabled) {
      return withNoStore(apiError("Shared document not found.", 404));
    }
    const doc = runWithUserScope(userRecordToScope(owner, "session"), () =>
      getDocumentDetail(share.docId),
    );
    if (!doc) return withNoStore(apiError("Shared document not found.", 404));
    return withNoStore(
      NextResponse.json({
        share,
        document: {
          ...doc,
          sentences: doc.sentences.map((s) => ({
            ...s,
            audioHash: null,
            audioUrl: null,
          })),
          audioNotes: undefined,
        },
      }),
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
    const { shareId } = await params;
    const share = getSharedDocumentRecord(shareId, user.userId);
    if (!share) return withNoStore(apiError("Shared document not found.", 404));
    const owner = getUserRecordById(share.ownerId);
    if (!owner || owner.disabled) {
      return withNoStore(apiError("Shared document not found.", 404));
    }
    const source = runWithUserScope(userRecordToScope(owner, "session"), () => {
      const doc = getDocumentDetail(share.docId);
      if (!doc) return null;
      return {
        title: doc.title,
        author: doc.author,
        sourceType: doc.sourceType,
        sourceUrl: doc.sourceUrl,
        text: getDocumentText(share.docId),
      };
    });
    if (!source || !source.text) {
      return withNoStore(apiError("Shared document not found.", 404));
    }
    // createDocument runs back inside the caller's own scope (the withUser
    // wrapper already bound it), so the copy lands in the caller's library.
    const copied = createDocument({
      title: source.title,
      text: source.text,
      author: source.author,
      sourceType: source.sourceType,
      sourceUrl: source.sourceUrl,
    });
    return withNoStore(NextResponse.json({ document: copied }, { status: 201 }));
  } catch (err) {
    if (err instanceof UserAuthError) {
      return withNoStore(apiError(err.message, err.status));
    }
    return toApiError(err);
  }
});
