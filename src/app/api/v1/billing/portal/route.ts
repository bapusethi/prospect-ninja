import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/session";
import { billingErrorResponse } from "@/modules/billing/http";
import { createPortalSession } from "@/modules/billing/stripe";

/** Spec 006, PAY-4: a Stripe Customer Portal URL for the effective user. Works on hold. */
export async function POST() {
  const { user, response } = await getApiUser({ allowOnHold: true });
  if (!user) {
    return response;
  }
  try {
    return NextResponse.json(await createPortalSession(user.id));
  } catch (error) {
    return billingErrorResponse(error);
  }
}
