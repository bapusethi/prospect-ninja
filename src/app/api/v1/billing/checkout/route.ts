import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/session";
import { billingErrorResponse } from "@/modules/billing/http";
import { createCheckoutSession } from "@/modules/billing/stripe";

/** Spec 006, PAY-3: a Stripe Checkout URL for the effective user. Works on hold. */
export async function POST() {
  const { user, response } = await getApiUser({ allowOnHold: true });
  if (!user) {
    return response;
  }
  try {
    return NextResponse.json(await createCheckoutSession(user.id));
  } catch (error) {
    return billingErrorResponse(error);
  }
}
