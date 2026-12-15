import { cron } from "inngest";
import { billingSweepRequested, inngest } from "@/inngest/client";
import { runBillingSweep } from "@/modules/billing/sweep";

/**
 * Spec 006, PAY-10: hourly billing emails (reminder, hold started, grace
 * ending, launch). Also run on demand by `npm run billing:launch`.
 */
export const billingSweep = inngest.createFunction(
  {
    id: "billing-sweep",
    name: "billing/sweep",
    triggers: [cron("15 * * * *"), billingSweepRequested],
    retries: 3,
    concurrency: { limit: 1 },
  },
  async ({ step }) => step.run("sweep", () => runBillingSweep()),
);

export const billingFunctions = [billingSweep];
