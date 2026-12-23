import { DEFAULT_PLAN } from "@/config/plans";
import { runInteractiveTransaction } from "@/lib/db";
import { lockPlan, planChangeData } from "./plans";
import { parseOfferedPlan } from "./prices";
import {
  EMPTY_BILLING,
  billingInfoFrom,
  contextFromEnv,
  getBillingState,
  upsertUserBilling,
  type BillingInfo,
} from "./state";
import { BillingApiError } from "./stripeClient";

/**
 * PLN-4: a user in their free period tries the other plan, without a card. The
 * new limits start at the next 00:00 UTC and the end date stays the same.
 */
export async function switchTrialPlan(userId: string, requested: unknown, now = new Date()): Promise<BillingInfo> {
  const plan = parseOfferedPlan(requested);
  const ctx = contextFromEnv();
  return runInteractiveTransaction(async (tx) => {
    await lockPlan(tx, userId);
    const user = await tx.user.findUnique({ where: { id: userId }, select: { email: true, billing: true } });
    if (!user) {
      throw new BillingApiError("User not found.", 404);
    }
    const { email } = user;
    const current = user.billing ?? EMPTY_BILLING;
    if (getBillingState({ ...current, email }, now, ctx) !== "free") {
      throw new BillingApiError(
        "You can only switch plan this way during your free period.",
        409,
        "plan_change_not_allowed",
      );
    }
    if ((current.plan ?? DEFAULT_PLAN) === plan) {
      return billingInfoFrom({ ...current, email }, now, ctx);
    }
    const updated = await upsertUserBilling(tx, userId, planChangeData(current, { plan }, now));
    await tx.billingEvent.create({
      data: {
        userId,
        type: "plan_changed",
        data: { oldPlan: current.plan ?? DEFAULT_PLAN, newPlan: plan, source: "user" },
      },
    });
    return billingInfoFrom({ ...updated, email }, now, ctx);
  });
}
