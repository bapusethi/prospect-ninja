import { NextResponse } from "next/server";
import { fromUnknownError } from "@/lib/http";
import { getApiUser } from "@/lib/session";
import { getLeadStats } from "@/modules/leads/service";

export async function GET() {
  const { user, response } = await getApiUser();
  if (!user) {
    return response;
  }
  try {
    const stats = await getLeadStats(user.id);
    return NextResponse.json({ stats });
  } catch (error) {
    return fromUnknownError(error);
  }
}
