import { NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/admin";
import { fromUnknownError, jsonError } from "@/lib/http";
import { setLinkedinPremium } from "@/modules/limits/linkedinAccount";

type Params = { params: Promise<{ userId: string }> };

/** Spec 011, FLA-1: `{ premium: boolean }`. Applies from the user's next draft and send. */
export async function POST(request: Request, { params }: Params) {
  const { user: admin, response } = await requireAdminApi();
  if (!admin) {
    return response;
  }
  try {
    const { userId } = await params;
    const result = await setLinkedinPremium(userId, await request.json().catch(() => ({})));
    return result ? NextResponse.json(result) : jsonError("User not found.", 404);
  } catch (error) {
    return fromUnknownError(error);
  }
}
