import { NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/admin";
import { changeFreePeriodBulk } from "@/modules/billing/admin";
import { billingErrorResponse } from "@/modules/billing/http";

/**
 * Spec 006, PAY-8: the "Set free period end…" bulk action on /admin/user.
 * `{ userIds: string[], until: ISO } | { userIds, days: 7|14|30 }`, optional `note`.
 */
export async function POST(request: Request) {
  const { user: admin, response } = await requireAdminApi();
  if (!admin) {
    return response;
  }
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  try {
    return NextResponse.json(await changeFreePeriodBulk(admin.id, body ?? {}));
  } catch (error) {
    return billingErrorResponse(error);
  }
}
