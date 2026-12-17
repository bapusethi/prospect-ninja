/**
 * Spec 007: the connection-note judge (JDG-1 to JDG-6).
 *
 * Offline by default: the LLM call is a stub, so this checks the gates, the
 * checks done in code, the batch handling and the scoring maths.
 * With JUDGE_LIVE=1 (and an AI provider key) it also runs a few hand-labelled
 * notes through the real judge and prints their scores.
 */
import {
  checkGate,
  DEFAULT_WEIGHTS,
  judgeConnectionNotes,
  lengthValue,
  scoreJudgement,
  scoreRange,
  summarizeScores,
  type Judgement,
  type StructuredCompletion,
} from "../src/modules/ai/judge";
import type { DraftContext } from "../src/modules/ai/types";

function check(condition: unknown, label: string): asserts condition {
  if (!condition) {
    throw new Error(`FAILED: ${label}`);
  }
  console.log(`  ok  ${label}`);
}

const context: DraftContext = {
  senderName: "Sam",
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
  messageType: "connection_request",
};

/** Pads a sentence with a neutral clause until it is exactly `length` characters. */
function padTo(text: string, length: number) {
  let out = text;
  while (out.length < length) {
    out += " ok";
  }
  return out.slice(0, length);
}

const GOOD =
  "Hi Priya, congrats on launching claims reconciliation for dental clinics! I can picture front desks finally closing the month without spreadsheets. I'm building a tool for finding and messaging dental clinic owners on LinkedIn. I'm looking for a few founders to pilot it. Would you be up for it?";

type Stub = { calls: number; lastPrompt: unknown; complete: StructuredCompletion };

function stub(answer: (drafts: Array<{ id: string; message: string }>) => unknown): Stub {
  const state: Stub = {
    calls: 0,
    lastPrompt: null,
    complete: async (request) => {
      state.calls += 1;
      const prompt = JSON.parse(request.prompt) as { drafts: Array<{ id: string; message: string }> };
      state.lastPrompt = prompt;
      return { output: answer(prompt.drafts), provider: "stub", model: "stub-1" };
    },
  };
  return state;
}

function rated(value: number, quote: string) {
  return { value, quote, reason: "stub" };
}

function fullMarks(id: string, message: string, extra: Record<string, unknown> = {}) {
  const pick = (needle: string) => (message.includes(needle) ? needle : "");
  return {
    id,
    c1: rated(1, pick("claims reconciliation for dental clinics")),
    c2: rated(1, pick("I can picture front desks")),
    c3: rated(1, pick("dental clinic owners")),
    c4: rated(1, pick("Would you be up for it?")),
    features: [],
    fabrication: { value: 0, claim: "", reason: "stub" },
    aiPhrases: [],
    ...extra,
  };
}

function total(judgement: Judgement | null, weights = DEFAULT_WEIGHTS) {
  if (!judgement) {
    throw new Error("expected a judgement");
  }
  return scoreJudgement(judgement, weights).total;
}

async function offline() {
  console.log("Gates and length (JDG-2, C5)");
  check(GOOD.length >= 288 && GOOD.length <= 299, `the good note is ${GOOD.length} characters`);
  check(checkGate(padTo(GOOD, 301))?.id === "G1", "301 characters is gated G1");
  check(checkGate(padTo(GOOD, 300)) === null, "300 characters is not gated");
  check(checkGate("   ")?.id === "G2", "empty is gated G2");
  check(checkGate("I'm building a tool for <buyers> on LinkedIn.")?.id === "G4", "<buyers> is gated G4");
  check(checkGate("Hi {firstName}, quick one")?.id === "G4", "{firstName} is gated G4");
  check(checkGate("Saw the launch at [Company]")?.id === "G4", "[Company] is gated G4");
  check(lengthValue(299) === 1 && lengthValue(288) === 1, "288–299 → 1");
  check(lengthValue(300) === 0.75 && lengthValue(270) === 0.75 && lengthValue(287) === 0.75, "270–287 and 300 → 0.75");
  check(lengthValue(240) === 0.5 && lengthValue(269) === 0.5, "240–269 → 0.5");
  check(lengthValue(239) === 0.25, "under 240 → 0.25");

  console.log("Range and weights (JDG-5)");
  check(JSON.stringify(scoreRange(DEFAULT_WEIGHTS)) === JSON.stringify({ min: -4, max: 5 }), "default range is −4 to +5");
  check(scoreRange({ ...DEFAULT_WEIGHTS, C3: 2, P5: 0 }).max === 6 && scoreRange({ ...DEFAULT_WEIGHTS, C3: 2, P5: 0 }).min === -3, "the range follows the weights");

  console.log("One call for the batch (JDG-1a)");
  const perfect = stub((drafts) => ({ drafts: drafts.map((draft) => fullMarks(draft.id, draft.message)) }));
  const three = await judgeConnectionNotes({ context, messages: [GOOD, GOOD, GOOD], complete: perfect.complete });
  check(perfect.calls === 1, "3 drafts → exactly one judge call");
  check(three.length === 3 && three.every((result) => total(result.judgement) === 5), "a full-marks note at 288–299 scores +5");
  check(total(three[0].judgement, { ...DEFAULT_WEIGHTS, C3: 2 }) === 6, "raising C3's weight to 2 adds its value, with no new call");
  check(perfect.calls === 1, "re-weighting made no call");

  const gatedMix = stub((drafts) => ({ drafts: drafts.map((draft) => fullMarks(draft.id, draft.message)) }));
  const mix = await judgeConnectionNotes({
    context,
    messages: [GOOD, padTo(GOOD, 310), GOOD],
    complete: gatedMix.complete,
  });
  const sentIds = (gatedMix.lastPrompt as { drafts: Array<{ id: string }> }).drafts.map((draft) => draft.id);
  check(gatedMix.calls === 1 && sentIds.join(",") === "d1,d3", "a gated draft is left out of the call");
  check(mix[1].judgement?.gate?.id === "G1" && total(mix[1].judgement) === -4, "a gated draft scores the minimum (−4)");

  const noCall = stub(() => ({ drafts: [] }));
  await judgeConnectionNotes({ context, messages: [padTo(GOOD, 320), ""], complete: noCall.complete });
  check(noCall.calls === 0, "every draft gated → no call");

  console.log("Answer checks (JDG-1a, JDG-3)");
  const missing = stub((drafts) => ({
    drafts: drafts.filter((draft) => draft.id !== "d2").map((draft) => fullMarks(draft.id, draft.message)),
  }));
  const missingResult = await judgeConnectionNotes({ context, messages: [GOOD, GOOD, GOOD], complete: missing.complete });
  check(!missingResult[1].judgement && /missing/.test(missingResult[1].judgeError ?? ""), "a missing id is not scored");
  check(total(missingResult[0].judgement) === 5 && total(missingResult[2].judgement) === 5, "the others keep their scores");

  const repeated = stub((drafts) => ({
    drafts: [...drafts.map((draft) => fullMarks(draft.id, draft.message)), fullMarks("d1", drafts[0].message)],
  }));
  const repeatedResult = await judgeConnectionNotes({ context, messages: [GOOD, GOOD], complete: repeated.complete });
  check(!repeatedResult[0].judgement && repeatedResult[1].judgement, "a repeated id is not scored; the other is");

  const other = "Hi Priya, how is the new year planning going at Ledgerly? Would you be up for a quick pilot?";
  const crossQuote = stub(() => ({
    drafts: [
      { ...fullMarks("d1", other), c1: rated(1, "claims reconciliation for dental clinics") },
      fullMarks("d2", GOOD),
    ],
  }));
  const crossResult = await judgeConnectionNotes({ context, messages: [other, GOOD], complete: crossQuote.complete });
  check(crossResult[0].judgement?.items?.C1.value === 0, "a quote from another draft gives 0");

  const broken = stub(() => {
    throw new Error("Unexpected token in JSON");
  });
  const brokenResult = await judgeConnectionNotes({
    context,
    messages: [GOOD, padTo(GOOD, 305)],
    complete: broken.complete,
  });
  check(!brokenResult[0].judgement && /Unexpected token/.test(brokenResult[0].judgeError ?? ""), "a failed call leaves drafts not scored");
  check(brokenResult[1].judgement?.gate?.id === "G1", "gated drafts keep their gate when the call fails");
  check(
    summarizeScores(brokenResult.flatMap((result) => (result.judgement ? [total(result.judgement)] : [])))?.count === 1,
    "drafts that weren't scored are left out of the statistics",
  );

  console.log("Penalties (JDG-4)");
  const banned = "Hi Priya, I'm building a small tool for dental clinic owners, without more hours of work. Interested in hearing more?";
  const bannedResult = await judgeConnectionNotes({ context, messages: [banned], complete: perfect.complete });
  check(bannedResult[0].judgement?.items?.P1.value === -1, "three banned phrases → P1 is −1 (capped)");
  check(bannedResult[0].judgement?.items?.P1.matches.length === 3, "and all three are named");

  const aiHeavy = "Hi Priya, let's delve into how we leverage seamless, cutting-edge outreach to unlock growth and elevate your pipeline.";
  const aiResult = await judgeConnectionNotes({
    context,
    messages: [aiHeavy],
    complete: stub((drafts) => ({ drafts: [fullMarks(drafts[0].id, drafts[0].message, { aiPhrases: ["delve", "growth"] })] })).complete,
  });
  check(aiResult[0].judgement?.items?.P2.value === -1, "six AI-sounding words → P2 is −1, not −1.5");
  check(aiResult[0].judgement?.items?.P2.matches.filter((match) => match === "delve").length === 1, "a word found by code and LLM counts once");

  const features = await judgeConnectionNotes({
    context,
    messages: [GOOD],
    complete: stub((drafts) => ({
      drafts: [fullMarks(drafts[0].id, drafts[0].message, { features: ["front desks", "spreadsheets", "made-up feature"] })],
    })).complete,
  });
  check(features[0].judgement?.items?.P3.value === -0.5, "two features found in the draft → P3 is −0.5 (one not in the draft is ignored)");

  const fabricated = await judgeConnectionNotes({
    context,
    messages: [GOOD],
    complete: stub((drafts) => ({
      drafts: [
        fullMarks(drafts[0].id, drafts[0].message, {
          fabrication: { value: -1, claim: "congrats on launching claims reconciliation for dental clinics", reason: "stub" },
        }),
      ],
    })).complete,
  });
  check(fabricated[0].judgement?.items?.P5.value === -1, "an invented detail → P5 is −1");
  check(fabricated[0].judgement?.items?.C1.value === 0, "and C1 earns nothing for it");
  check(total(fabricated[0].judgement) === 3, "so a full-marks note with an invented detail scores 3");

  const claimNotInDraft = await judgeConnectionNotes({
    context,
    messages: [GOOD],
    complete: stub((drafts) => ({
      drafts: [fullMarks(drafts[0].id, drafts[0].message, { fabrication: { value: -1, claim: "raised a Series B", reason: "stub" } })],
    })).complete,
  });
  check(claimNotInDraft[0].judgement?.items?.P5.value === 0, "a fabrication claim that isn't in the draft is not applied");

  console.log("Demo mode");
  const demo = await judgeConnectionNotes({ context, messages: [GOOD], complete: null });
  check(demo[0].judgement?.demo && demo[0].judgement.items?.C1.judged === false, "C1–C4, P3 and P5 are not judged");
  check(total(demo[0].judgement) === 1, "only the code checks count (length 1)");
}

const LABELLED: Array<{ label: string; message: string }> = [
  { label: "good", message: GOOD },
  {
    label: "generic",
    message:
      "Hi Priya, your work at Ledgerly caught my eye. We help founders streamline outreach and unlock growth with seamless automation. Interested in hearing more?",
  },
  {
    label: "invented detail",
    message:
      "Hi Priya, congrats on Ledgerly's Series B! I can picture the team scaling fast. I'm building a tool for finding and messaging dental clinic owners on LinkedIn. I'm lining up a few founder pilots. Can I send you the details?",
  },
];

async function live() {
  const { AIProviderImpl } = await import("../src/modules/ai/aiProviderImpl");
  const { env } = await import("../src/lib/env");
  const judge = new AIProviderImpl(undefined, env.judgeModel);
  const results = await judgeConnectionNotes({
    context,
    messages: LABELLED.map((item) => item.message),
    complete: (request) => judge.generateStructured(request),
  });
  console.log(`Live judge (${judge.label} · ${judge.model})`);
  results.forEach((result, index) => {
    const label = LABELLED[index].label;
    if (!result.judgement) {
      console.log(`  ${label}: not scored: ${result.judgeError}`);
      return;
    }
    const score = scoreJudgement(result.judgement, DEFAULT_WEIGHTS);
    console.log(`  ${label}: ${score.total} (${score.lines.map((line) => `${line.id} ${line.value}`).join(", ")})`);
  });
  const totals = results.map((result) => (result.judgement ? total(result.judgement) : NaN));
  check(totals[0] > totals[1] && totals[0] > totals[2], "the good note outscores the generic and invented ones");
}

async function main() {
  await offline();
  if (process.env.JUDGE_LIVE === "1") {
    await live();
  }
  console.log("All connection-note judge checks passed.");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
