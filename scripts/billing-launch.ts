/**
 * Spec 006 (PAY-2, PAY-11): turn billing on for the first time.
 *
 *   BILLING_ENFORCED=true + STRIPE_* set, then: npm run billing:launch
 *
 * Records the launch time once (BillingSettings.enforcedFrom) and gives every
 * existing user a free period ending 7 days from now. A second run changes
 * nothing and sends nothing. Launch emails go out from the billing/sweep job,
 * which this script asks Inngest to run now.
 */
import { inngest, billingSweepRequested } from "../src/inngest/client";
import { prisma } from "../src/lib/db";
import { isBillingEnforced } from "../src/modules/billing/config";
import { launchBilling } from "../src/modules/billing/sweep";

async function main() {
  const result = await launchBilling(new Date(), { enforced: isBillingEnforced() });
  if (!result.launched) {
    if (result.reason === "not_enforced") {
      console.error(
        "Billing is not enforced. Set BILLING_ENFORCED=true, STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET and STRIPE_PRICE_ID first.",
      );
      process.exitCode = 1;
      return;
    }
    console.log(`Billing was already launched at ${result.enforcedFrom.toISOString()}. Nothing changed.`);
    return;
  }
  console.log(
    `Billing launched at ${result.enforcedFrom.toISOString()}: ${result.users} existing users have a free period until ${result.freePeriodEndsAt.toISOString()}.`,
  );
  try {
    await inngest.send(billingSweepRequested.create({}));
    console.log("Queued billing/sweep: launch emails go out now (spread across days if there are many).");
  } catch (error) {
    console.warn(
      "Could not reach Inngest; launch emails go out with the next hourly billing/sweep.",
      error instanceof Error ? error.message : error,
    );
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
