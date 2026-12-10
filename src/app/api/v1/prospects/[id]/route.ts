import { NextResponse } from "next/server";
import { fromUnknownError, jsonError } from "@/lib/http";
import { getApiUser } from "@/lib/session";
import { deleteProspect, getProspect } from "@/modules/prospects/service";

type Params = { params: Promise<{ id: string }> };

export async function GET(_: Request, { params }: Params) {
  const user = await getApiUser();
  if (!user) {
    return jsonError("Unauthorized.", 401);
  }
  const { id } = await params;
  const prospect = await getProspect(user.id, id);
  if (!prospect) {
    return jsonError("Prospect not found.", 404);
  }
  return NextResponse.json({ prospect });
}

/** Discards a prospect; one discovered today frees a slot in today's quota. */
export async function DELETE(_: Request, { params }: Params) {
  const user = await getApiUser();
  if (!user) {
    return jsonError("Unauthorized.", 401);
  }
  try {
    const { id } = await params;
    const result = await deleteProspect(user.id, id);
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof Error && error.message === "Prospect not found.") {
      return jsonError(error.message, 404);
    }
    return fromUnknownError(error);
  }
}
