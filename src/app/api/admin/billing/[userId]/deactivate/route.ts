import { NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/admin";
import { deactivateUser } from "@/modules/billing/admin";
import { billingErrorResponse } from "@/modules/billing/http";

type Params = { params: Promise<{ userId: string }> };

/** Spec 006, PAY-7: put the user on hold and unlink their Unipile account. */
export async function POST(request: Request, { params }: Params) {
  const { user: admin, response } = await requireAdminApi();
  if (!admin) {
    return response;
  }
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  try {
    const { userId } = await params;
    return NextResponse.json(await deactivateUser(admin.id, userId, body ?? {}));
  } catch (error) {
    return billingErrorResponse(error);
  }
}
