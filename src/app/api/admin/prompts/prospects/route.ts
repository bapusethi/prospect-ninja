import { NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/admin";
import { fromUnknownError } from "@/lib/http";
import { searchProspects } from "@/modules/prompts/playground";

/** Spec 004, PRM-6: prospects from any user to test a prompt against. */
export async function GET(request: Request) {
  const { user, response } = await requireAdminApi();
  if (!user) {
    return response;
  }
  try {
    const q = new URL(request.url).searchParams.get("q") ?? "";
    return NextResponse.json({ prospects: await searchProspects(q) });
  } catch (error) {
    return fromUnknownError(error);
  }
}
