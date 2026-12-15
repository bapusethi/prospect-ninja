import { NextResponse } from "next/server";
import { stripeConfig } from "@/modules/billing/config";
import { handleStripeEvent, verifyStripeSignature, type StripeEvent } from "@/modules/billing/stripe";

/**
 * Spec 006, PAY-9: Stripe webhooks, the source of truth for subscriptions.
 * Unsigned or wrongly signed requests get 400 and change nothing.
 */
export async function POST(request: Request) {
  const rawBody = await request.text();
  const signature = request.headers.get("stripe-signature");
  if (!verifyStripeSignature(rawBody, signature, stripeConfig().webhookSecret)) {
    return NextResponse.json({ error: "Invalid signature." }, { status: 400 });
  }
  let event: StripeEvent;
  try {
    event = JSON.parse(rawBody) as StripeEvent;
  } catch {
    return NextResponse.json({ error: "Invalid JSON." }, { status: 400 });
  }
  if (typeof event?.id !== "string" || typeof event.type !== "string" || !event.data?.object) {
    return NextResponse.json({ error: "Not a Stripe event." }, { status: 400 });
  }
  // A thrown error answers 500, so Stripe retries the event later.
  await handleStripeEvent(event);
  return NextResponse.json({ received: true });
}
