import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/session";
import { billingErrorResponse } from "@/modules/billing/http";
import { switchTrialPlan } from "@/modules/billing/switchPlan";

/** Spec 010, PLN-4: `{ plan }` switches plan during the free period. On hold it answers its own 409. */
export async function POST(request: Request) {
  const { user, response } = await getApiUser({ allowOnHold: true });
  if (!user) {
    return response;
  }
  const body = (await request.json().catch(() => null)) as { plan?: unknown } | null;
  try {
    return NextResponse.json(await switchTrialPlan(user.id, body?.plan));
  } catch (error) {
    return billingErrorResponse(error);
  }
}
