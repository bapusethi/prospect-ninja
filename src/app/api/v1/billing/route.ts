import { NextResponse } from "next/server";
import { jsonError } from "@/lib/http";
import { getApiUser } from "@/lib/session";
import { getPlanOptions } from "@/modules/billing/prices";
import { getBillingInfo } from "@/modules/billing/state";

/** Spec 006: the effective user's billing state. Works on hold (PAY-6). */
export async function GET() {
  const { user, response } = await getApiUser({ allowOnHold: true });
  if (!user) {
    return response;
  }
  const [info, plans] = await Promise.all([getBillingInfo(user.id), getPlanOptions()]);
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
    plan: info.plan,
    planSource: info.planSource,
    planStartsAt: info.planStartsAt,
    chosenPlan: info.chosenPlan,
    plans,
    /** The price of the user's own plan, or null when Stripe can't be read. */
    price: plans.find((option) => option.id === info.ownPlan)?.price ?? null,
  });
}
