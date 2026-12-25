import { NextRequest, NextResponse } from "next/server";
import { withUser } from "@/lib/auth";
import { createFolder, listFolders } from "@/lib/documents";
import { apiError, toApiError } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/folders */
export const GET = withUser(async (req: NextRequest) => {
  try {
    return NextResponse.json({ folders: listFolders() });
  } catch (err) {
    return toApiError(err);
  }
});

/** POST /api/folders — { name, color? } */
export const POST = withUser(async (req: NextRequest) => {
  try {
    const body = (await req.json()) as { name?: string; color?: string };
    if (typeof body.name !== "string" || !body.name.trim()) {
      return apiError("name is required.", 400);
    }
    const folder = createFolder(body.name, body.color);
    return NextResponse.json(folder, { status: 201 });
  } catch (err) {
    return toApiError(err);
  }
});
