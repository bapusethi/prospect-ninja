import { NextResponse } from "next/server";
import { fromUnknownError } from "@/lib/http";
import { getApiUser } from "@/lib/session";
import { generateDraftForProspect } from "@/modules/outreach/service";

type Params = { params: Promise<{ id: string }> };

async function readReplaceExisting(request: Request) {
  try {
    const body = (await request.json()) as { replaceExisting?: unknown };
    return body.replaceExisting === true;
  } catch {
    return false;
  }
}

export async function POST(request: Request, { params }: Params) {
  const { user, response } = await getApiUser();
  if (!user) {
    return response;
  }
  try {
    const { id } = await params;
    const replaceExisting = await readReplaceExisting(request);
    const message = await generateDraftForProspect(user.id, id, {
      replaceExisting,
    });
    return NextResponse.json({ message });
  } catch (error) {
    return fromUnknownError(error);
  }
}
