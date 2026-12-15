import { NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/admin";
import { getAdminBillingPanel } from "@/modules/billing/admin";
import { billingErrorResponse } from "@/modules/billing/http";

type Params = { params: Promise<{ userId: string }> };

/** Spec 006, PAY-8: the Billing panel on /admin/user/{id}. Non-admins get 404. */
export async function GET(_: Request, { params }: Params) {
  const { response } = await requireAdminApi();
  if (response) {
    return response;
  }
  try {
    const { userId } = await params;
    return NextResponse.json(await getAdminBillingPanel(userId));
  } catch (error) {
    return billingErrorResponse(error);
  }
}
