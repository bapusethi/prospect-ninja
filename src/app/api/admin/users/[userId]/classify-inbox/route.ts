import { NextResponse } from "next/server";
import { requestInboxClassifyAll } from "@/inngest/client";
import { requireAdminApi } from "@/lib/admin";
import { fromUnknownError, jsonError } from "@/lib/http";
import { getInboxTagStatus } from "@/modules/inbox/classification";

type Params = { params: Promise<{ userId: string }> };

/** Spec 012, CLS-8: how many of the user's campaign threads still need the AI's tags. */
export async function GET(_request: Request, { params }: Params) {
  const { user: admin, response } = await requireAdminApi();
  if (!admin) {
    return response;
  }
  try {
    const status = await getInboxTagStatus((await params).userId);
    return status ? NextResponse.json(status) : jsonError("User not found.", 404);
  } catch (error) {
    return fromUnknownError(error);
  }
}

/** Spec 012, CLS-8: tags them all in the background. */
export async function POST(_request: Request, { params }: Params) {
  const { user: admin, response } = await requireAdminApi();
  if (!admin) {
    return response;
  }
  try {
    const { userId } = await params;
    const status = await getInboxTagStatus(userId);
    if (!status) {
      return jsonError("User not found.", 404);
    }
    if (status.disabledReason) {
      return jsonError(status.disabledReason, 409);
    }
    if (!(await requestInboxClassifyAll(userId))) {
      return jsonError("Could not start tagging: the background job service can't be reached.", 503);
    }
    return NextResponse.json({ queued: status.remaining }, { status: 202 });
  } catch (error) {
    return fromUnknownError(error);
  }
}
