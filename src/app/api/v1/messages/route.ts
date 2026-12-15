import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/session";
import { listApprovalQueue, listHistory } from "@/modules/outreach/service";

export async function GET(request: Request) {
  const { user, response } = await getApiUser();
  if (!user) {
    return response;
  }
  const { searchParams } = new URL(request.url);
  const view = searchParams.get("view");
  const messages =
    view === "history"
      ? await listHistory(user.id)
      : await listApprovalQueue(user.id);
  return NextResponse.json({ messages });
}
