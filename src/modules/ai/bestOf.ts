import {
  DEFAULT_WEIGHTS,
  judgeConnectionNotes,
  MAX_JUDGE_BATCH,
  noteLength,
  pickBest,
  type GateId,
  type StructuredCompletion,
} from "@/modules/ai/judge";
import { DEFAULT_NOTE_LIMIT } from "@/modules/ai/noteLimit";
import type { DraftContext, GeneratedDraft, GenerateOptions } from "@/modules/ai/types";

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
  /** The note limit used, when it isn't the usual one (spec 011, FLA-3). */
  noteLimit?: number;
};

export type BestDraft = {
  draft: GeneratedDraft;
  /** null when only one draft was written on purpose (count 1, BO3-5). */
  judge: BestOfRecord | null;
};

function errorText(reason: unknown, fallback: string) {
  return reason instanceof Error ? reason.message : fallback;
}

type BestDraftDeps = {
  generate: (context: DraftContext, options: GenerateOptions) => Promise<GeneratedDraft>;
  complete: StructuredCompletion | null;
  count: number;
  /** The sender's note limit (spec 011, FLA-3). */
  noteLimit?: number;
};

export async function writeBestDraft(context: DraftContext, deps: BestDraftDeps): Promise<BestDraft> {
  const noteLimit = deps.noteLimit ?? DEFAULT_NOTE_LIMIT;
  const { lengths, ...first } = await writeRound(context, deps, noteLimit);
  // Models count characters poorly. A free account's limit is tight, so when
  // no draft fits, try once more. Paid accounts keep one round, as before.
  if (noteLimit === DEFAULT_NOTE_LIMIT || first.draft.demo || lengths.some((length) => length <= noteLimit)) {
    return first;
  }
  try {
    const second = await writeRound(context, deps, noteLimit, lengths);
    return { draft: second.draft, judge: joinRounds(first.judge, second.judge) };
  } catch {
    // The first round's draft is too long, but better than none.
    return first;
  }
}

/** One record with the drafts of both attempts; the second attempt's winner is kept. */
function joinRounds(first: BestOfRecord | null, second: BestOfRecord | null): BestOfRecord | null {
  return first && second
    ? {
        ...second,
        candidates: [...first.candidates, ...second.candidates],
        winnerIndex: first.candidates.length + second.winnerIndex,
        latencyMs: first.latencyMs + second.latencyMs,
      }
    : second;
}

/** Writes `count` drafts and picks the best. `lengths` are those of the drafts written. */
async function writeRound(
  context: DraftContext,
  deps: BestDraftDeps,
  noteLimit: number,
  tooLong: number[] = [],
): Promise<BestDraft & { lengths: number[] }> {
  const generate = () => deps.generate(context, { noteLimit, tooLong });
  const count = Math.min(MAX_JUDGE_BATCH, Math.max(1, Math.floor(deps.count)));
  if (count === 1) {
    const draft = await generate();
    return { draft, judge: null, lengths: [noteLength(draft.message)] };
  }

  const settled = await Promise.allSettled(Array.from({ length: count }, generate));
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
      noteLimit,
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
      ...(noteLimit === DEFAULT_NOTE_LIMIT ? {} : { noteLimit }),
    },
    lengths: written.map((item) => noteLength(item.draft.message)),
  };
}

type AuditEventLike = { action?: unknown; metadata?: unknown; createdAt?: unknown };

function isBestOfRecord(value: unknown): value is BestOfRecord {
  const record = value as BestOfRecord | null;
  return Boolean(
    record &&
      typeof record === "object" &&
      Array.isArray(record.candidates) &&
      typeof record.winnerIndex === "number" &&
      record.candidates[record.winnerIndex],
  );
}

/**
 * The judge record of a message's latest `generated` audit event (spec 008,
 * BO3-6), or null when it was drafted without the judge. Pure: the admin
 * list column and detail panel both use it.
 */
export function latestBestOf(events: AuditEventLike[] | null | undefined): BestOfRecord | null {
  const generated = (events ?? [])
    .filter((event) => event.action === "generated")
    .sort((a, b) => new Date(b.createdAt as string | Date).getTime() - new Date(a.createdAt as string | Date).getTime());
  const judge = (generated[0]?.metadata as { judge?: unknown } | null | undefined)?.judge;
  return isBestOfRecord(judge) ? judge : null;
}

/** "4.25 · best of 3", for the admin list (BO3-6). */
export function bestOfLabel(record: BestOfRecord | null): string {
  if (!record) {
    return "—";
  }
  const score = record.candidates[record.winnerIndex].score;
  const scored = score === null ? "not scored" : String(score);
  return `${scored} · best of ${record.candidates.length}${record.picked === "fallback" ? " (fallback)" : ""}`;
}
