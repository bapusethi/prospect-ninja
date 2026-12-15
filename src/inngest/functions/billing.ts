import { cron } from "inngest";
import { inngest } from "@/inngest/client";
import { runBillingSweep } from "@/modules/billing/sweep";

/** Spec 006, PAY-10: hourly billing emails (reminder, hold started, grace ending, launch). */
export const billingSweep = inngest.createFunction(
  {
    id: "billing-sweep",
    name: "billing/sweep",
    triggers: [cron("15 * * * *")],
    retries: 3,
    concurrency: { limit: 1 },
  },
  async ({ step }) => step.run("sweep", () => runBillingSweep()),
);

export const billingFunctions = [billingSweep];
