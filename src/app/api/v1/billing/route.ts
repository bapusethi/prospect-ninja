import { NextResponse } from "next/server";
import { jsonError } from "@/lib/http";
import { getApiUser } from "@/lib/session";
import { getBillingInfo } from "@/modules/billing/state";

/** Spec 006: the effective user's billing state. Works on hold (PAY-6). */
export async function GET() {
  const { user, response } = await getApiUser({ allowOnHold: true });
  if (!user) {
    return response;
  }
  const info = await getBillingInfo(user.id);
  if (!info) {
    return jsonError("Unauthorized.", 401);
  }
  return NextResponse.json({
    state: info.state,
    freePeriodEndsAt: info.freePeriodEndsAt,
    daysLeft: info.daysLeft,
    subscriptionStatus: info.subscriptionStatus,
    cancelAtPeriodEnd: info.cancelAtPeriodEnd,
    currentPeriodEnd: info.currentPeriodEnd,
    graceEndsAt: info.graceEndsAt,
    price: info.price,
  });
}
