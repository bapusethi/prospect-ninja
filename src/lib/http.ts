import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { BillingRequiredError, BILLING_REQUIRED_MESSAGE } from "@/modules/billing/state";
import { DailyApprovalLimitError } from "@/modules/limits/approvals";

export function jsonError(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

/** Spec 006, PAY-6: the UI turns this code into the hold screen. */
export function billingRequiredResponse() {
  return NextResponse.json(
    { error: BILLING_REQUIRED_MESSAGE, code: "billing_required" },
    { status: 402 },
  );
}

export function fromUnknownError(error: unknown) {
  if (error instanceof BillingRequiredError) {
    return billingRequiredResponse();
  }
  if (error instanceof DailyApprovalLimitError) {
    return NextResponse.json(
      { error: error.message, code: error.code, ...error.usage },
      { status: 429 },
    );
  }
  if (error instanceof ZodError) {
    return jsonError(error.issues.map((issue) => issue.message).join(" "), 400);
  }
  if (error instanceof Error) {
    return jsonError(error.message, 400);
  }
  return jsonError("Unexpected error.", 500);
}
