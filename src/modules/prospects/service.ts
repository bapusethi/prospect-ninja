import { Prisma } from "@prisma/client";
import { prisma, runInteractiveTransaction } from "@/lib/db";
import { utcDateOnly } from "@/lib/dates";
import { requestCampaignDiscovery, requestDrafts } from "@/inngest/client";
import { campaignProspectLimit, getUserPlanLimits } from "@/modules/billing/plans";
import { activeBillingUserWhere } from "@/modules/billing/state";
import { demoAiProvider, getAiProvider } from "@/modules/ai";
import {
  chunk,
  FIT_BATCH_CONCURRENCY,
  FIT_BATCH_SIZE,
  FIT_MAX_POST_CHARS,
  FIT_MAX_POSTS,
  mapWithConcurrency,
  type FitBatchResult,
  type FitCampaign,
  type FitCandidate,
} from "@/modules/ai/fit";
import type { AiProvider } from "@/modules/ai/types";
import {
  companySizeRange,
  parseIcp,
  type Icp,
} from "@/modules/campaigns/schema";
import { getProspectProvider } from "@/modules/discovery";
import { MAX_PAGES_PER_RUN } from "@/modules/discovery/unipileProvider";
import {
  releaseSearchRequests,
  reserveSearchRequests,
  searchRequestsLeft,
} from "@/modules/discovery/unipileUsage";
import { isExcluded } from "@/modules/discovery/match";
import { isContactedStatus } from "@/modules/outreach/constants";
import { criteriaFromIcp } from "@/modules/discovery/types";
import { fetchRecentPosts } from "@/modules/integrations/unipileActivity";
import { UnipileError } from "@/modules/integrations/unipileClient";
import { getLiveUnipileAccountId } from "@/modules/integrations/service";
import type { ProspectProvider } from "@/modules/discovery/types";
import type { ProviderProspectRecord } from "@/modules/discovery/types";

export type ProspectListFilters = {
  campaignId?: string;
  q?: string;
  jobTitle?: string;
  industry?: string;
  location?: string;
  page?: number;
  pageSize?: number;
};

export async function getDiscoveryQuota(userId: string, campaignId: string) {
  const campaign = await prisma.campaign.findFirst({
    where: { id: campaignId, userId },
    select: { id: true, dailyDiscoverLimit: true },
  });
  if (!campaign) {
    throw new Error("Campaign not found.");
  }
  const limit = campaignProspectLimit(campaign.dailyDiscoverLimit, await getUserPlanLimits(userId));
  const run = await prisma.discoveryRun.findUnique({
    where: {
      campaignId_runDate: { campaignId, runDate: utcDateOnly() },
    },
  });
  const used = run?.discoveredCount ?? 0;
  return {
    campaignId,
    limit,
    used,
    remaining: Math.max(limit - used, 0),
  };
}

export async function listProspects(
  userId: string,
  filters: ProspectListFilters = {},
) {
  const page = Math.max(filters.page ?? 1, 1);
  const pageSize = Math.min(Math.max(filters.pageSize ?? 20, 1), 50);
  const where: Prisma.ProspectWhereInput = {
    userId,
    ...(filters.campaignId ? { campaignId: filters.campaignId } : {}),
    ...(filters.jobTitle
      ? { jobTitle: { contains: filters.jobTitle, mode: "insensitive" } }
      : {}),
    ...(filters.industry
      ? { industry: { contains: filters.industry, mode: "insensitive" } }
      : {}),
    ...(filters.location
      ? { location: { contains: filters.location, mode: "insensitive" } }
      : {}),
    ...(filters.q
      ? {
          OR: [
            { fullName: { contains: filters.q, mode: "insensitive" } },
            { companyName: { contains: filters.q, mode: "insensitive" } },
            { jobTitle: { contains: filters.q, mode: "insensitive" } },
            { headline: { contains: filters.q, mode: "insensitive" } },
            { industry: { contains: filters.q, mode: "insensitive" } },
          ],
        }
      : {}),
  };

  const [total, prospects] = await Promise.all([
    prisma.prospect.count({ where }),
    prisma.prospect.findMany({
      where,
      include: {
        campaign: { select: { name: true } },
        messages: {
          select: {
            id: true,
            status: true,
            sendQueuedAt: true,
            sendStartedAt: true,
            sendAfter: true,
            sendWaitReason: true,
            generationStatus: true,
            aiProvider: true,
            body: true,
            originalBody: true,
          },
          take: 1,
        },
      },
      orderBy: [{ discoveredAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ]);

  return {
    prospects,
    total,
    page,
    pageSize,
    pageCount: Math.max(Math.ceil(total / pageSize), 1),
  };
}

export async function getProspect(userId: string, id: string) {
  return prisma.prospect.findFirst({
    where: { id, userId },
    include: {
      campaign: { select: { id: true, name: true } },
      messages: {
        take: 1,
      },
    },
  });
}

function normalizeRecord(record: ProviderProspectRecord) {
  return {
    provider: record.provider,
    externalId: record.providerProspectId,
    linkedinUrl: record.profileUrl,
    firstName: record.firstName,
    lastName: record.lastName,
    fullName: `${record.firstName} ${record.lastName}`.trim(),
    jobTitle: record.jobTitle,
    headline: record.headline || record.jobTitle,
    companyName: record.company,
    companySize: record.companySize,
    location: record.location,
    industry: record.industry,
    summary: record.professionalSummary,
    isDemo: record.isDemo,
    linkedinProviderId: record.linkedinProviderId ?? null,
    rawProfile: {
      providerProspectId: record.providerProspectId,
      labelled: record.isDemo ? "DEMO DATA" : "provider",
      companySize: record.companySize,
      ...(record.raw !== undefined ? { raw: record.raw } : {}),
    } as Prisma.InputJsonObject,
  };
}

/** Decisions stored on ProspectEvaluation. */
export const EVALUATION_DECISION = {
  added: "added",
  /** Passed the minimum score but today's quota was full; added on a later run. */
  qualified: "qualified",
  belowThreshold: "below_threshold",
  /** Matched an ICP exclusion; never sent to the AI. */
  excluded: "excluded",
  /** Became a prospect through another campaign or provider first. */
  duplicate: "duplicate",
  /** Qualified under an ICP that has since changed. */
  stale: "stale",
  /** Added, then deleted by the user; never discovered again. */
  discarded: "discarded",
} as const;

/**
 * Deletes (discards) a prospect. A prospect discovered today gives its slot back
 * to today's discovery quota for its campaign, so the user can discover another.
 * The person is remembered as discarded and is not discovered again.
 */
export async function deleteProspect(userId: string, id: string) {
  const { campaignId, refunded } = await discardProspect(userId, id);
  const quota = await getDiscoveryQuota(userId, campaignId);
  return { deleted: true, refunded, quota };
}

/** Most prospects one bulk delete takes (the list shows at most 50 a page). */
export const BULK_DELETE_MAX = 100;

/**
 * Deletes several prospects one at a time, each exactly like deleteProspect.
 * Contacted or missing prospects are skipped rather than failing the batch.
 */
export async function deleteProspects(userId: string, ids: string[]) {
  const unique = [...new Set(ids.filter((id) => typeof id === "string" && id.length > 0))];
  if (unique.length === 0) {
    throw new Error("Select at least one prospect.");
  }
  if (unique.length > BULK_DELETE_MAX) {
    throw new Error(`You can delete up to ${BULK_DELETE_MAX} prospects at a time.`);
  }
  let deleted = 0;
  let refunded = 0;
  const skipped: { id: string; reason: string }[] = [];
  for (const id of unique) {
    try {
      const result = await discardProspect(userId, id);
      deleted++;
      if (result.refunded) {
        refunded++;
      }
    } catch (error) {
      skipped.push({ id, reason: error instanceof Error ? error.message : "Delete failed." });
    }
  }
  return { deleted, refunded, skipped };
}

async function discardProspect(userId: string, id: string) {
  const prospect = await prisma.prospect.findFirst({
    where: { id, userId },
    select: {
      id: true,
      campaignId: true,
      provider: true,
      externalId: true,
      discoveredAt: true,
      messages: { select: { status: true }, take: 1 },
    },
  });
  if (!prospect) {
    throw new Error("Prospect not found.");
  }
  if (isContactedStatus(prospect.messages[0]?.status)) {
    throw new Error("This prospect was already contacted, so it is kept in your history.");
  }

  const today = utcDateOnly();
  const discoveredToday = prospect.discoveredAt >= today;
  let refunded = false;

  await runInteractiveTransaction(async (tx) => {
    // Same lock as discovery, so a refund can't race a run's quota check.
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtext(${prospect.campaignId}))
    `;
    const linked = await tx.prospectEvaluation.updateMany({
      where: { prospectId: prospect.id },
      data: { decision: EVALUATION_DECISION.discarded },
    });
    if (linked.count === 0) {
      // Added before evaluations were linked: record the discard by provider ID.
      await tx.prospectEvaluation.updateMany({
        where: { campaignId: prospect.campaignId, externalId: prospect.externalId },
        data: { decision: EVALUATION_DECISION.discarded },
      });
    }
    await tx.prospect.delete({ where: { id: prospect.id } });
    if (discoveredToday) {
      const run = await tx.discoveryRun.updateMany({
        where: {
          campaignId: prospect.campaignId,
          runDate: today,
          discoveredCount: { gt: 0 },
        },
        data: { discoveredCount: { decrement: 1 } },
      });
      refunded = run.count > 0;
    }
  });

  return { campaignId: prospect.campaignId, refunded };
}

function fitCampaign(campaign: { name: string; description: string }, icp: Icp): FitCampaign {
  return {
    name: campaign.name,
    description: campaign.description,
    jobTitles: icp.jobTitles,
    industries: icp.industries,
    locations: icp.locations,
    companySize: icp.companySize ?? companySizeRange(icp),
    keywords: icp.keywords,
    exclusions: icp.exclusions,
    productService: icp.productService,
  };
}

function fitCandidate(record: ProviderProspectRecord): FitCandidate {
  return {
    key: record.providerProspectId,
    name: `${record.firstName} ${record.lastName}`.trim(),
    headline: record.headline,
    jobTitle: record.jobTitle,
    company: record.company,
    industry: record.industry,
    location: record.location,
    summary: record.professionalSummary,
    ...(record.recentPosts
      ? {
          postActivity: "checked" as const,
          recentPosts: record.recentPosts.slice(0, FIT_MAX_POSTS).map((post) => ({
            date: post.date,
            text: Array.from(post.text).slice(0, FIT_MAX_POST_CHARS).join(""),
            isRepost: post.isRepost,
          })),
        }
      : {}),
  };
}

/** LinkedIn post lookups in flight at once during one discovery run. */
const POST_FETCH_CONCURRENCY = 3;

/**
 * Time budgets for the slow discovery steps. Each step runs in its own request
 * (maxDuration 300s on the Inngest route); a Unipile call can take ~95s with
 * retries, so new calls stop well before the limit and the step returns what
 * it has.
 */
const SEARCH_BUDGET_MS = 120_000;
const POSTS_BUDGET_MS = 150_000;

/**
 * Reads each candidate's recent LinkedIn posts through the user's linked
 * account and sets `recentPosts` on the record, so the AI can score down
 * people who don't post. A failed lookup leaves the record unchecked (it is
 * not penalised); once LinkedIn asks for a reconnect, the rest are skipped.
 */
async function attachRecentPosts(
  userId: string,
  records: ProviderProspectRecord[],
  deadline = Number.POSITIVE_INFINITY,
) {
  const pending = records.filter((record) => !record.isDemo && record.linkedinProviderId);
  if (pending.length === 0) {
    return { checked: 0, inactive: 0 };
  }
  const accountId = await getLiveUnipileAccountId(userId);
  if (!accountId) {
    return { checked: 0, inactive: 0 };
  }
  let stop = false;
  let checked = 0;
  let inactive = 0;
  await mapWithConcurrency(pending, POST_FETCH_CONCURRENCY, async (record) => {
    // Out of time: the rest stay unchecked, which is not penalised.
    if (stop || Date.now() >= deadline) {
      return;
    }
    try {
      const now = Date.now();
      const posts = await fetchRecentPosts(accountId, record.linkedinProviderId!, now);
      record.recentPosts = posts;
      record.recentPostsFetchedAt = new Date(now).toISOString();
      checked += 1;
      if (posts.length === 0) {
        inactive += 1;
      }
    } catch (error) {
      console.warn(
        `[discovery] could not read posts for ${record.providerProspectId}:`,
        error instanceof Error ? error.message : error,
      );
      // Reconnect needed or the account's request limit hit: the rest would fail too.
      if (error instanceof UnipileError && (error.needsReconnect || error.isRateLimited)) {
        stop = true;
      }
    }
  });
  return { checked, inactive };
}

/** The search record kept on an evaluation, so a later run can add it without searching again. */
function evaluationProfile(record: ProviderProspectRecord): Prisma.InputJsonObject {
  return JSON.parse(JSON.stringify(record)) as Prisma.InputJsonObject;
}

function recordFromEvaluation(profile: Prisma.JsonValue): ProviderProspectRecord {
  return profile as unknown as ProviderProspectRecord;
}

type ScoredCandidate = { record: ProviderProspectRecord; score: number; reasons: string[]; batchId: string };

/**
 * Scores candidates in batches (one AI call per FIT_BATCH_SIZE) and writes an
 * AiScoringBatch row per call. Candidates the model skipped get one retry in a
 * smaller batch; any still missing are left for a later run.
 */
async function scoreCandidates(input: {
  ai: AiProvider;
  userId: string;
  campaignId: string;
  discoveryRunId: string;
  campaign: FitCampaign;
  records: ProviderProspectRecord[];
  /** Called with each batch's results as soon as the batch returns. */
  onScored: (items: ScoredCandidate[]) => Promise<void>;
}): Promise<{ unscored: number; batches: number }> {
  const byKey = new Map(input.records.map((record) => [record.providerProspectId, record]));
  let batches = 0;

  async function runBatch(records: ProviderProspectRecord[]): Promise<string[]> {
    const candidates = records.map(fitCandidate);
    batches += 1;
    let result: FitBatchResult;
    try {
      result = await input.ai.scoreFitBatch(input.campaign, candidates);
    } catch (error) {
      await prisma.aiScoringBatch.create({
        data: {
          userId: input.userId,
          campaignId: input.campaignId,
          discoveryRunId: input.discoveryRunId,
          aiProvider: input.ai.id,
          aiModel: input.ai.model,
          candidateCount: candidates.length,
          status: "failed",
          error: (error instanceof Error ? error.message : String(error)).slice(0, 1000),
        },
      });
      throw error;
    }
    const batch = await prisma.aiScoringBatch.create({
      data: {
        userId: input.userId,
        campaignId: input.campaignId,
        discoveryRunId: input.discoveryRunId,
        aiProvider: result.provider,
        aiModel: result.model,
        candidateCount: candidates.length,
        inputTokens: result.usage?.inputTokens ?? null,
        outputTokens: result.usage?.outputTokens ?? null,
        latencyMs: result.latencyMs,
        status: result.missingKeys.length > 0 ? "partial" : "ok",
      },
    });
    const scored: ScoredCandidate[] = [];
    for (const item of result.results) {
      const record = byKey.get(item.key);
      if (record) {
        scored.push({ record, score: item.score, reasons: item.reasons, batchId: batch.id });
      }
    }
    await input.onScored(scored);
    return result.missingKeys;
  }

  const firstPass = await mapWithConcurrency(
    chunk(input.records, FIT_BATCH_SIZE),
    FIT_BATCH_CONCURRENCY,
    runBatch,
  );
  const missing = firstPass.flat();
  let unscored = 0;
  if (missing.length > 0) {
    const retry = missing.map((key) => byKey.get(key)).filter((r): r is ProviderProspectRecord => Boolean(r));
    for (const group of chunk(retry, Math.max(1, Math.ceil(FIT_BATCH_SIZE / 2)))) {
      unscored += (await runBatch(group)).length;
    }
  }
  return { unscored, batches };
}

/**
 * Automatic discovery passes per chain. When a pass ends short of today's
 * quota and the search has more pages, the background job queues another
 * pass, up to this many. A manual "Discover now" starts a new chain.
 */
export const MAX_DISCOVERY_PASSES = 3;

/** Why a discovery pass stopped instead of queuing another (DiscoveryRun.stopReason). */
export const DISCOVERY_STOP_REASON = {
  quotaMet: "quota_met",
  /** The search has no further pages for this ICP. */
  providerExhausted: "provider_exhausted",
  /** The LinkedIn account's daily search budget is used up. */
  searchBudget: "search_budget",
  /** Still short of the quota after the last allowed pass. */
  passCap: "pass_cap",
} as const;

/** DiscoveryCandidate.status values. */
export const CANDIDATE_STATUS = {
  pending: "pending",
  excluded: "excluded",
  scored: "scored",
  /** The AI skipped them in a batch and in the retry; not picked up again automatically. */
  unscored: "unscored",
} as const;

/** Test hooks: a stub provider or AI instead of the user's configured ones. */
export type DiscoveryOverrides = { provider?: ProspectProvider; ai?: AiProvider };

/** Settings fixed when a pass starts and handed to every later step (JSON-safe). */
export type DiscoveryPlan = {
  runId: string;
  /** Today's pass number for this campaign (DiscoveryRun.passes). */
  pass: number;
  /** Prospects still needed after the qualified backlog; 0 skips the search. */
  shortfall: number;
  dailyLimit: number;
  minMatchScore: number;
  provider: string;
  demo: boolean;
  aiProvider: string;
};

/** Counters from the search, exclusion, post and scoring steps of one pass. */
export type DiscoveryPassStats = {
  searched: boolean;
  /** The search returned no next page. */
  exhausted: boolean;
  /** The LinkedIn account has no search requests left today. */
  budgetExhausted: boolean;
  providerReturned: number;
  excluded: number;
  postsChecked: number;
  inactive: number;
  evaluated: number;
  belowThreshold: number;
  aiBatches: number;
};

export function emptyPassStats(): DiscoveryPassStats {
  return {
    searched: false,
    exhausted: false,
    budgetExhausted: false,
    providerReturned: 0,
    excluded: 0,
    postsChecked: 0,
    inactive: 0,
    evaluated: 0,
    belowThreshold: 0,
    aiBatches: 0,
  };
}

type PassCounters = Omit<DiscoveryPassStats, "searched" | "exhausted" | "budgetExhausted">;

function passCounters(stats: DiscoveryPassStats): PassCounters {
  return {
    providerReturned: stats.providerReturned,
    excluded: stats.excluded,
    postsChecked: stats.postsChecked,
    inactive: stats.inactive,
    evaluated: stats.evaluated,
    belowThreshold: stats.belowThreshold,
    aiBatches: stats.aiBatches,
  };
}

export type DiscoveryResult = PassCounters & {
  dailyLimit: number;
  minMatchScore: number;
  provider: string;
  demo: boolean;
  aiProvider: string;
  added: number;
  prospects: Array<{ id: string; fullName: string; matchScore: number; matchReasons: string[] }>;
  skippedDuplicates: number;
  remainingAfter: number;
  usedToday: number;
  emptyProvider: boolean;
  quotaReached: boolean;
  backlogUsed: number;
  /** Today's pass number; 0 when the quota was already used up. */
  pass: number;
  /** Null when another pass should run. */
  stopReason: string | null;
};

async function loadActiveCampaign(userId: string, campaignId: string) {
  const campaign = await prisma.campaign.findFirst({
    where: { id: campaignId, userId },
  });
  if (!campaign) {
    throw new Error("Campaign not found.");
  }
  if (!campaign.isActive) {
    throw new Error("Campaign is paused.");
  }
  return campaign;
}

// Demo people are scored by the local rules, so fake profiles never cost AI tokens.
function aiFor(demo: boolean, override?: AiProvider) {
  return override ?? (demo ? demoAiProvider : getAiProvider());
}

/** Marks the run failed (with the reason) and rethrows. A retried step that succeeds sets it back. */
async function failRunOnError<T>(runId: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    await prisma.discoveryRun.update({
      where: { id: runId },
      data: {
        status: "failed",
        errorMessage: (error instanceof Error ? error.message : String(error)).slice(0, 1000),
      },
    });
    throw error;
  }
}

function recordFromCandidate(candidate: { rawProfile: Prisma.JsonValue }): ProviderProspectRecord {
  return candidate.rawProfile as unknown as ProviderProspectRecord;
}

/** Pending candidates among `ids`, in the order given (search order). */
async function pendingCandidates(campaignId: string, ids: string[]) {
  const rows = await prisma.discoveryCandidate.findMany({
    where: { id: { in: ids }, campaignId, status: CANDIDATE_STATUS.pending },
  });
  const order = new Map(ids.map((id, index) => [id, index]));
  return rows.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
}

/** Saves the evaluation and links the candidate to it. */
async function settleCandidate(
  candidateId: string,
  status: string,
  evaluation: Parameters<typeof saveEvaluation>[0],
) {
  const evaluationId = await saveEvaluation(evaluation);
  await prisma.discoveryCandidate.update({
    where: { id: candidateId },
    data: { status, evaluationId },
  });
}

/**
 * Pass step 1: checks the campaign and today's quota, starts (or resumes)
 * today's DiscoveryRun and works out how many new candidates are needed after
 * the qualified backlog. Makes no provider or AI call.
 */
export async function prepareDiscovery(
  userId: string,
  campaignId: string,
  overrides: DiscoveryOverrides = {},
): Promise<{ quotaReached: true; result: DiscoveryResult } | { quotaReached: false; plan: DiscoveryPlan }> {
  const campaign = await loadActiveCampaign(userId, campaignId);
  const limit = campaignProspectLimit(campaign.dailyDiscoverLimit, await getUserPlanLimits(userId));
  const provider = overrides.provider ?? (await getProspectProvider(userId));
  const demo = provider.id === "demo";
  const base = {
    dailyLimit: limit,
    minMatchScore: campaign.minMatchScore,
    provider: provider.id,
    demo,
    aiProvider: aiFor(demo, overrides.ai).id,
  };

  // Searches and AI calls cost money, so skip both when today's quota is used up.
  // The last step re-checks the quota under the lock.
  const quotaBefore = await getDiscoveryQuota(userId, campaignId);
  if (quotaBefore.remaining === 0) {
    return {
      quotaReached: true,
      result: {
        ...base,
        ...passCounters(emptyPassStats()),
        added: 0,
        prospects: [],
        skippedDuplicates: 0,
        remainingAfter: 0,
        usedToday: quotaBefore.used,
        emptyProvider: false,
        quotaReached: true,
        backlogUsed: 0,
        pass: 0,
        stopReason: DISCOVERY_STOP_REASON.quotaMet,
      },
    };
  }

  const run = await prisma.discoveryRun.upsert({
    where: { campaignId_runDate: { campaignId, runDate: utcDateOnly() } },
    update: { status: "running", errorMessage: null, stopReason: null, passes: { increment: 1 } },
    create: { campaignId, runDate: utcDateOnly(), discoveredCount: 0, status: "running", passes: 1 },
  });

  // Qualified candidates from earlier runs come first and cost nothing.
  const backlog = await failRunOnError(run.id, () =>
    prisma.prospectEvaluation.count({
      where: {
        campaignId,
        decision: EVALUATION_DECISION.qualified,
        score: { gte: campaign.minMatchScore },
      },
    }),
  );

  return {
    quotaReached: false,
    plan: {
      ...base,
      runId: run.id,
      pass: run.passes,
      shortfall: Math.max(quotaBefore.remaining - backlog, 0),
    },
  };
}

/**
 * Pass step 2: one provider search, resuming from the campaign's cursor. Every
 * new person is saved as a pending DiscoveryCandidate, and the cursor moves on,
 * in one transaction, so a retry or a later step never pays for this search
 * again. Pending candidates left by an earlier failed pass are carried in first.
 * Returns the candidate row ids for the next steps.
 */
export async function searchDiscoveryCandidates(
  userId: string,
  campaignId: string,
  plan: DiscoveryPlan,
  overrides: DiscoveryOverrides = {},
): Promise<{
  candidateIds: string[];
  searched: boolean;
  exhausted: boolean;
  budgetExhausted: boolean;
  providerReturned: number;
}> {
  return failRunOnError(plan.runId, async () => {
    const campaign = await loadActiveCampaign(userId, campaignId);
    const icp = parseIcp(campaign.icp);
    const provider = overrides.provider ?? (await getProspectProvider(userId));

    // Skip people already saved, already scored for this campaign, or discarded anywhere.
    const [existing, seen, leftovers] = await Promise.all([
      prisma.prospect.findMany({
        where: { userId },
        select: { externalId: true, linkedinUrl: true },
      }),
      prisma.prospectEvaluation.findMany({
        where: {
          OR: [{ campaignId }, { userId, decision: EVALUATION_DECISION.discarded }],
        },
        select: { externalId: true },
      }),
      prisma.discoveryCandidate.findMany({
        where: { campaignId, status: CANDIDATE_STATUS.pending },
        select: { id: true, externalId: true, linkedinUrl: true },
        orderBy: { createdAt: "asc" },
      }),
    ]);
    const skipIds = new Set([
      ...existing.map((row) => row.externalId),
      ...seen.map((row) => row.externalId),
    ]);
    const skipUrls = new Set(existing.map((row) => row.linkedinUrl.toLowerCase()));
    const carried = leftovers.filter(
      (row) => !skipIds.has(row.externalId) && !skipUrls.has(row.linkedinUrl.toLowerCase()),
    );

    // Ask for 2x the shortfall: some candidates score below the minimum.
    // The demo provider keeps its wider window.
    const wanted = plan.demo ? 50 : plan.shortfall * 2 - carried.length;
    if (wanted <= 0) {
      return {
        candidateIds: carried.map((row) => row.id),
        searched: false,
        exhausted: false,
        budgetExhausted: false,
        providerReturned: 0,
      };
    }

    // Reserve result pages from the LinkedIn account's daily budget first.
    const budgetAccount = provider.searchAccountId;
    const grantedPages = budgetAccount
      ? await reserveSearchRequests(budgetAccount, MAX_PAGES_PER_RUN)
      : undefined;
    if (grantedPages === 0) {
      console.warn(`[discovery] campaign ${campaignId}: LinkedIn search budget used up for today`);
      return {
        candidateIds: carried.map((row) => row.id),
        searched: false,
        exhausted: false,
        budgetExhausted: true,
        providerReturned: 0,
      };
    }

    const connection = await provider.validateConnection();
    if (!connection.ok && !overrides.provider) {
      throw new Error(connection.message);
    }

    const carriedIds = new Set(carried.map((row) => row.externalId));
    const startedAt = Date.now();
    const search = await provider.searchProspects({
      ...criteriaFromIcp(icp, wanted, campaign.discoveryCursor ?? undefined),
      excludeIds: [...skipIds, ...carriedIds],
      deadline: startedAt + SEARCH_BUDGET_MS,
      maxPages: grantedPages,
    });
    // A failed search keeps its whole reservation: the requests may have been made.
    let budgetExhausted = false;
    if (budgetAccount && grantedPages !== undefined) {
      await releaseSearchRequests(budgetAccount, grantedPages - (search.pageRequests ?? grantedPages));
      budgetExhausted = (await searchRequestsLeft(budgetAccount)) === 0;
    }
    console.info(
      `[discovery] campaign ${campaignId} pass ${plan.pass}: search returned ${search.records.length} in ${Date.now() - startedAt}ms`,
    );

    const fresh = new Map<string, ProviderProspectRecord>();
    for (const record of search.records) {
      if (
        !skipIds.has(record.providerProspectId) &&
        !carriedIds.has(record.providerProspectId) &&
        !skipUrls.has(record.profileUrl.toLowerCase())
      ) {
        fresh.set(record.providerProspectId, record);
      }
    }

    await prisma.$transaction([
      prisma.discoveryCandidate.createMany({
        data: [...fresh.values()].map((record) => ({
          userId,
          campaignId,
          discoveryRunId: plan.runId,
          pass: plan.pass,
          source: record.provider,
          externalId: record.providerProspectId,
          linkedinUrl: record.profileUrl,
          fullName: `${record.firstName} ${record.lastName}`.trim(),
          rawProfile: evaluationProfile(record),
        })),
        // A concurrent pass may have saved the same person first.
        skipDuplicates: true,
      }),
      prisma.campaign.update({
        where: { id: campaignId },
        data: { discoveryCursor: search.nextCursor ?? null },
      }),
    ]);

    const saved = await prisma.discoveryCandidate.findMany({
      where: { campaignId, status: CANDIDATE_STATUS.pending, externalId: { in: [...fresh.keys()] } },
      select: { id: true, externalId: true },
    });
    const order = new Map([...fresh.keys()].map((id, index) => [id, index]));
    saved.sort((a, b) => (order.get(a.externalId) ?? 0) - (order.get(b.externalId) ?? 0));

    return {
      candidateIds: [...carried.map((row) => row.id), ...saved.map((row) => row.id)],
      searched: true,
      exhausted: !search.nextCursor || search.records.length === 0,
      budgetExhausted,
      providerReturned: search.records.length,
    };
  });
}

/**
 * Pass step 3: candidates matching a campaign exclusion are recorded as
 * excluded with no AI call. This only rules people out; nobody becomes a
 * prospect here. Returns the candidate ids left to score.
 */
export async function excludeDiscoveryCandidates(
  userId: string,
  campaignId: string,
  plan: DiscoveryPlan,
  candidateIds: string[],
): Promise<{ toScore: string[]; excluded: number }> {
  return failRunOnError(plan.runId, async () => {
    const campaign = await loadActiveCampaign(userId, campaignId);
    const icp = parseIcp(campaign.icp);
    const toScore: string[] = [];
    let excluded = 0;
    for (const candidate of await pendingCandidates(campaignId, candidateIds)) {
      const record = recordFromCandidate(candidate);
      if (!isExcluded(record, icp)) {
        toScore.push(candidate.id);
        continue;
      }
      excluded += 1;
      await settleCandidate(candidate.id, CANDIDATE_STATUS.excluded, {
        userId,
        campaignId,
        discoveryRunId: plan.runId,
        record,
        score: 0,
        reasons: ["Matches a campaign exclusion."],
        minScore: plan.minMatchScore,
        decision: EVALUATION_DECISION.excluded,
      });
    }
    return { toScore, excluded };
  });
}

/**
 * Pass step 4: reads recent LinkedIn posts for candidates not checked yet and
 * saves them on the candidate, so people who haven't posted in 90 days score low.
 */
export async function checkCandidatePosts(
  userId: string,
  campaignId: string,
  plan: DiscoveryPlan,
  candidateIds: string[],
): Promise<{ checked: number; inactive: number }> {
  return failRunOnError(plan.runId, async () => {
    const candidates = (await pendingCandidates(campaignId, candidateIds)).filter(
      (candidate) => !candidate.postsCheckedAt,
    );
    const records = candidates.map(recordFromCandidate);
    const startedAt = Date.now();
    const activity = await attachRecentPosts(userId, records, startedAt + POSTS_BUDGET_MS);
    console.info(
      `[discovery] campaign ${campaignId} pass ${plan.pass}: posts checked ${activity.checked}/${records.length} in ${Date.now() - startedAt}ms`,
    );
    const updates = candidates.flatMap((candidate, index) => {
      const record = records[index];
      return record.recentPostsFetchedAt
        ? [
            prisma.discoveryCandidate.update({
              where: { id: candidate.id },
              data: {
                rawProfile: evaluationProfile(record),
                postsCheckedAt: new Date(record.recentPostsFetchedAt),
              },
            }),
          ]
        : [];
    });
    if (updates.length > 0) {
      await prisma.$transaction(updates);
    }
    return activity;
  });
}

/**
 * Pass step 5: AI fit scores for pending candidates, one AI call per
 * FIT_BATCH_SIZE. Each batch is saved as it returns, so a failure later never
 * charges for the same person twice; a retry scores only those still pending.
 */
export async function scoreDiscoveryCandidates(
  userId: string,
  campaignId: string,
  plan: DiscoveryPlan,
  candidateIds: string[],
  overrides: DiscoveryOverrides = {},
): Promise<{ evaluated: number; belowThreshold: number; aiBatches: number }> {
  return failRunOnError(plan.runId, async () => {
    const candidates = await pendingCandidates(campaignId, candidateIds);
    if (candidates.length === 0) {
      return { evaluated: 0, belowThreshold: 0, aiBatches: 0 };
    }
    const campaign = await loadActiveCampaign(userId, campaignId);
    const icp = parseIcp(campaign.icp);
    const idByKey = new Map(candidates.map((candidate) => [candidate.externalId, candidate.id]));
    let evaluated = 0;
    let belowThreshold = 0;

    const scoring = await scoreCandidates({
      ai: aiFor(plan.demo, overrides.ai),
      userId,
      campaignId,
      discoveryRunId: plan.runId,
      campaign: fitCampaign(campaign, icp),
      records: candidates.map(recordFromCandidate),
      onScored: async (items) => {
        for (const item of items) {
          const candidateId = idByKey.get(item.record.providerProspectId);
          if (!candidateId) {
            continue;
          }
          evaluated += 1;
          const passed = item.score >= plan.minMatchScore;
          if (!passed) {
            belowThreshold += 1;
          }
          await settleCandidate(candidateId, CANDIDATE_STATUS.scored, {
            userId,
            campaignId,
            discoveryRunId: plan.runId,
            batchId: item.batchId,
            record: item.record,
            score: item.score,
            reasons: item.reasons,
            minScore: plan.minMatchScore,
            decision: passed ? EVALUATION_DECISION.qualified : EVALUATION_DECISION.belowThreshold,
          });
        }
      },
    });

    // Skipped by the AI twice: keep them out of later passes' carried candidates.
    await prisma.discoveryCandidate.updateMany({
      where: { id: { in: candidateIds }, status: CANDIDATE_STATUS.pending },
      data: { status: CANDIDATE_STATUS.unscored },
    });
    return { evaluated, belowThreshold, aiBatches: scoring.batches };
  });
}

/**
 * Pass step 6: adds the best qualified candidates (backlog and new) up to
 * today's quota, then decides whether another pass should run: null
 * stopReason means short of the quota, more search pages exist and
 * `chain.pass` is below `chain.maxPasses`.
 */
export async function finishDiscoveryPass(
  userId: string,
  campaignId: string,
  plan: DiscoveryPlan,
  stats: DiscoveryPassStats,
  chain: { pass: number; maxPasses: number },
): Promise<DiscoveryResult> {
  const added: DiscoveryResult["prospects"] = [];
  let skippedDuplicates = 0;
  let backlogUsed = 0;
  let stopReason: string | null = null;

  await runInteractiveTransaction(async (tx) => {
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtext(${campaignId}))
    `;

    const current = await tx.discoveryRun.findUniqueOrThrow({ where: { id: plan.runId } });
    const remaining = Math.max(plan.dailyLimit - current.discoveredCount, 0);

    const candidates =
      remaining === 0
        ? []
        : await tx.prospectEvaluation.findMany({
            where: {
              campaignId,
              decision: EVALUATION_DECISION.qualified,
              score: { gte: plan.minMatchScore },
            },
            orderBy: [{ score: "desc" }, { createdAt: "asc" }],
            // Extra rows cover duplicates found below.
            take: remaining * 3,
          });

    for (const evaluation of candidates) {
      if (added.length >= remaining) {
        break;
      }
      const normalized = normalizeRecord(recordFromEvaluation(evaluation.rawProfile));
      const duplicate = await tx.prospect.findFirst({
        where: {
          userId,
          OR: [
            { linkedinUrl: normalized.linkedinUrl },
            { provider: normalized.provider, externalId: normalized.externalId },
          ],
        },
        select: { id: true },
      });
      const discarded =
        !duplicate &&
        (await tx.prospectEvaluation.findFirst({
          where: {
            userId,
            externalId: normalized.externalId,
            decision: EVALUATION_DECISION.discarded,
          },
          select: { id: true },
        }));
      if (discarded) {
        // The user deleted this person from another campaign: never add them again.
        await tx.prospectEvaluation.update({
          where: { id: evaluation.id },
          data: { decision: EVALUATION_DECISION.discarded },
        });
        continue;
      }
      if (duplicate) {
        skippedDuplicates += 1;
        await tx.prospectEvaluation.update({
          where: { id: evaluation.id },
          data: { decision: EVALUATION_DECISION.duplicate },
        });
        continue;
      }
      const reasons = Array.isArray(evaluation.reasons)
        ? evaluation.reasons.filter((r): r is string => typeof r === "string")
        : [];
      const created = await tx.prospect.create({
        data: {
          userId,
          campaignId,
          provider: normalized.provider,
          externalId: normalized.externalId,
          linkedinUrl: normalized.linkedinUrl,
          fullName: normalized.fullName,
          firstName: normalized.firstName,
          lastName: normalized.lastName,
          headline: normalized.headline,
          jobTitle: normalized.jobTitle,
          companyName: normalized.companyName,
          companySize: normalized.companySize,
          location: normalized.location,
          industry: normalized.industry,
          summary: normalized.summary,
          linkedinProviderId: normalized.linkedinProviderId,
          ...recentPostsData(recordFromEvaluation(evaluation.rawProfile)),
          matchScore: evaluation.score,
          matchReasons: reasons,
          isDemo: normalized.isDemo,
          rawProfile: normalized.rawProfile,
        },
      });
      await tx.prospectEvaluation.update({
        where: { id: evaluation.id },
        data: { decision: EVALUATION_DECISION.added, prospectId: created.id },
      });
      if (evaluation.discoveryRunId !== plan.runId) {
        backlogUsed += 1;
      }
      added.push({
        id: created.id,
        fullName: created.fullName,
        matchScore: evaluation.score,
        matchReasons: reasons,
      });
    }

    stopReason =
      remaining - added.length <= 0
        ? DISCOVERY_STOP_REASON.quotaMet
        : stats.exhausted
          ? DISCOVERY_STOP_REASON.providerExhausted
          : stats.budgetExhausted
            ? DISCOVERY_STOP_REASON.searchBudget
            : chain.pass >= chain.maxPasses
              ? DISCOVERY_STOP_REASON.passCap
              : null;

    await tx.discoveryRun.update({
      where: { id: plan.runId },
      data: {
        discoveredCount: { increment: added.length },
        status: "completed",
        errorMessage: null,
        stopReason,
      },
    });
  });

  const quota = await getDiscoveryQuota(userId, campaignId);

  return {
    dailyLimit: plan.dailyLimit,
    minMatchScore: plan.minMatchScore,
    provider: plan.provider,
    demo: plan.demo,
    aiProvider: plan.aiProvider,
    ...passCounters(stats),
    added: added.length,
    prospects: added,
    skippedDuplicates,
    remainingAfter: quota.remaining,
    usedToday: quota.used,
    emptyProvider: stats.searched && stats.providerReturned === 0,
    quotaReached: false,
    backlogUsed,
    pass: plan.pass,
    stopReason,
  };
}

/**
 * Runs steps 2-5 of one pass in this process and returns their counters. The
 * background job runs the same steps as separate Inngest steps instead.
 */
async function runPassSteps(
  userId: string,
  campaignId: string,
  plan: DiscoveryPlan,
  overrides: DiscoveryOverrides,
): Promise<DiscoveryPassStats> {
  const stats = emptyPassStats();
  if (plan.shortfall === 0) {
    return stats;
  }
  const search = await searchDiscoveryCandidates(userId, campaignId, plan, overrides);
  stats.searched = search.searched;
  stats.exhausted = search.exhausted;
  stats.budgetExhausted = search.budgetExhausted;
  stats.providerReturned = search.providerReturned;

  const exclusion = await excludeDiscoveryCandidates(userId, campaignId, plan, search.candidateIds);
  stats.excluded = exclusion.excluded;
  if (exclusion.toScore.length === 0) {
    return stats;
  }

  const posts = await checkCandidatePosts(userId, campaignId, plan, exclusion.toScore);
  stats.postsChecked = posts.checked;
  stats.inactive = posts.inactive;

  const scoring = await scoreDiscoveryCandidates(userId, campaignId, plan, exclusion.toScore, overrides);
  stats.evaluated = scoring.evaluated;
  stats.belowThreshold = scoring.belowThreshold;
  stats.aiBatches = scoring.aiBatches;
  return stats;
}

/**
 * One discovery pass for a campaign, run inline (cron route, tests, or when
 * the queue can't be reached). It never chains further passes; the background
 * job does that.
 */
export async function discoverForCampaign(
  userId: string,
  campaignId: string,
  providerOverride?: ProspectProvider,
  aiOverride?: AiProvider,
): Promise<DiscoveryResult> {
  const overrides = { provider: providerOverride, ai: aiOverride };
  const prepared = await prepareDiscovery(userId, campaignId, overrides);
  if (prepared.quotaReached) {
    return prepared.result;
  }
  const stats = await runPassSteps(userId, campaignId, prepared.plan, overrides);
  return finishDiscoveryPass(userId, campaignId, prepared.plan, stats, { pass: 1, maxPasses: 1 });
}

/** Posts read during scoring become the prospect's post cache, so drafting skips a lookup. */
function recentPostsData(record: ProviderProspectRecord) {
  if (!record.recentPosts || !record.recentPostsFetchedAt) {
    return {};
  }
  const fetchedAt = new Date(record.recentPostsFetchedAt);
  if (Number.isNaN(fetchedAt.getTime())) {
    return {};
  }
  return {
    recentPosts: record.recentPosts as unknown as Prisma.InputJsonValue,
    recentPostsFetchedAt: fetchedAt,
  };
}

async function saveEvaluation(input: {
  userId: string;
  campaignId: string;
  discoveryRunId: string;
  batchId?: string;
  record: ProviderProspectRecord;
  score: number;
  reasons: string[];
  minScore: number;
  decision: string;
}): Promise<string> {
  const { record } = input;
  const data = {
    discoveryRunId: input.discoveryRunId,
    batchId: input.batchId ?? null,
    source: record.provider,
    linkedinUrl: record.profileUrl,
    fullName: `${record.firstName} ${record.lastName}`.trim(),
    headline: record.headline || null,
    jobTitle: record.jobTitle || null,
    company: record.company || null,
    location: record.location || null,
    rawProfile: evaluationProfile(record),
    score: input.score,
    reasons: input.reasons,
    minScoreAtEval: input.minScore,
    decision: input.decision,
  };
  const saved = await prisma.prospectEvaluation.upsert({
    where: {
      campaignId_externalId: {
        campaignId: input.campaignId,
        externalId: record.providerProspectId,
      },
    },
    update: data,
    create: {
      ...data,
      userId: input.userId,
      campaignId: input.campaignId,
      externalId: record.providerProspectId,
    },
    select: { id: true },
  });
  return saved.id;
}

/** Summary of AI evaluations for a campaign: today's run and the waiting backlog. */
export async function getEvaluationSummary(userId: string, campaignId: string) {
  const campaign = await prisma.campaign.findFirst({
    where: { id: campaignId, userId },
    select: { minMatchScore: true },
  });
  if (!campaign) {
    throw new Error("Campaign not found.");
  }
  const today = utcDateOnly();
  const [byDecision, backlog, usage] = await Promise.all([
    prisma.prospectEvaluation.groupBy({
      by: ["decision"],
      where: { campaignId, discoveryRun: { runDate: today } },
      _count: { _all: true },
    }),
    prisma.prospectEvaluation.count({
      where: {
        campaignId,
        decision: EVALUATION_DECISION.qualified,
        score: { gte: campaign.minMatchScore },
      },
    }),
    prisma.aiScoringBatch.aggregate({
      where: { campaignId, discoveryRun: { runDate: today } },
      _sum: { inputTokens: true, outputTokens: true },
      _count: { _all: true },
    }),
  ]);
  const count = (decision: string) =>
    byDecision.find((row) => row.decision === decision)?._count._all ?? 0;
  return {
    minMatchScore: campaign.minMatchScore,
    today: {
      evaluated: byDecision.reduce((sum, row) => sum + row._count._all, 0),
      added: count(EVALUATION_DECISION.added),
      qualified: count(EVALUATION_DECISION.qualified),
      belowThreshold: count(EVALUATION_DECISION.belowThreshold),
      excluded: count(EVALUATION_DECISION.excluded),
      aiCalls: usage._count._all,
      inputTokens: usage._sum.inputTokens ?? 0,
      outputTokens: usage._sum.outputTokens ?? 0,
    },
    backlog,
  };
}

/**
 * "Discover now" from the app. Checks the campaign and today's quota right away,
 * then queues the discovery job (search, AI scoring, drafts) in the background,
 * so the user doesn't wait on LinkedIn or the AI. When the queue can't be
 * reached, discovery runs inline as before.
 */
export async function startDiscoveryForCampaign(userId: string, campaignId: string) {
  const campaign = await prisma.campaign.findFirst({
    where: { id: campaignId, userId },
    select: { isActive: true },
  });
  if (!campaign) {
    throw new Error("Campaign not found.");
  }
  if (!campaign.isActive) {
    throw new Error("Campaign is paused.");
  }
  const quota = await getDiscoveryQuota(userId, campaignId);
  if (quota.remaining === 0) {
    return { queued: false as const, quotaReached: true, quota };
  }
  if (await requestCampaignDiscovery(campaignId)) {
    return { queued: true as const, quotaReached: false, quota };
  }
  const result = await discoverForCampaign(userId, campaignId);
  const draftsQueued = await requestDrafts(result.prospects.map((prospect) => prospect.id));
  return { queued: false as const, ...result, draftsQueued };
}

export async function discoverAllActiveCampaigns() {
  // Users on hold are skipped as if their campaigns were paused (spec 006, PAY-6).
  const billing = activeBillingUserWhere();
  const campaigns = await prisma.campaign.findMany({
    where: { isActive: true, ...(billing ? { user: billing } : {}) },
    select: { id: true, userId: true, name: true },
  });
  const results = [];
  for (const campaign of campaigns) {
    try {
      const result = await discoverForCampaign(campaign.userId, campaign.id);
      const draftsQueued = await requestDrafts(
        result.prospects.map((prospect) => prospect.id),
      );
      results.push({ campaignId: campaign.id, name: campaign.name, ...result, draftsQueued });
    } catch (error) {
      results.push({
        campaignId: campaign.id,
        name: campaign.name,
        error: error instanceof Error ? error.message : "Discovery failed",
      });
    }
  }
  return results;
}
