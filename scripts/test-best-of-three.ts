/**
 * Spec 008: best of three (BO3-1 to BO3-5).
 *
 * Offline: the drafter and the judge's LLM call are stubs, so this checks the
 * number of calls, the pick, the fallbacks and what the audit event records.
 */
import { bestOfLabel, latestBestOf, writeBestDraft } from "../src/modules/ai/bestOf";
import { pickBest, type StructuredCompletion } from "../src/modules/ai/judge";
import type { DraftContext, GeneratedDraft } from "../src/modules/ai/types";

function check(condition: unknown, label: string): asserts condition {
  if (!condition) {
    throw new Error(`FAILED: ${label}`);
  }
  console.log(`  ok  ${label}`);
}

const context: DraftContext = {
  firstName: "Priya",
  lastName: "Rao",
  prospectName: "Priya Rao",
  jobTitle: "Founder",
  headline: "Founder at Ledgerly | Bookkeeping automation for dental clinics",
  companyName: "Ledgerly",
  campaignName: "Founder pilots",
  recentPosts: [{ date: "2026-12-01", text: "We just launched Ledgerly's claims reconciliation for dental clinics.", isRepost: false }],
  icpTitles: ["Founder"],
  icpIndustries: ["Software"],
  icpLocations: [],
  productService: "A LinkedIn tool for finding and messaging buyers.",
};

/** 291 characters: full length points (C5 = 1). */
const GOOD =
  "Hi Priya, congrats on launching claims reconciliation for dental clinics! I can picture front desks finally closing the month without spreadsheets. I'm building a tool for finding and messaging dental clinic owners on LinkedIn. I'm looking for a few founders to pilot it. Would you be up for it?";
const TOO_LONG = `${GOOD} Thanks a lot!`;

type Drafter = { calls: number; generate: (context: DraftContext) => Promise<GeneratedDraft> };

/** Returns the given messages in order; an Error in the list makes that call fail. */
function drafter(messages: Array<string | Error>): Drafter {
  const state: Drafter = {
    calls: 0,
    generate: async () => {
      const next = messages[state.calls];
      state.calls += 1;
      if (next instanceof Error) {
        throw next;
      }
      return {
        message: next,
        personalizationReason: "stub",
        personalizationEvidence: [],
        confidence: 0.8,
        provider: "stub",
        model: "stub-writer",
        demo: false,
        promptVersion: null,
        systemPrompt: "stub",
      } as unknown as GeneratedDraft;
    },
  };
  return state;
}

type Values = { c1: number; c2: number; c3: number; c4: number };
type Judge = { calls: number; sent: string[]; complete: StructuredCompletion };

/** Rates each draft id with the given C1–C4 values; ids left out of `values` are left out of the answer. */
function judge(values: Record<string, Values>, fail?: Error): Judge {
  const state: Judge = {
    calls: 0,
    sent: [],
    complete: async (request) => {
      state.calls += 1;
      const prompt = JSON.parse(request.prompt) as { drafts: Array<{ id: string; message: string }> };
      state.sent = prompt.drafts.map((draft) => draft.id);
      if (fail) {
        throw fail;
      }
      const rated = (value: number, message: string) => ({ value, quote: value > 0 ? message.slice(0, 20) : "", reason: "stub" });
      return {
        provider: "stub",
        model: "stub-judge",
        output: {
          drafts: prompt.drafts
            .filter((draft) => values[draft.id])
            .map((draft) => {
              const v = values[draft.id];
              return {
                id: draft.id,
                c1: rated(v.c1, draft.message),
                c2: rated(v.c2, draft.message),
                c3: rated(v.c3, draft.message),
                c4: rated(v.c4, draft.message),
                features: [],
                fabrication: { value: 0, claim: "", reason: "stub" },
                aiPhrases: [],
              };
            }),
        },
      };
    },
  };
  return state;
}

const v = (c1: number, c2: number, c3: number, c4: number): Values => ({ c1, c2, c3, c4 });

async function main() {
  console.log("BO3-1, BO3-2: three drafts, one judge call, highest score wins");
  {
    const writer = drafter([`${GOOD}`, `${GOOD} `, ` ${GOOD}`]);
    const stub = judge({ d1: v(0.5, 0.5, 0.5, 0), d2: v(1, 1, 1, 0), d3: v(1, 1, 0.75, 0) });
    const result = await writeBestDraft(context, { generate: writer.generate, complete: stub.complete, count: 3 });
    check(writer.calls === 3, "3 draft calls");
    check(stub.calls === 1, "1 judge call");
    check(result.judge?.candidates.map((c) => c.score).join() === "2.5,4,3.75", "scores 2.5, 4, 3.75 recorded");
    check(result.judge?.winnerIndex === 1 && result.judge.picked === "score", "the 4.0 draft wins");
    check(result.draft.message === `${GOOD} `, "the winner's draft is returned");
    check(result.judge?.provider === "stub" && result.judge.model === "stub-judge", "judge provider and model recorded");
  }

  console.log("BO3-2: ties");
  {
    const writer = drafter([GOOD, GOOD, GOOD]);
    const stub = judge({ d1: v(0.5, 1, 1, 1), d2: v(1, 0.5, 1, 1), d3: v(1, 0.5, 1, 1) });
    const result = await writeBestDraft(context, { generate: writer.generate, complete: stub.complete, count: 3 });
    check(result.judge?.winnerIndex === 1, "equal totals: higher C1 wins, then the earlier draft");
  }

  console.log("BO3-2: gated drafts never beat an ungated one");
  {
    const writer = drafter([TOO_LONG, GOOD, GOOD]);
    const stub = judge({ d2: v(0, 0, 0, 0), d3: v(0.25, 0, 0, 0) });
    const result = await writeBestDraft(context, { generate: writer.generate, complete: stub.complete, count: 3 });
    check(stub.sent.join() === "d2,d3", "the gated draft is not sent to the judge");
    check(result.judge?.candidates[0].gate === "G1", "the 305-character draft is gated G1");
    check(result.judge?.winnerIndex === 2, "a low-scoring ungated draft wins over the gated one");
  }
  {
    const writer = drafter([TOO_LONG, `${TOO_LONG}!`, `${TOO_LONG}?`]);
    const stub = judge({});
    const result = await writeBestDraft(context, { generate: writer.generate, complete: stub.complete, count: 3 });
    check(stub.calls === 0, "every draft gated: no judge call");
    check(result.judge?.winnerIndex === 0 && result.judge.picked === "fallback", "every draft gated: the first is kept");
  }

  console.log("BO3-3: the judge never stops drafting");
  {
    const writer = drafter([GOOD, `${GOOD} `, ` ${GOOD}`]);
    const stub = judge({}, new Error("judge is down"));
    const result = await writeBestDraft(context, { generate: writer.generate, complete: stub.complete, count: 3 });
    check(result.draft.message === GOOD, "judge throws: the first draft is kept");
    check(result.judge?.picked === "fallback" && result.judge.error === "judge is down", "the judge's error is recorded");
  }
  {
    const writer = drafter([TOO_LONG, GOOD, ` ${GOOD}`]);
    const stub = judge({}, new Error("judge is down"));
    const result = await writeBestDraft(context, { generate: writer.generate, complete: stub.complete, count: 3 });
    check(result.judge?.winnerIndex === 1, "judge throws: the first ungated draft is kept, not a gated one");
  }
  {
    const writer = drafter([GOOD, `${GOOD} `, ` ${GOOD}`]);
    const stub = judge({ d3: v(0, 0, 0, 0) });
    const result = await writeBestDraft(context, { generate: writer.generate, complete: stub.complete, count: 3 });
    check(result.judge?.winnerIndex === 2, "a scored draft beats unscored ones, even with a low score");
    check(result.judge?.candidates[0].error?.startsWith("Not scored") === true, "unscored drafts record why");
  }
  {
    const writer = drafter([GOOD, new Error("rate limited"), ` ${GOOD}`]);
    const stub = judge({ d1: v(0.5, 0, 0, 0), d2: v(1, 1, 1, 1) });
    const result = await writeBestDraft(context, { generate: writer.generate, complete: stub.complete, count: 3 });
    check(stub.sent.join() === "d1,d2", "1 of 3 draft calls fails: the other 2 are judged");
    check(result.judge?.winnerIndex === 2 && result.draft.message === ` ${GOOD}`, "the better of the 2 is kept");
    check(result.judge?.candidates[1].error === "rate limited", "the failed draft call is recorded");
  }
  {
    const writer = drafter([new Error("down 1"), new Error("down 2"), new Error("down 3")]);
    const stub = judge({});
    let failed: unknown = null;
    try {
      await writeBestDraft(context, { generate: writer.generate, complete: stub.complete, count: 3 });
    } catch (error) {
      failed = error;
    }
    check(failed instanceof Error && failed.message === "down 1", "every draft call fails: generation fails as today");
    check(stub.calls === 0, "every draft call fails: no judge call");
  }

  console.log("BO3-3: demo mode uses the code checks");
  {
    const short = "Hi Priya, congrats on the launch. Would you be up for a pilot?";
    const writer = drafter([short, GOOD, TOO_LONG]);
    const result = await writeBestDraft(context, { generate: writer.generate, complete: null, count: 3 });
    check(result.judge?.winnerIndex === 1 && result.judge.picked === "score", "the draft with full length points wins");
    check(result.judge?.model === "code checks only", "recorded as code checks only");
  }

  console.log("BO3-5: one candidate is today's drafting");
  {
    const writer = drafter([GOOD]);
    const stub = judge({ d1: v(1, 1, 1, 1) });
    const result = await writeBestDraft(context, { generate: writer.generate, complete: stub.complete, count: 1 });
    check(writer.calls === 1 && stub.calls === 0, "1 draft call, no judge call");
    check(result.judge === null, "no judge record");
  }
  {
    const writer = drafter([GOOD, GOOD, GOOD, GOOD, GOOD, GOOD]);
    const stub = judge({});
    await writeBestDraft(context, { generate: writer.generate, complete: stub.complete, count: 9 });
    check(writer.calls === 5, "the count is capped at 5 (MAX_JUDGE_BATCH)");
  }

  console.log("pickBest");
  {
    let threw = false;
    try {
      pickBest([]);
    } catch {
      threw = true;
    }
    check(threw, "an empty batch throws");
  }

  console.log("BO3-6: reading the record back for the admin");
  {
    const writer = drafter([GOOD, `${GOOD} `, ` ${GOOD}`]);
    const stub = judge({ d1: v(0.5, 0.5, 0.5, 0), d2: v(1, 1, 1, 1), d3: v(1, 1, 0.75, 0) });
    const { judge: record } = await writeBestDraft(context, { generate: writer.generate, complete: stub.complete, count: 3 });
    const older = { action: "generated", createdAt: new Date("2026-12-01"), metadata: { judge: { ...record, winnerIndex: 0 } } };
    const latest = { action: "generated", createdAt: new Date("2026-12-02"), metadata: { judge: record } };
    const edited = { action: "edited", createdAt: new Date("2026-12-03"), metadata: null };
    check(bestOfLabel(latestBestOf([older, latest, edited])) === "5 · best of 3", "the latest generated event's winner is shown");
    check(bestOfLabel(latestBestOf([{ action: "generated", createdAt: new Date(), metadata: { model: "x" } }])) === "—", "no judge record: —");
    check(bestOfLabel(latestBestOf([])) === "—", "no events: —");
    check(bestOfLabel({ ...record!, picked: "fallback" }).endsWith("(fallback)"), "fallback is labelled");
  }

  console.log("\nAll best-of-three checks passed.");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
