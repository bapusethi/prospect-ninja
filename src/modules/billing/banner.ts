import { REMINDER_DAYS } from "./config";
import type { BillingInfo } from "./state";

/** Spec 006, PAY-5: which billing banner to show, if any. Pure. */
export type BillingBannerModel =
  | { kind: "free"; tone: "neutral" | "warn"; daysLeft: number }
  | { kind: "past_due"; tone: "warn"; graceEndsAt: string };

export function billingBanner(
  billing: Pick<BillingInfo, "state" | "daysLeft" | "subscriptionStatus" | "graceEndsAt"> | null,
): BillingBannerModel | null {
  if (!billing) {
    return null;
  }
  if (billing.state === "free" && billing.daysLeft !== null) {
    return { kind: "free", tone: billing.daysLeft <= REMINDER_DAYS ? "warn" : "neutral", daysLeft: billing.daysLeft };
  }
  if (billing.state === "paid" && billing.subscriptionStatus === "past_due" && billing.graceEndsAt) {
    return { kind: "past_due", tone: "warn", graceEndsAt: billing.graceEndsAt };
  }
  return null;
}
