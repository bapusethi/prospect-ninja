/** Spec 008: best of three. Offline: the drafter and the judge are stubs. */
import { describe, expect, it } from "vitest";
import { writeBestDraft } from "@/modules/ai/bestOf";
import type { StructuredCompletion } from "@/modules/ai/judge";
import type { DraftContext, GeneratedDraft } from "@/modules/ai/types";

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

/** 291 characters: full length points. */
const GOOD =
  "Hi Priya, congrats on launching claims reconciliation for dental clinics! I can picture front desks finally closing the month without spreadsheets. I'm building a tool for finding and messaging dental clinic owners on LinkedIn. I'm looking for a few founders to pilot it. Would you be up for it?";
const TOO_LONG = `${GOOD} Thanks a lot!`;

/** Returns the given messages in order; an Error makes that call fail. */
function drafter(messages: Array<string | Error>) {
  const state = {
    calls: 0,
    generate: async (): Promise<GeneratedDraft> => {
      const next = messages[state.calls];
      state.calls += 1;
      if (next instanceof Error) {
        throw next;
      }
      return { message: next, provider: "stub", model: "stub-writer", demo: false } as unknown as GeneratedDraft;
    },
  };
  return state;
}

type Values = [c1: number, c2: number, c3: number, c4: number];

/** Rates each draft id with the given C1–C4 values; `fail` makes the call throw. */
function judge(values: Record<string, Values>, fail?: Error) {
  const state = {
    calls: 0,
    complete: (async (request) => {
      state.calls += 1;
      if (fail) {
        throw fail;
      }
      const { drafts } = JSON.parse(request.prompt) as { drafts: Array<{ id: string; message: string }> };
      const rated = (value: number, message: string) => ({ value, quote: value > 0 ? message.slice(0, 20) : "", reason: "stub" });
      return {
        provider: "stub",
        model: "stub-judge",
        output: {
          drafts: drafts
            .filter((draft) => values[draft.id])
            .map((draft) => {
              const [c1, c2, c3, c4] = values[draft.id];
              return {
                id: draft.id,
                c1: rated(c1, draft.message),
                c2: rated(c2, draft.message),
                c3: rated(c3, draft.message),
                c4: rated(c4, draft.message),
                features: [],
                fabrication: { value: 0, claim: "", reason: "stub" },
                aiPhrases: [],
              };
            }),
        },
      };
    }) as StructuredCompletion,
  };
  return state;
}

describe("best of three", () => {
  it("writes 3 drafts, makes 1 judge call and keeps the highest score", async () => {
    const writer = drafter([GOOD, `${GOOD} `, ` ${GOOD}`]);
    const stub = judge({ d1: [0.5, 0.5, 0.5, 0], d2: [1, 1, 1, 0], d3: [1, 1, 0.75, 0] });

    const result = await writeBestDraft(context, { generate: writer.generate, complete: stub.complete, count: 3 });

    expect(writer.calls).toBe(3);
    expect(stub.calls).toBe(1);
    expect(result.judge?.candidates.map((c) => c.score)).toEqual([2.5, 4, 3.75]);
    expect(result.judge?.winnerIndex).toBe(1);
    expect(result.draft.message).toBe(`${GOOD} `);
  });

  it("never keeps a draft over 300 characters when another passes", async () => {
    const writer = drafter([TOO_LONG, GOOD, GOOD]);
    const stub = judge({ d2: [0, 0, 0, 0], d3: [0.25, 0, 0, 0] });

    const result = await writeBestDraft(context, { generate: writer.generate, complete: stub.complete, count: 3 });

    expect(result.judge?.candidates[0].gate).toBe("G1");
    expect(result.judge?.winnerIndex).toBe(2);
  });

  it("still stores a draft when the judge fails", async () => {
    const writer = drafter([GOOD, `${GOOD} `, ` ${GOOD}`]);
    const stub = judge({}, new Error("judge is down"));

    const result = await writeBestDraft(context, { generate: writer.generate, complete: stub.complete, count: 3 });

    expect(result.draft.message).toBe(GOOD);
    expect(result.judge?.picked).toBe("fallback");
    expect(result.judge?.error).toBe("judge is down");
  });

  it("uses only the code checks in demo mode (no judge call)", async () => {
    const short = "Hi Priya, congrats on the launch. Would you be up for a pilot?";
    const writer = drafter([short, GOOD, TOO_LONG]);

    const result = await writeBestDraft(context, { generate: writer.generate, complete: null, count: 3 });

    expect(result.judge?.winnerIndex).toBe(1);
    expect(result.judge?.model).toBe("code checks only");
  });

  it("with a count of 1, writes one draft and skips the judge", async () => {
    const writer = drafter([GOOD]);
    const stub = judge({ d1: [1, 1, 1, 1] });

    const result = await writeBestDraft(context, { generate: writer.generate, complete: stub.complete, count: 1 });

    expect(writer.calls).toBe(1);
    expect(stub.calls).toBe(0);
    expect(result.judge).toBeNull();
  });
});
