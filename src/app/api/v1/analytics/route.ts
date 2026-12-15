import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/session";
import { getDashboardStats } from "@/modules/analytics/service";

export async function GET() {
  const { user, response } = await getApiUser();
  if (!user) {
    return response;
  }
  const stats = await getDashboardStats(user.id);
  return NextResponse.json({ stats });
}
