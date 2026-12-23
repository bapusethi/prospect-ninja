import { NextResponse } from "next/server";
import { fromUnknownError } from "@/lib/http";
import { getApiUser } from "@/lib/session";
import { getInvitationUsage } from "@/modules/limits/invitations";

/** Connection requests used today and in the last 7 days (spec 010, PLN-8). */
export async function GET() {
  const { user, response } = await getApiUser();
  if (!user) {
    return response;
  }
  try {
    const usage = await getInvitationUsage(user.id);
    return NextResponse.json({ usage });
  } catch (error) {
    return fromUnknownError(error);
  }
}
