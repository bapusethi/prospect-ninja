/** Spec 007: the connection-note judge. Offline: the LLM call is a stub. */
import { describe, expect, it } from "vitest";
import {
  checkGate,
  DEFAULT_WEIGHTS,
  judgeConnectionNotes,
  lengthValue,
  scoreJudgement,
  scoreRange,
  type StructuredCompletion,
} from "@/modules/ai/judge";
import type { DraftContext } from "@/modules/ai/types";

const context: DraftContext = {
  firstName: "Priya",
  lastName: "Rao",
  prospectName: "Priya Rao",
  jobTitle: "Founder",
  companyName: "Ledgerly",
  campaignName: "Founder pilots",
  recentPosts: [{ date: "2026-12-01", text: "We just launched Ledgerly's claims reconciliation for dental clinics.", isRepost: false }],
  icpTitles: ["Founder"],
  icpIndustries: ["Software"],
  icpLocations: [],
  productService: "A LinkedIn tool for finding and messaging buyers.",
  messageType: "connection_request",
};

const GOOD =
  "Hi Priya, congrats on launching claims reconciliation for dental clinics! I can picture front desks finally closing the month without spreadsheets. I'm building a tool for finding and messaging dental clinic owners on LinkedIn. I'm looking for a few founders to pilot it. Would you be up for it?";

const padTo = (text: string, length: number) => text.padEnd(length, " ok").slice(0, length);

/** A judge that gives every draft full marks, quoting text from the draft. */
function fullMarksJudge() {
  const state = {
    calls: 0,
    sentIds: [] as string[],
    complete: (async (request) => {
      state.calls += 1;
      const { drafts } = JSON.parse(request.prompt) as { drafts: Array<{ id: string; message: string }> };
      state.sentIds = drafts.map((draft) => draft.id);
      const rated = (quote: string) => ({ value: 1, quote, reason: "stub" });
      return {
        provider: "stub",
        model: "stub-1",
        output: {
          drafts: drafts.map((draft) => ({
            id: draft.id,
            c1: rated("claims reconciliation for dental clinics"),
            c2: rated("I can picture front desks"),
            c3: rated("dental clinic owners"),
            c4: rated("Would you be up for it?"),
            features: [],
            fabrication: { value: 0, claim: "", reason: "stub" },
            aiPhrases: [],
          })),
        },
      };
    }) as StructuredCompletion,
  };
  return state;
}

describe("hard gates", () => {
  it("gates notes that are too long, empty or have placeholders", () => {
    expect(checkGate(padTo(GOOD, 301))?.id).toBe("G1");
    expect(checkGate(padTo(GOOD, 300))).toBeNull();
    expect(checkGate("   ")?.id).toBe("G2");
    expect(checkGate("Hi {firstName}, quick one")?.id).toBe("G4");
  });
});

describe("scoring", () => {
  it("scores length in bands", () => {
    expect(lengthValue(295)).toBe(1);
    expect(lengthValue(300)).toBe(0.75);
    expect(lengthValue(250)).toBe(0.5);
    expect(lengthValue(100)).toBe(0.25);
  });

  it("runs from -4 to +5 with default weights", () => {
    expect(scoreRange(DEFAULT_WEIGHTS)).toEqual({ min: -4, max: 5 });
  });
});

describe("judgeConnectionNotes", () => {
  it("judges a batch in one call and gives a full-marks note +5", async () => {
    const stub = fullMarksJudge();

    const results = await judgeConnectionNotes({ context, messages: [GOOD, GOOD, GOOD], complete: stub.complete });

    expect(stub.calls).toBe(1);
    expect(results).toHaveLength(3);
    for (const result of results) {
      expect(scoreJudgement(result.judgement!, DEFAULT_WEIGHTS).total).toBe(5);
    }
  });

  it("leaves gated notes out of the call and scores them the minimum", async () => {
    const stub = fullMarksJudge();

    const results = await judgeConnectionNotes({ context, messages: [GOOD, padTo(GOOD, 310), GOOD], complete: stub.complete });

    expect(stub.sentIds).toEqual(["d1", "d3"]);
    expect(results[1].judgement?.gate?.id).toBe("G1");
    expect(scoreJudgement(results[1].judgement!, DEFAULT_WEIGHTS).total).toBe(-4);
  });

  it("makes no call when every note is gated", async () => {
    const stub = fullMarksJudge();

    await judgeConnectionNotes({ context, messages: [padTo(GOOD, 320), ""], complete: stub.complete });

    expect(stub.calls).toBe(0);
  });
});
