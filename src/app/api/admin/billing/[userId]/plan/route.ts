import { NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/admin";
import { setPlanOverride } from "@/modules/billing/admin";
import { billingErrorResponse } from "@/modules/billing/http";

type Params = { params: Promise<{ userId: string }> };

/** Spec 010, PLN-10: `{ plan: "starter" | "growth" | null }` (null: follow Stripe), optional `note`. */
export async function POST(request: Request, { params }: Params) {
  const { user: admin, response } = await requireAdminApi();
  if (!admin) {
    return response;
  }
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  try {
    const { userId } = await params;
    return NextResponse.json(await setPlanOverride(admin.id, userId, body ?? {}));
  } catch (error) {
    return billingErrorResponse(error);
  }
}
