import { NextResponse } from "next/server";
import { BillingApiError, StripeRequestError } from "./stripe";

/** Maps billing errors to JSON responses (`{ error, code? }`). */
export function billingErrorResponse(error: unknown) {
  if (error instanceof BillingApiError) {
    return NextResponse.json(
      { error: error.message, ...(error.code ? { code: error.code } : {}) },
      { status: error.status },
    );
  }
  if (error instanceof StripeRequestError) {
    console.error("[billing] Stripe request failed:", error.status, error.message);
    return NextResponse.json({ error: "Stripe is unavailable. Try again shortly.", code: "stripe_error" }, { status: 502 });
  }
  throw error;
}
