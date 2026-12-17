import { NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/admin";
import { fromUnknownError, jsonError } from "@/lib/http";
import { consumeRateLimit } from "@/lib/rateLimit";
import { judgeMessagesForProspect } from "@/modules/prompts/playground";

const JUDGE_CALLS_PER_MINUTE = 30;

/**
 * Spec 007, JDG-7 (Judge again): re-judge the drafts already shown for a
 * prospect, in one call. Writes nothing and never calls LinkedIn.
 */
export async function POST(request: Request) {
  const { user, response } = await requireAdminApi();
  if (!user) {
    return response;
  }
  if (!consumeRateLimit(`prompt-judge:${user.id}`, JUDGE_CALLS_PER_MINUTE, 60_000)) {
    return jsonError(`Limit of ${JUDGE_CALLS_PER_MINUTE} judge calls a minute reached. Try again shortly.`, 429);
  }
  try {
    const body = await request.json().catch(() => ({}));
    return NextResponse.json(await judgeMessagesForProspect(body));
  } catch (error) {
    return fromUnknownError(error);
  }
}
