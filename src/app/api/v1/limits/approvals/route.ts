import { NextResponse } from "next/server";
import { fromUnknownError } from "@/lib/http";
import { getApiUser } from "@/lib/session";
import { getApprovalUsage } from "@/modules/limits/approvals";

/** Today's approval usage for the session user (spec 001, DAL-7). */
export async function GET() {
  const { user, response } = await getApiUser();
  if (!user) {
    return response;
  }
  try {
    const usage = await getApprovalUsage(user.id);
    return NextResponse.json({ usage });
  } catch (error) {
    return fromUnknownError(error);
  }
}
