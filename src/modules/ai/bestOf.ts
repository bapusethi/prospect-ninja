import {
  DEFAULT_WEIGHTS,
  judgeConnectionNotes,
  MAX_JUDGE_BATCH,
  pickBest,
  type GateId,
  type StructuredCompletion,
} from "@/modules/ai/judge";
import type { DraftContext, GeneratedDraft } from "@/modules/ai/types";

/**
 * Spec 008: write several drafts for one prospect, judge them in one call and
 * keep the best. Free of database and env imports: the caller passes in the
 * drafter, the judge call and the count, so it can be tested offline.
 */

/** What the `generated` audit event records about the pick (BO3-4). */
export type BestOfRecord = {
  candidates: Array<{
    body: string;
    score: number | null;
    gate: GateId | null;
    error?: string;
  }>;
  winnerIndex: number;
  picked: "score" | "fallback";
  error?: string;
  provider: string;
  model: string;
  latencyMs: number;
};

export type BestDraft = {
  draft: GeneratedDraft;
  /** null when only one draft was written on purpose (count 1, BO3-5). */
  judge: BestOfRecord | null;
};

function errorText(reason: unknown, fallback: string) {
  return reason instanceof Error ? reason.message : fallback;
}

export async function writeBestDraft(
  context: DraftContext,
  deps: {
    generate: (context: DraftContext) => Promise<GeneratedDraft>;
    complete: StructuredCompletion | null;
    count: number;
  },
): Promise<BestDraft> {
  const count = Math.min(MAX_JUDGE_BATCH, Math.max(1, Math.floor(deps.count)));
  if (count === 1) {
    return { draft: await deps.generate(context), judge: null };
  }

  const settled = await Promise.allSettled(Array.from({ length: count }, () => deps.generate(context)));
  const written = settled.flatMap((result, index) =>
    result.status === "fulfilled" ? [{ index, draft: result.value }] : [],
  );
  if (written.length === 0) {
    // Every draft call failed: fail as a single failed draft does today.
    throw (settled[0] as PromiseRejectedResult).reason;
  }

  const candidates: BestOfRecord["candidates"] = settled.map((result) =>
    result.status === "fulfilled"
      ? { body: result.value.message, score: null, gate: null }
      : { body: "", score: null, gate: null, error: errorText(result.reason, "Generation failed.") },
  );

  const started = Date.now();
  let judgeError: string | undefined;
  let meta = { provider: "none", model: "not called" };
  let winner = written[0];
  let picked: BestOfRecord["picked"] = "fallback";
  try {
    const results = await judgeConnectionNotes({
      context,
      messages: written.map((item) => item.draft.message),
      complete: deps.complete,
    });
    const pick = pickBest(results, DEFAULT_WEIGHTS);
    winner = written[pick.index];
    picked = pick.picked;
    results.forEach((result, position) => {
      const candidate = candidates[written[position].index];
      candidate.score = pick.scores[position];
      if (result.judgement) {
        candidate.gate = result.judgement.gate?.id ?? null;
        meta = { provider: result.judgement.provider, model: result.judgement.model };
      } else {
        candidate.error = result.judgeError;
        judgeError ??= result.judgeError;
      }
    });
  } catch (error) {
    // BO3-3: the judge never stops drafting; keep the first draft written.
    judgeError = errorText(error, "The judge call failed.");
  }

  return {
    draft: winner.draft,
    judge: {
      candidates,
      winnerIndex: winner.index,
      picked,
      ...(judgeError ? { error: judgeError } : {}),
      ...meta,
      latencyMs: Date.now() - started,
    },
  };
}
