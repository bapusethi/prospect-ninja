import { NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/admin";
import { fromUnknownError, jsonError } from "@/lib/http";
import { consumeRateLimit } from "@/lib/rateLimit";
import { testDraftForProspect } from "@/modules/prompts/playground";

const TESTS_PER_MINUTE = 20;

/**
 * Spec 004, PRM-6: generate a draft for a prospect with an unsaved prompt.
 * Writes nothing and never calls LinkedIn.
 */
export async function POST(request: Request) {
  const { user, response } = await requireAdminApi();
  if (!user) {
    return response;
  }
  if (!consumeRateLimit(`prompt-test:${user.id}`, TESTS_PER_MINUTE, 60_000)) {
    return jsonError(`Limit of ${TESTS_PER_MINUTE} test drafts a minute reached. Try again shortly.`, 429);
  }
  try {
    const body = await request.json().catch(() => ({}));
    return NextResponse.json(await testDraftForProspect(body));
  } catch (error) {
    return fromUnknownError(error);
  }
}
