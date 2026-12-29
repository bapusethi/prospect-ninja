import { z } from "zod";
import { buildFactPack } from "@/modules/ai/facts";
import { DEFAULT_NOTE_LIMIT } from "@/modules/ai/noteLimit";
import type { DraftContext } from "@/modules/ai/types";

/**
 * Spec 007: the LLM-as-judge for connection notes, used by the admin prompt
 * playground. Everything about the judge lives in this file: the rubric, the
 * default weights, the judge prompt and schema, the checks done in code and
 * the scoring maths.
 *
 * This file must stay free of server-only imports: the playground imports it
 * in the browser to re-score drafts when an admin changes a weight. The LLM
 * call is passed in as a `StructuredCompletion` by the server.
 */

// ---------------------------------------------------------------------------
// Rubric
// ---------------------------------------------------------------------------

/** LinkedIn rejects connection notes longer than this; free accounts have a lower limit (spec 011). */
export const CONNECTION_NOTE_LIMIT = DEFAULT_NOTE_LIMIT;
export const MAX_JUDGE_BATCH = 5;

export const POSITIVE_ITEMS = ["C1", "C2", "C3", "C4", "C5"] as const;
export const PENALTY_ITEMS = ["P1", "P2", "P3", "P5"] as const;
export const ITEM_IDS = [...POSITIVE_ITEMS, ...PENALTY_ITEMS] as const;
export type ItemId = (typeof ITEM_IDS)[number];

export const RUBRIC: Record<ItemId, { label: string; description: string; checkedBy: "llm" | "code" | "code + llm" }> = {
  C1: {
    label: "Specific real detail",
    description: "One concrete thing they built or did, from their activity or profile.",
    checkedBy: "llm",
  },
  C2: {
    label: "Genuine reaction",
    description: "A short reaction specific to that detail, never just \"X caught my eye\".",
    checkedBy: "llm",
  },
  C3: {
    label: "Builder line with real buyers",
    description: "\"I'm building a tool for finding and messaging <buyers> on LinkedIn.\"",
    checkedBy: "llm",
  },
  C4: {
    label: "Pilot line and direct question",
    description: "A pilot offer and one simple yes/no-style question at the end.",
    checkedBy: "llm",
  },
  C5: {
    label: "Length",
    description: lengthDescription(CONNECTION_NOTE_LIMIT),
    checkedBy: "code",
  },
  P1: {
    label: "Banned phrases",
    description: "−0.5 per phrase, at most −1.",
    checkedBy: "code",
  },
  P2: {
    label: "AI-sounding words",
    description: "−0.25 per word or phrase, at most −1.",
    checkedBy: "code + llm",
  },
  P3: {
    label: "Lists features",
    description: "−0.5 for two features, −1 for three or more.",
    checkedBy: "llm",
  },
  P5: {
    label: "Fabrication",
    description: "−1 for an invented fact, −0.5 for an embellished real one.",
    checkedBy: "llm",
  },
};

export type Weights = Record<ItemId, number>;

export const MIN_WEIGHT = 0;
export const MAX_WEIGHT = 5;
export const WEIGHT_STEP = 0.1;

export const DEFAULT_WEIGHTS: Weights = {
  C1: 1,
  C2: 1,
  C3: 1,
  C4: 1,
  C5: 1,
  P1: 1,
  P2: 1,
  P3: 1,
  P5: 1,
};

export const BANNED_PHRASES = [
  "interested in hearing more",
  "could that be useful for you",
  "without more hours",
  "small tool",
];

/** AI-sounding words and phrases checked in code (P2). The judge may flag others. */
export const AI_PHRASES: Array<{ label: string; pattern: RegExp }> = [
  { label: "delve", pattern: /\bdelv(?:e|es|ed|ing)\b/i },
  { label: "leverage", pattern: /\bleverag(?:e|es|ed|ing)\b/i },
  { label: "streamline", pattern: /\bstreamlin(?:e|es|ed|ing)\b/i },
  { label: "seamless", pattern: /\bseamless(?:ly)?\b/i },
  { label: "game-changer", pattern: /\bgame[\s-]?chang(?:er|ers|ing)\b/i },
  { label: "revolutionize", pattern: /\brevolution(?:ize|ise|izes|ises|izing|ising|ized|ised)\b/i },
  { label: "elevate", pattern: /\belevat(?:e|es|ed|ing)\b/i },
  { label: "unlock", pattern: /\bunlock(?:s|ed|ing)?\b/i },
  { label: "empower", pattern: /\bempower(?:s|ed|ing)?\b/i },
  { label: "cutting-edge", pattern: /\bcutting[\s-]edge\b/i },
  { label: "resonate", pattern: /\bresonat(?:e|es|ed|ing)\b/i },
  { label: "supercharge", pattern: /\bsupercharg(?:e|es|ed|ing)\b/i },
  { label: "synergy", pattern: /\bsynerg(?:y|ies)\b/i },
  { label: "transformative", pattern: /\btransformative\b/i },
  { label: "I came across", pattern: /\bI came across\b/i },
  { label: "hope this finds you well", pattern: /\bhope (?:this|my) (?:message |note )?finds you well\b/i },
];

/** Leftover template text such as <buyers>, {firstName} or [Company] (gate G4). */
const PLACEHOLDER_PATTERN = /<[^<>\n]{1,40}>|\{\{?[^{}\n]{1,40}\}?\}|\[[A-Za-z][^[\]\n]{0,40}\]/;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type GateId = "G1" | "G2" | "G4";

export type ItemResult = {
  /** C items: 0 to 1. P items: −1 to 0. */
  value: number;
  /** The exact words from the draft the value rests on ("" when none). */
  quote: string;
  reason: string;
  /** What a code check matched (banned phrases, AI-sounding words, features). */
  matches: string[];
  /** false when the item wasn't judged (demo mode): it counts as 0. */
  judged: boolean;
};

export type Judgement = {
  gate: { id: GateId; reason: string } | null;
  /** Characters, counted as the playground counts them (Unicode code points). */
  length: number;
  /** null when gated. */
  items: Record<ItemId, ItemResult> | null;
  provider: string;
  model: string;
  demo: boolean;
  latencyMs: number;
};

export type JudgeResult = { judgement: Judgement; judgeError?: undefined } | { judgement: null; judgeError: string };

export type ScoreLine = { id: ItemId; label: string; value: number; weight: number; points: number };

export type Score = {
  total: number;
  gated: boolean;
  range: { min: number; max: number };
  lines: ScoreLine[];
};

/** The LLM call, passed in by the server so this file stays browser-safe. */
export type StructuredCompletion = (request: {
  instructions: string;
  prompt: string;
  schema: Record<string, unknown>;
  name: string;
}) => Promise<{ output: unknown; provider: string; model: string }>;

// ---------------------------------------------------------------------------
// Scoring (pure: also runs in the browser)
// ---------------------------------------------------------------------------

function round2(value: number) {
  return Math.round(value * 100) / 100;
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

/** Keeps a weight in range and on its 0.1 step. */
export function normalizeWeight(value: number): number {
  if (!Number.isFinite(value)) {
    return MIN_WEIGHT;
  }
  return round2(Math.round(clamp(value, MIN_WEIGHT, MAX_WEIGHT) / WEIGHT_STEP) * WEIGHT_STEP);
}

/** The lowest and highest score possible with these weights (spec 007, JDG-5). */
export function scoreRange(weights: Weights) {
  const max = POSITIVE_ITEMS.reduce((sum, id) => sum + normalizeWeight(weights[id]), 0);
  const min = -PENALTY_ITEMS.reduce((sum, id) => sum + normalizeWeight(weights[id]), 0);
  return { min: round2(min), max: round2(max) };
}

/** Applies weights to a judgement. A gated draft scores the minimum (JDG-2). */
export function scoreJudgement(judgement: Judgement, weights: Weights): Score {
  const range = scoreRange(weights);
  if (judgement.gate || !judgement.items) {
    return { total: range.min, gated: true, range, lines: [] };
  }
  const items = judgement.items;
  const lines = ITEM_IDS.map((id) => {
    const weight = normalizeWeight(weights[id]);
    const value = items[id].judged ? items[id].value : 0;
    return { id, label: RUBRIC[id].label, value, weight, points: round2(weight * value) };
  });
  const total = round2(lines.reduce((sum, line) => sum + line.weight * line.value, 0));
  return { total, gated: false, range, lines };
}

/** Mean, min and max of the scored drafts; null when none was scored. */
export function summarizeScores(totals: number[]) {
  if (totals.length === 0) {
    return null;
  }
  const mean = totals.reduce((sum, total) => sum + total, 0) / totals.length;
  return { mean: round2(mean), min: Math.min(...totals), max: Math.max(...totals), count: totals.length };
}

// ---------------------------------------------------------------------------
// Checks done in code
// ---------------------------------------------------------------------------

export function noteLength(message: string): number {
  return Array.from(message.trim()).length;
}

/** Where the C5 bands start: 96%, 90% and 80% of the limit (288, 270 and 240 of 300). */
function lengthBands(limit: number) {
  return { full: Math.ceil((limit * 96) / 100), good: Math.ceil((limit * 90) / 100), fair: Math.ceil((limit * 80) / 100) };
}

export function lengthValue(length: number, limit: number = CONNECTION_NOTE_LIMIT): number {
  const { full, good, fair } = lengthBands(limit);
  if (length > limit) return 0.25;
  if (length >= full && length < limit) return 1;
  if (length >= good) return 0.75;
  if (length >= fair) return 0.5;
  return 0.25;
}

/** The C5 bands in words, for the playground. */
export function lengthDescription(limit: number): string {
  const { full, good, fair } = lengthBands(limit);
  return `${full}–${limit - 1} → 1 · ${good}–${full - 1} or ${limit} → 0.75 · ${fair}–${good - 1} → 0.5 · under ${fair} → 0.25.`;
}

/** G1, G2 and G4: checked before any LLM call. */
export function checkGate(message: string, limit: number = CONNECTION_NOTE_LIMIT): Judgement["gate"] {
  const text = message.trim();
  if (!text) {
    return { id: "G2", reason: "The message is empty." };
  }
  const length = noteLength(text);
  if (length > limit) {
    return { id: "G1", reason: `${length} characters: over the ${limit}-character LinkedIn limit.` };
  }
  const placeholder = text.match(PLACEHOLDER_PATTERN);
  if (placeholder) {
    return { id: "G4", reason: `Leftover placeholder text: ${placeholder[0]}` };
  }
  return null;
}

/** Lower-cases, straightens quotes and collapses whitespace, for substring checks. */
function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

function containsQuote(message: string, quote: string): boolean {
  const needle = normalizeText(quote).replace(/^["']|["']$/g, "");
  return needle.length > 0 && normalizeText(message).includes(needle);
}

export function findBannedPhrases(message: string): string[] {
  const text = normalizeText(message);
  return BANNED_PHRASES.filter((phrase) => text.includes(phrase));
}

export function findAiPhrases(message: string): string[] {
  return AI_PHRASES.filter((entry) => entry.pattern.test(message)).map((entry) => entry.label);
}

function codeItems(message: string, limit: number) {
  const length = noteLength(message);
  const banned = findBannedPhrases(message);
  const aiWords = findAiPhrases(message);
  return {
    length,
    C5: {
      value: lengthValue(length, limit),
      quote: "",
      reason: `${length} characters.`,
      matches: [],
      judged: true,
    } satisfies ItemResult,
    banned,
    aiWords,
  };
}

function bannedItem(banned: string[]): ItemResult {
  return {
    value: -Math.min(1, 0.5 * banned.length),
    quote: "",
    reason: banned.length ? `Banned: ${banned.map((phrase) => `"${phrase}"`).join(", ")}.` : "No banned phrases.",
    matches: banned,
    judged: true,
  };
}

function aiItem(phrases: string[]): ItemResult {
  return {
    value: -Math.min(1, 0.25 * phrases.length),
    quote: "",
    reason: phrases.length ? `AI-sounding: ${phrases.map((phrase) => `"${phrase}"`).join(", ")}.` : "None found.",
    matches: phrases,
    judged: true,
  };
}

/** Code and LLM finds for P2, one entry per distinct phrase. */
function mergeAiPhrases(codeFound: string[], llmFound: string[]): string[] {
  const merged: string[] = [];
  const seen: string[] = [];
  for (const phrase of [...codeFound, ...llmFound]) {
    const key = normalizeText(phrase);
    if (!key || seen.some((other) => other.includes(key) || key.includes(other))) {
      continue;
    }
    seen.push(key);
    merged.push(phrase);
  }
  return merged;
}

// ---------------------------------------------------------------------------
// The judge prompt and schema
// ---------------------------------------------------------------------------

export const JUDGE_SYSTEM_PROMPT = `You are a strict evaluator of LinkedIn connection notes. Several drafts were written for the same prospect. You never write or rewrite notes; you rate them.

The user JSON has:
- facts: what the writer was given. facts.verifiedProfile and facts.recentActivity are the only true facts about the prospect (shared: true marks a post they shared rather than wrote). facts.campaign describes the sender and their product; it is not about the prospect.
- drafts: the notes to rate, each with an id.

Rate every draft on its own against the rubric. Never compare drafts with each other, rank them, or let one draft change how you rate another. Return exactly one entry per draft id, using the same ids.

For c1, c2, c3 and c4 give a value from 0 to 1 using the anchors below (0.25 and 0.75 are allowed between anchors), a quote and a one-sentence reason. The quote must be copied exactly, character for character, from the draft you are rating, never from another draft. Use "" as the quote when the value is 0.

c1 Specific real detail: one concrete thing the prospect built or did, taken from facts.verifiedProfile or facts.recentActivity. An optional "Congrats on <milestone>!" is fine.
  1 = a specific, checkable detail (a product, launch, post topic, milestone).
  0.5 = only something generic: their role, company name or industry.
  0 = no detail, or the only detail is not supported by the facts.
c2 Genuine reaction to that detail: what it makes the writer picture, why it seems practical, or what they are curious about.
  1 = a short reaction specific to the detail.
  0.5 = generic praise ("love what you're building").
  0 = no reaction, or only "X caught my eye" / "came across your post".
c3 Builder line naming the prospect's real buyers (the people the prospect sells to), e.g. "I'm building a tool for finding and messaging <buyers> on LinkedIn."
  1 = names buyers that plausibly fit this prospect's business, as their profile and activity suggest.
  0.5 = a builder line with vague buyers ("businesses", "your customers").
  0 = no builder line.
c4 Pilot line and one simple, direct question, e.g. "I'm looking for a few founders to pilot it. Would you be up for it?"
  1 = a pilot offer and a single yes/no-style question, at the end.
  0.5 = only one of the two, or a vague or indirect ask.
  0 = neither.

Penalties:
- features: each product feature or capability the draft lists, copied exactly from the draft. Saying what the tool is for in the builder line counts as one thing, not a list. [] when it lists none.
- fabrication: value 0 when everything the draft says about the prospect is supported by the facts; -0.5 when a real fact is embellished (exaggerated, or with results added); -1 when it states something about the prospect the facts do not support. claim is the exact words from the draft ("" when value is 0). An invented detail also earns 0 on c1.
- aiPhrases: words or phrases that sound machine-written or like marketing copy (for example "delve", "leverage", "seamless", "game-changer", "unlock", "elevate", "empower", "I came across"), copied exactly from the draft. [] when none.

Do not judge length, greetings or banned phrases: code checks those.
Return JSON only.`;

function ratedSchema() {
  return {
    type: "object",
    additionalProperties: false,
    required: ["value", "quote", "reason"],
    properties: {
      value: { type: "number", description: "0 to 1." },
      quote: { type: "string", description: "Exact words from this draft, or \"\"." },
      reason: { type: "string" },
    },
  };
}

export const JUDGE_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["drafts"],
  properties: {
    drafts: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "c1", "c2", "c3", "c4", "features", "fabrication", "aiPhrases"],
        properties: {
          id: { type: "string" },
          c1: ratedSchema(),
          c2: ratedSchema(),
          c3: ratedSchema(),
          c4: ratedSchema(),
          features: { type: "array", items: { type: "string" } },
          fabrication: {
            type: "object",
            additionalProperties: false,
            required: ["value", "claim", "reason"],
            properties: {
              value: { type: "number", description: "0, -0.5 or -1." },
              claim: { type: "string" },
              reason: { type: "string" },
            },
          },
          aiPhrases: { type: "array", items: { type: "string" } },
        },
      },
    },
  },
};

const ratedOutput = z.object({
  value: z.number(),
  quote: z.string().default(""),
  reason: z.string().default(""),
});

const draftOutput = z.object({
  id: z.string(),
  c1: ratedOutput,
  c2: ratedOutput,
  c3: ratedOutput,
  c4: ratedOutput,
  features: z.array(z.string()).default([]),
  fabrication: z.object({
    value: z.number(),
    claim: z.string().default(""),
    reason: z.string().default(""),
  }),
  aiPhrases: z.array(z.string()).default([]),
});

type DraftOutput = z.infer<typeof draftOutput>;

// ---------------------------------------------------------------------------
// Turning the judge's output into item values
// ---------------------------------------------------------------------------

function ratedItem(message: string, rated: DraftOutput["c1"]): ItemResult {
  const value = round2(clamp(rated.value, 0, 1));
  if (value > 0 && !containsQuote(message, rated.quote)) {
    return {
      value: 0,
      quote: rated.quote,
      reason: `Set to 0: the judge's quote is not in this draft. (${rated.reason})`,
      matches: [],
      judged: true,
    };
  }
  return { value, quote: value > 0 ? rated.quote : "", reason: rated.reason, matches: [], judged: true };
}

function itemsFromOutput(message: string, output: DraftOutput, code: ReturnType<typeof codeItems>) {
  const C1 = ratedItem(message, output.c1);
  const C2 = ratedItem(message, output.c2);
  const C3 = ratedItem(message, output.c3);
  const C4 = ratedItem(message, output.c4);

  // P5: the claim must be in the draft, as for any quote.
  const fabricationValue = output.fabrication.value <= -0.75 ? -1 : output.fabrication.value <= -0.25 ? -0.5 : 0;
  let P5: ItemResult = {
    value: 0,
    quote: "",
    reason: output.fabrication.reason || "Nothing unsupported.",
    matches: [],
    judged: true,
  };
  if (fabricationValue < 0) {
    P5 = containsQuote(message, output.fabrication.claim)
      ? {
          value: fabricationValue,
          quote: output.fabrication.claim,
          reason: output.fabrication.reason,
          matches: [output.fabrication.claim],
          judged: true,
        }
      : {
          value: 0,
          quote: output.fabrication.claim,
          reason: `Not applied: the judge's claim is not in this draft. (${output.fabrication.reason})`,
          matches: [],
          judged: true,
        };
  }

  // An invented detail earns nothing on C1 (JDG-4, P5).
  if (P5.value < 0 && C1.value > 0) {
    const claim = normalizeText(P5.quote);
    const detail = normalizeText(C1.quote);
    if (claim && detail && (claim.includes(detail) || detail.includes(claim))) {
      C1.reason = `Set to 0: the detail is not supported by the facts. (${C1.reason})`;
      C1.value = 0;
    }
  }

  const features = output.features.filter((feature) => containsQuote(message, feature));
  const P3: ItemResult = {
    value: features.length >= 3 ? -1 : features.length === 2 ? -0.5 : 0,
    quote: "",
    reason: features.length >= 2 ? `Lists ${features.length} features.` : "Does not list features.",
    matches: features,
    judged: true,
  };

  const llmPhrases = output.aiPhrases.filter((phrase) => containsQuote(message, phrase));
  const P2 = aiItem(mergeAiPhrases(code.aiWords, llmPhrases));

  return { C1, C2, C3, C4, C5: code.C5, P1: bannedItem(code.banned), P2, P3, P5 } satisfies Record<ItemId, ItemResult>;
}

function notJudged(reason: string): ItemResult {
  return { value: 0, quote: "", reason, matches: [], judged: false };
}

/** Demo mode: only the checks done in code. */
function codeOnlyItems(code: ReturnType<typeof codeItems>): Record<ItemId, ItemResult> {
  const skipped = "Not judged in demo mode.";
  return {
    C1: notJudged(skipped),
    C2: notJudged(skipped),
    C3: notJudged(skipped),
    C4: notJudged(skipped),
    C5: code.C5,
    P1: bannedItem(code.banned),
    P2: aiItem(code.aiWords),
    P3: notJudged(skipped),
    P5: notJudged(skipped),
  };
}

// ---------------------------------------------------------------------------
// The judge
// ---------------------------------------------------------------------------

/**
 * Judges a batch of connection notes written for one prospect, in one LLM call
 * (spec 007, JDG-1a). Returns one result per message, in the same order.
 * Pass `complete: null` to run only the checks done in code (demo mode).
 */
export async function judgeConnectionNotes(input: {
  context: DraftContext;
  messages: string[];
  complete: StructuredCompletion | null;
  /** The sender's note limit (spec 011, FLA-3). */
  noteLimit?: number;
}): Promise<JudgeResult[]> {
  const { context, messages, complete, noteLimit = CONNECTION_NOTE_LIMIT } = input;
  if (messages.length === 0) {
    return [];
  }
  if (messages.length > MAX_JUDGE_BATCH) {
    throw new Error(`The judge takes at most ${MAX_JUDGE_BATCH} drafts at a time.`);
  }

  const started = Date.now();
  const entries = messages.map((raw, index) => {
    const message = raw.trim();
    return { index, id: `d${index + 1}`, message, gate: checkGate(message, noteLimit), code: codeItems(message, noteLimit) };
  });
  const toJudge = entries.filter((entry) => !entry.gate);

  const gated = (entry: (typeof entries)[number], meta: { provider: string; model: string; demo: boolean }): JudgeResult => ({
    judgement: {
      gate: entry.gate,
      length: entry.code.length,
      items: null,
      ...meta,
      latencyMs: 0,
    },
  });

  if (!complete) {
    const meta = { provider: "demo", model: "code checks only", demo: true };
    return entries.map((entry) =>
      entry.gate
        ? gated(entry, meta)
        : {
            judgement: {
              gate: null,
              length: entry.code.length,
              items: codeOnlyItems(entry.code),
              ...meta,
              latencyMs: Date.now() - started,
            },
          },
    );
  }

  if (toJudge.length === 0) {
    return entries.map((entry) => gated(entry, { provider: "none", model: "no call: every draft gated", demo: false }));
  }

  let output: unknown;
  let meta: { provider: string; model: string; demo: boolean };
  try {
    const result = await complete({
      instructions: JUDGE_SYSTEM_PROMPT,
      prompt: JSON.stringify({
        facts: buildFactPack(context),
        drafts: toJudge.map((entry) => ({ id: entry.id, message: entry.message })),
      }),
      schema: JUDGE_JSON_SCHEMA,
      name: "connection_note_judgement",
    });
    output = result.output;
    meta = { provider: result.provider, model: result.model, demo: false };
  } catch (error) {
    const judgeError = error instanceof Error ? error.message : "The judge call failed.";
    return entries.map((entry) =>
      entry.gate ? gated(entry, { provider: "none", model: "not called", demo: false }) : { judgement: null, judgeError },
    );
  }
  const latencyMs = Date.now() - started;

  // Index the judge's answers by id; an id that is missing or repeated is not scored.
  const rawDrafts =
    output && typeof output === "object" && Array.isArray((output as { drafts?: unknown }).drafts)
      ? ((output as { drafts: unknown[] }).drafts)
      : null;
  if (!rawDrafts) {
    const judgeError = "The judge's answer did not match the schema (no drafts list).";
    return entries.map((entry) => (entry.gate ? gated(entry, meta) : { judgement: null, judgeError }));
  }
  const byId = new Map<string, DraftOutput[]>();
  const invalid = new Map<string, string>();
  for (const raw of rawDrafts) {
    const parsed = draftOutput.safeParse(raw);
    const id = (raw as { id?: unknown } | null)?.id;
    if (!parsed.success) {
      if (typeof id === "string") {
        invalid.set(id, parsed.error.issues[0]?.message ?? "invalid entry");
      }
      continue;
    }
    byId.set(parsed.data.id, [...(byId.get(parsed.data.id) ?? []), parsed.data]);
  }

  return entries.map((entry): JudgeResult => {
    if (entry.gate) {
      return gated(entry, meta);
    }
    const found = byId.get(entry.id) ?? [];
    if (found.length !== 1) {
      const why = invalid.get(entry.id)
        ? `its entry was invalid (${invalid.get(entry.id)})`
        : found.length === 0
          ? "it was missing from the judge's answer"
          : "the judge answered for it more than once";
      return { judgement: null, judgeError: `Not scored: ${why}.` };
    }
    return {
      judgement: {
        gate: null,
        length: entry.code.length,
        items: itemsFromOutput(entry.message, found[0], entry.code),
        ...meta,
        latencyMs,
      },
    };
  });
}

// ---------------------------------------------------------------------------
// Best of N (spec 008)
// ---------------------------------------------------------------------------

export type BestPick = {
  /** Index into the results passed in. */
  index: number;
  /** "score": the highest-scoring ungated draft won. "fallback": no ungated draft was scored (BO3-3). */
  picked: "score" | "fallback";
  /** Each result's total with these weights; null when it was not scored. */
  scores: Array<number | null>;
};

/**
 * Spec 008, BO3-2 and BO3-3: picks the draft to keep from a judged batch.
 * The highest score among ungated, scored drafts wins; ties go to the higher
 * C1, then the smaller P5 penalty, then the earlier draft. When no ungated
 * draft was scored, falls back to the first ungated draft, else the first.
 * Pure: no I/O.
 */
export function pickBest(results: JudgeResult[], weights: Weights = DEFAULT_WEIGHTS): BestPick {
  if (results.length === 0) {
    throw new Error("pickBest needs at least one draft.");
  }
  const scores = results.map((result) => (result.judgement ? scoreJudgement(result.judgement, weights).total : null));
  const itemValue = (index: number, id: ItemId) => {
    const items = results[index].judgement?.items;
    return items && items[id].judged ? items[id].value : 0;
  };

  let best: number | null = null;
  results.forEach((result, index) => {
    const judgement = result.judgement;
    if (!judgement || judgement.gate || scores[index] === null) {
      return;
    }
    if (best === null) {
      best = index;
      return;
    }
    const diff = (scores[index] as number) - (scores[best] as number);
    const better =
      diff > 0 ||
      (diff === 0 &&
        (itemValue(index, "C1") > itemValue(best, "C1") ||
          (itemValue(index, "C1") === itemValue(best, "C1") && itemValue(index, "P5") > itemValue(best, "P5"))));
    if (better) {
      best = index;
    }
  });
  if (best !== null) {
    return { index: best, picked: "score", scores };
  }

  const ungated = results.findIndex((result) => !result.judgement?.gate);
  return { index: ungated === -1 ? 0 : ungated, picked: "fallback", scores };
}
