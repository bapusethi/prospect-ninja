/**
 * Bulk AI fit scoring: one AI call rates a batch of discovery candidates
 * against a campaign, 1-100. Provider-independent pieces live here; each
 * AiProvider implements `scoreFitBatch`.
 */

/** Candidates per AI call. Campaign context is sent once per batch. */
export const FIT_BATCH_SIZE = 15;
/** AI calls in flight at once during one discovery run. */
export const FIT_BATCH_CONCURRENCY = 2;
export const MAX_FIT_REASONS = 3;

/**
 * Highest score for someone with no LinkedIn posts in the last 90 days. Kept
 * below any sensible minimum so inactive members are not picked as prospects.
 */
export const NO_RECENT_POSTS_MAX_SCORE = 20;
export const NO_RECENT_POSTS_REASON = "No LinkedIn posts in the last 90 days";
/** Posts per candidate sent to the scoring model, and characters per post. */
export const FIT_MAX_POSTS = 3;
export const FIT_MAX_POST_CHARS = 280;

export type FitPost = { date: string; text: string; isRepost: boolean };

export type FitCampaign = {
  name: string;
  description: string;
  jobTitles: string[];
  industries: string[];
  locations: string[];
  /** e.g. "11-50" or "501+". */
  companySize?: string;
  keywords: string[];
  exclusions: string[];
  productService?: string;
};

export type FitCandidate = {
  /** Stable id echoed back by the model (the provider's external id). */
  key: string;
  name: string;
  headline?: string;
  jobTitle?: string;
  company?: string;
  industry?: string;
  location?: string;
  summary?: string;
  /**
   * "checked": their LinkedIn posts were read and `recentPosts` holds the
   * last 90 days (possibly none). Omitted when they could not be checked,
   * which never counts against them.
   */
  postActivity?: "checked";
  recentPosts?: FitPost[];
};

export type FitScore = { key: string; score: number; reasons: string[] };

export type FitBatchResult = {
  results: FitScore[];
  /** Candidates the model left out of its answer. */
  missingKeys: string[];
  provider: string;
  model: string;
  demo: boolean;
  usage?: { inputTokens?: number; outputTokens?: number };
  latencyMs: number;
};

export const FIT_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["results"] as string[],
  properties: {
    results: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["key", "score", "reasons"] as string[],
        properties: {
          key: { type: "string", description: "The candidate's key, copied exactly." },
          score: {
            type: "integer",
            description: "Fit from 1 (no fit) to 100 (ideal fit).",
          },
          reasons: {
            type: "array",
            items: { type: "string" },
            description: `Up to ${MAX_FIT_REASONS} short reasons citing the candidate's data.`,
          },
        },
      },
    },
  },
} as const;

export type FitModelOutput = {
  results: Array<{ key: string; score: number; reasons: string[] }>;
};

export const FIT_SYSTEM_PROMPT = `You qualify LinkedIn search results for a B2B outreach campaign.
For each candidate, rate from 1 to 100 how well they match the campaign's ideal prospect.

Rules:
- Judge only from the data given. Never assume facts that are not there.
- The campaign description is the main signal; the listed targeting fields refine it.
- A field that is missing lowers your confidence; it is not a reason to reject.
- A clearly different role, seniority or function scores 50 or lower.
- A candidate matching an exclusion scores 10 or lower.
- Score each candidate on their own merits, not relative to the others.
- 80-100: strong match on role and context. 50-79: plausible match. 1-49: weak or no match.
- LinkedIn activity: when a candidate has postActivity "checked", recentPosts lists their posts from the last 90 days.
  An empty recentPosts means they have not posted recently and are unlikely to see or answer outreach:
  score them ${NO_RECENT_POSTS_MAX_SCORE} or lower and give the reason "${NO_RECENT_POSTS_REASON}".
  When they do post, posts about the campaign's topic, their role or their company's challenges raise the score;
  cite one briefly as a reason, e.g. "Posted about hiring SDRs".
  A candidate without postActivity was not checked: judge them on their profile alone.
- Reasons are short phrases citing the candidate's data, e.g. "Title: Head of Sales".
Return exactly one result per candidate, using its key unchanged.`;

function compact<T extends Record<string, unknown>>(value: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, v]) =>
      Array.isArray(v) ? v.length > 0 : v !== undefined && v !== null && v !== "",
    ),
  ) as Partial<T>;
}

/** The user prompt: campaign once, then each candidate. */
export function buildFitPrompt(campaign: FitCampaign, candidates: FitCandidate[]): string {
  return JSON.stringify({
    campaign: compact(campaign),
    candidates: candidates.map((candidate) => ({
      ...compact(candidate),
      // An empty list is the signal, so keep it for checked candidates.
      ...(candidate.postActivity === "checked" ? { recentPosts: candidate.recentPosts ?? [] } : {}),
    })),
  });
}

function clampScore(value: unknown): number | null {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) {
    return null;
  }
  return Math.min(100, Math.max(1, Math.round(n)));
}

/**
 * Keeps one valid result per requested key: unknown or repeated keys are
 * dropped, scores clamped to 1-100, reasons trimmed. Unanswered keys are
 * reported as missing.
 */
export function normalizeFitOutput(
  output: FitModelOutput | null | undefined,
  candidates: FitCandidate[],
): { results: FitScore[]; missingKeys: string[] } {
  const byCandidate = new Map(candidates.map((candidate) => [candidate.key, candidate]));
  const wanted = new Set(byCandidate.keys());
  const byKey = new Map<string, FitScore>();
  for (const item of output?.results ?? []) {
    const key = typeof item?.key === "string" ? item.key.trim() : "";
    if (!wanted.has(key) || byKey.has(key)) {
      continue;
    }
    const score = clampScore(item.score);
    if (score === null) {
      continue;
    }
    const reasons = (Array.isArray(item.reasons) ? item.reasons : [])
      .filter((reason): reason is string => typeof reason === "string")
      .map((reason) => reason.trim().slice(0, 200))
      .filter(Boolean)
      .slice(0, MAX_FIT_REASONS);
    byKey.set(key, applyActivityRule({ key, score, reasons }, byCandidate.get(key)!));
  }
  return {
    results: candidates.map((c) => byKey.get(c.key)).filter((r): r is FitScore => Boolean(r)),
    missingKeys: candidates.map((c) => c.key).filter((key) => !byKey.has(key)),
  };
}

/**
 * Enforces the activity rule whatever the model answered: a candidate checked
 * and found with no recent posts is capped at NO_RECENT_POSTS_MAX_SCORE.
 */
export function applyActivityRule(result: FitScore, candidate: FitCandidate): FitScore {
  if (candidate.postActivity !== "checked" || (candidate.recentPosts?.length ?? 0) > 0) {
    return result;
  }
  const hasReason = result.reasons.some((reason) => /no .*post/i.test(reason));
  return {
    ...result,
    score: Math.min(result.score, NO_RECENT_POSTS_MAX_SCORE),
    reasons: hasReason
      ? result.reasons
      : [NO_RECENT_POSTS_REASON, ...result.reasons].slice(0, MAX_FIT_REASONS),
  };
}

export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

/**
 * Runs `worker` over `items` with at most `limit` in flight; results keep input
 * order. After a failure no new items start, in-flight ones finish, then the
 * first error is thrown, so nothing keeps writing after the caller has failed.
 */
export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let failure: { error: unknown } | null = null;
  async function run() {
    while (next < items.length && !failure) {
      const index = next++;
      try {
        results[index] = await worker(items[index], index);
      } catch (error) {
        failure ??= { error };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  if (failure) {
    throw (failure as { error: unknown }).error;
  }
  return results;
}
