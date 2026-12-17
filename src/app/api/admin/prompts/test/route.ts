import { NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/admin";
import { fromUnknownError, jsonError } from "@/lib/http";
import { consumeRateLimit } from "@/lib/rateLimit";
import { testDraftForProspect, testDraftSchema, willJudge } from "@/modules/prompts/playground";

const TESTS_PER_MINUTE = 20;
const JUDGE_CALLS_PER_MINUTE = 30;

/**
 * Spec 004, PRM-6 and spec 007, JDG-7: write 1–5 drafts for a prospect with an
 * unsaved prompt, and judge connection requests. Writes nothing and never
 * calls LinkedIn.
 */
export async function POST(request: Request) {
  const { user, response } = await requireAdminApi();
  if (!user) {
    return response;
  }
  try {
    const body = await request.json().catch(() => ({}));
    const parsed = testDraftSchema.parse(body);
    // Each draft counts against the test-draft limit; one judge call per run.
    if (!consumeRateLimit(`prompt-test:${user.id}`, TESTS_PER_MINUTE, 60_000, parsed.count)) {
      return jsonError(
        `Limit of ${TESTS_PER_MINUTE} test drafts a minute reached (this run needs ${parsed.count}). Try again shortly.`,
        429,
      );
    }
    if (willJudge(parsed) && !consumeRateLimit(`prompt-judge:${user.id}`, JUDGE_CALLS_PER_MINUTE, 60_000)) {
      return jsonError(`Limit of ${JUDGE_CALLS_PER_MINUTE} judge calls a minute reached. Try again shortly.`, 429);
    }
    return NextResponse.json(await testDraftForProspect(parsed));
  } catch (error) {
    return fromUnknownError(error);
  }
}
