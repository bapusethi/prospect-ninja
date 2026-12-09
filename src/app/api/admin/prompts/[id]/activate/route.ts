import { NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/admin";
import { fromUnknownError } from "@/lib/http";
import { activateVersion } from "@/modules/prompts/service";

type Params = { params: Promise<{ id: string }> };

/** Spec 004, PRM-2: make a stored version the one in use. */
export async function POST(_request: Request, { params }: Params) {
  const { user, response } = await requireAdminApi();
  if (!user) {
    return response;
  }
  try {
    const { id } = await params;
    const version = await activateVersion(id, user.id);
    return NextResponse.json({ version });
  } catch (error) {
    return fromUnknownError(error);
  }
}
