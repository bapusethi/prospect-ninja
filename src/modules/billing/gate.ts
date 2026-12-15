import { isPrismaUnavailable } from "@/lib/db";
import { billingRequiredResponse } from "@/lib/http";
import { BillingRequiredError, assertBillingActive } from "./state";

/**
 * Spec 006, PAY-6: the billing check behind getApiUser(). Returns the 402
 * response to send, or null to go on. `allowOnHold` is the allow-list escape,
 * used only by the billing and settings routes (see lib/session.ts).
 */
export async function apiBillingGate(
  user: { id: string },
  options: { allowOnHold?: boolean } = {},
  now = new Date(),
) {
  if (options.allowOnHold) {
    return null;
  }
  try {
    await assertBillingActive(user, now);
    return null;
  } catch (error) {
    if (error instanceof BillingRequiredError) {
      return billingRequiredResponse();
    }
    // Database down: the route's own queries fail next, as before.
    if (isPrismaUnavailable(error)) {
      return null;
    }
    throw error;
  }
}
