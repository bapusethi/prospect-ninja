import { NextResponse } from "next/server";
import { fromUnknownError } from "@/lib/http";
import { getApiUser } from "@/lib/session";
import { generateDraftsForCampaign } from "@/modules/outreach/service";

type Params = { params: Promise<{ id: string }> };

export async function POST(_: Request, { params }: Params) {
  const { user, response } = await getApiUser();
  if (!user) {
    return response;
  }
  try {
    const { id } = await params;
    const result = await generateDraftsForCampaign(user.id, id);
    return NextResponse.json({ result });
  } catch (error) {
    return fromUnknownError(error);
  }
}
