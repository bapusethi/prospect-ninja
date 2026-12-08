import { z } from "zod";

const MAX_EVIDENCE_LENGTH = 240;

/** Hard cap on the length of a draft message, AI-generated or edited. */
export const MAX_DRAFT_WORDS = 300;
/** Generous character ceiling so word count stays the binding limit. */
export const MAX_DRAFT_CHARS = 4000;

export function countWords(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

export const draftWordLimitMessage = `Message must be ${MAX_DRAFT_WORDS} words or fewer.`;

// Safety net if the model ignores the prompt's word limit: keep the first
// MAX_DRAFT_WORDS words, preferring to end on a full sentence, and keep the
// original whitespace (line breaks) intact.
export function capDraftWords(text: string): string {
  if (countWords(text) <= MAX_DRAFT_WORDS) {
    return text;
  }
  const words = Array.from(text.matchAll(/\S+/g));
  const last = words[MAX_DRAFT_WORDS - 1];
  const cut = text.slice(0, last.index + last[0].length);
  const sentenceEnd = Math.max(
    cut.lastIndexOf(". "),
    cut.lastIndexOf("! "),
    cut.lastIndexOf("? "),
    cut.lastIndexOf(".\n"),
    cut.lastIndexOf("!\n"),
    cut.lastIndexOf("?\n"),
    /[.!?]$/.test(cut) ? cut.length - 1 : -1,
  );
  // Only back up to a sentence end if it keeps most of the message.
  if (sentenceEnd >= cut.length * 0.6) {
    return cut.slice(0, sentenceEnd + 1).trimEnd();
  }
  return `${cut.trimEnd()}…`;
}

// Evidence items are short citations of source fields. Long values (e.g. a
// verbose campaign productService) are truncated instead of failing the draft.
// Array.from splits by code point so emoji are never cut in half, which would
// produce a lone surrogate that Postgres JSONB rejects.
function truncateEvidence(value: string): string {
  const chars = Array.from(value);
  if (chars.length <= MAX_EVIDENCE_LENGTH) {
    return value;
  }
  return `${chars.slice(0, MAX_EVIDENCE_LENGTH - 1).join("").trimEnd()}…`;
}

export const aiDraftOutputSchema = z.object({
  message: z
    .string()
    .trim()
    .min(20)
    .max(MAX_DRAFT_CHARS * 2)
    .transform(capDraftWords),
  personalizationReason: z.string().trim().min(5).max(500),
  personalizationEvidence: z
    .array(z.string().trim().min(1).transform(truncateEvidence))
    .min(1)
    .max(8),
  confidence: z.number().min(0).max(1),
});

export type AiDraftOutput = z.infer<typeof aiDraftOutputSchema>;

const CONFIDENCE_WORDS: Record<string, number> = {
  "very high": 0.95,
  high: 0.85,
  medium: 0.6,
  moderate: 0.6,
  low: 0.35,
  "very low": 0.15,
};

// Splits "verified: a, verified: b, campaign: c" into one item per citation.
function splitEvidenceString(value: string): string[] {
  return value
    .split(/[,;\n]\s*(?=(?:verified|campaign)\s*:)/i)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function normalizeConfidence(value: unknown): unknown {
  let result = value;
  if (typeof value === "string") {
    const word = CONFIDENCE_WORDS[value.trim().toLowerCase()];
    if (word !== undefined) {
      return word;
    }
    const numeric = Number(value.trim().replace(/%$/, ""));
    if (!Number.isFinite(numeric)) {
      return value;
    }
    result = numeric;
  }
  // 85 or "85%" means 0.85.
  if (typeof result === "number" && result > 1 && result <= 100) {
    return result / 100;
  }
  return result;
}

// Models sometimes return near-miss shapes (evidence as one string, confidence
// as a word). Coerce those before strict validation instead of failing the draft.
function normalizeDraftShape(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return value;
  }
  const draft = { ...(value as Record<string, unknown>) };
  if (typeof draft.personalizationEvidence === "string") {
    draft.personalizationEvidence = splitEvidenceString(
      draft.personalizationEvidence,
    );
  }
  if (Array.isArray(draft.personalizationEvidence)) {
    draft.personalizationEvidence = draft.personalizationEvidence.slice(0, 8);
  }
  draft.confidence = normalizeConfidence(draft.confidence);
  return draft;
}

export function parseAiDraftOutput(value: unknown): AiDraftOutput {
  let candidate = value;
  if (typeof value === "string") {
    try {
      candidate = JSON.parse(value);
    } catch (error) {
      const reason = error instanceof Error ? ` (${error.message})` : "";
      throw new Error(`AI response was not valid JSON${reason}.`);
    }
  }
  const result = aiDraftOutputSchema.safeParse(normalizeDraftShape(candidate));
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("; ");
    throw new Error(`AI response did not match the expected format: ${issues}`);
  }
  return result.data;
}
