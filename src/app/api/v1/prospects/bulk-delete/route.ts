import { NextResponse } from "next/server";
import { fromUnknownError, jsonError } from "@/lib/http";
import { getApiUser } from "@/lib/session";
import { deleteProspects } from "@/modules/prospects/service";

/**
 * Discards several prospects. Each one discovered today frees a slot in its
 * campaign's quota; contacted or missing prospects are skipped.
 */
export async function POST(request: Request) {
  const { user, response } = await getApiUser();
  if (!user) {
    return response;
  }
  try {
    const body = (await request.json().catch(() => null)) as { ids?: unknown } | null;
    if (!Array.isArray(body?.ids)) {
      return jsonError("Send the prospect IDs to delete as ids.", 400);
    }
    const result = await deleteProspects(user.id, body.ids as string[]);
    return NextResponse.json(result);
  } catch (error) {
    return fromUnknownError(error);
  }
}
