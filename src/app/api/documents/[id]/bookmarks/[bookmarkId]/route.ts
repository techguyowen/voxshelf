import { NextRequest, NextResponse } from "next/server";
import { withUser } from "@/lib/auth";
import { deleteBookmark } from "@/lib/documents";
import { apiError, toApiError } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** DELETE /api/documents/[id]/bookmarks/[bookmarkId] */
export const DELETE = withUser<{ params: Promise<{ id: string; bookmarkId: string }> }>(async (req, { params }, _user) => {
  try {
    const { bookmarkId } = await params;
    if (!deleteBookmark(bookmarkId)) return apiError("Bookmark not found.", 404);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return toApiError(err);
  }
});
