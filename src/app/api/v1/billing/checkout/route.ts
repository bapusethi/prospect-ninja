import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/session";
import { billingErrorResponse } from "@/modules/billing/http";
import { createCheckoutSession } from "@/modules/billing/stripe";

/** PAY-3, PLN-5: `{ plan }` → a Stripe Checkout URL for the effective user. Works on hold. */
export async function POST(request: Request) {
  const { user, response } = await getApiUser({ allowOnHold: true });
  if (!user) {
    return response;
  }
  const body = (await request.json().catch(() => null)) as { plan?: unknown } | null;
  try {
    return NextResponse.json(await createCheckoutSession(user.id, body?.plan));
  } catch (error) {
    return billingErrorResponse(error);
  }
}
