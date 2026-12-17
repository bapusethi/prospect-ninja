import { Prisma } from "@prisma/client";
import { prisma, runInteractiveTransaction } from "@/lib/db";
import { utcDateOnly } from "@/lib/dates";
import { requestCampaignDiscovery, requestDrafts } from "@/inngest/client";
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
  DAILY_PROSPECT_LIMIT,
  parseIcp,
  type Icp,
} from "@/modules/campaigns/schema";
import { getProspectProvider } from "@/modules/discovery";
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
  const limit = Math.min(campaign.dailyDiscoverLimit, DAILY_PROSPECT_LIMIT);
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
            generationStatus: true,
            aiProvider: true,
            body: true,
            originalBody: true,
          },
          take: 1,
        },
      },
      orderBy: [{ matchScore: "desc" }, { discoveredAt: "desc" }],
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

  const quota = await getDiscoveryQuota(userId, prospect.campaignId);
  return { deleted: true, refunded, quota };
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
 * Reads each candidate's recent LinkedIn posts through the user's linked
 * account and sets `recentPosts` on the record, so the AI can score down
 * people who don't post. A failed lookup leaves the record unchecked (it is
 * not penalised); once LinkedIn asks for a reconnect, the rest are skipped.
 */
async function attachRecentPosts(userId: string, records: ProviderProspectRecord[]) {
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
    if (stop) {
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
      if (error instanceof UnipileError && error.needsReconnect) {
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

export async function discoverForCampaign(
  userId: string,
  campaignId: string,
  providerOverride?: ProspectProvider,
  aiOverride?: AiProvider,
) {
  const campaign = await prisma.campaign.findFirst({
    where: { id: campaignId, userId },
  });
  if (!campaign) {
    throw new Error("Campaign not found.");
  }
  if (!campaign.isActive) {
    throw new Error("Campaign is paused.");
  }

  const limit = Math.min(campaign.dailyDiscoverLimit, DAILY_PROSPECT_LIMIT);
  const minScore = campaign.minMatchScore;
  const runDate = utcDateOnly();
  const provider = providerOverride ?? (await getProspectProvider(userId));
  const demo = provider.id === "demo";
  // Demo people are scored by the local rules, so fake profiles never cost AI tokens.
  const ai = aiOverride ?? (demo ? demoAiProvider : getAiProvider());
  const icp = parseIcp(campaign.icp);

  const baseResult = {
    dailyLimit: limit,
    minMatchScore: minScore,
    provider: provider.id,
    demo,
    aiProvider: ai.id,
  };

  // Searches and AI calls cost money, so skip both when today's quota is used up.
  // The transaction below re-checks the quota under the lock.
  const quotaBefore = await getDiscoveryQuota(userId, campaignId);
  if (quotaBefore.remaining === 0) {
    return {
      ...baseResult,
      added: 0,
      prospects: [],
      skippedDuplicates: 0,
      remainingAfter: 0,
      usedToday: quotaBefore.used,
      providerReturned: 0,
      emptyProvider: false,
      quotaReached: true,
      evaluated: 0,
      belowThreshold: 0,
      excluded: 0,
      backlogUsed: 0,
      aiBatches: 0,
      postsChecked: 0,
      inactive: 0,
    };
  }

  const run = await prisma.discoveryRun.upsert({
    where: { campaignId_runDate: { campaignId, runDate } },
    update: { status: "running", errorMessage: null },
    create: { campaignId, runDate, discoveredCount: 0, status: "running" },
  });

  let providerReturned = 0;
  let evaluated = 0;
  let belowThreshold = 0;
  let excluded = 0;
  let aiBatches = 0;
  let postsChecked = 0;
  let inactive = 0;
  let searched = false;
  let nextCursor: string | undefined;

  try {
    // 1. Qualified candidates from earlier runs come first and cost nothing.
    const backlog = await prisma.prospectEvaluation.count({
      where: {
        campaignId,
        decision: EVALUATION_DECISION.qualified,
        score: { gte: minScore },
      },
    });
    const shortfall = Math.max(quotaBefore.remaining - backlog, 0);

    if (shortfall > 0) {
      const connection = await provider.validateConnection();
      if (!connection.ok && !providerOverride) {
        throw new Error(connection.message);
      }

      // 2. Search, skipping people already saved or already scored for this campaign.
      const [existing, seen] = await Promise.all([
        prisma.prospect.findMany({
          where: { userId },
          select: { externalId: true, linkedinUrl: true },
        }),
        prisma.prospectEvaluation.findMany({
          // This campaign's evaluations, plus people the user discarded anywhere.
          where: {
            OR: [
              { campaignId },
              { userId, decision: EVALUATION_DECISION.discarded },
            ],
          },
          select: { externalId: true },
        }),
      ]);
      const skipIds = new Set([
        ...existing.map((row) => row.externalId),
        ...seen.map((row) => row.externalId),
      ]);
      const skipUrls = new Set(existing.map((row) => row.linkedinUrl.toLowerCase()));

      const search = await provider.searchProspects({
        // Ask for 2x the shortfall: some candidates score below the minimum.
        // The demo provider keeps its wider window.
        ...criteriaFromIcp(icp, demo ? 50 : shortfall * 2, campaign.discoveryCursor ?? undefined),
        excludeIds: [...skipIds],
      });
      searched = true;
      nextCursor = search.nextCursor;
      providerReturned = search.records.length;

      const fresh = search.records.filter(
        (record) =>
          !skipIds.has(record.providerProspectId) &&
          !skipUrls.has(record.profileUrl.toLowerCase()),
      );

      // 3. Hard exclusions are recorded without an AI call.
      const toScore: ProviderProspectRecord[] = [];
      for (const record of fresh) {
        if (isExcluded(record, icp)) {
          excluded += 1;
          await saveEvaluation({
            userId,
            campaignId,
            discoveryRunId: run.id,
            record,
            score: 0,
            reasons: ["Matches a campaign exclusion."],
            minScore,
            decision: EVALUATION_DECISION.excluded,
          });
        } else {
          toScore.push(record);
        }
      }

      // 4. Recent LinkedIn posts: people who haven't posted in 90 days score low.
      if (toScore.length > 0) {
        const activity = await attachRecentPosts(userId, toScore);
        postsChecked = activity.checked;
        inactive = activity.inactive;
      }

      // 5. AI fit scores, in bulk. Each batch is written as it finishes, so a
      //    failure later in the run never charges for the same person twice.
      if (toScore.length > 0) {
        const scoring = await scoreCandidates({
          ai,
          userId,
          campaignId,
          discoveryRunId: run.id,
          campaign: fitCampaign(campaign, icp),
          records: toScore,
          onScored: async (items) => {
            for (const item of items) {
              evaluated += 1;
              const passed = item.score >= minScore;
              if (!passed) {
                belowThreshold += 1;
              }
              await saveEvaluation({
                userId,
                campaignId,
                discoveryRunId: run.id,
                batchId: item.batchId,
                record: item.record,
                score: item.score,
                reasons: item.reasons,
                minScore,
                decision: passed ? EVALUATION_DECISION.qualified : EVALUATION_DECISION.belowThreshold,
              });
            }
          },
        });
        aiBatches = scoring.batches;
      }
    }
  } catch (error) {
    await prisma.discoveryRun.update({
      where: { id: run.id },
      data: {
        status: "failed",
        errorMessage: (error instanceof Error ? error.message : String(error)).slice(0, 1000),
      },
    });
    throw error;
  }

  // 6. Add the best qualified candidates (backlog and new) up to today's quota.
  const added: Array<{
    id: string;
    fullName: string;
    matchScore: number;
    matchReasons: string[];
  }> = [];
  let skippedDuplicates = 0;
  let backlogUsed = 0;

  await runInteractiveTransaction(async (tx) => {
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtext(${campaignId}))
    `;

    const current = await tx.discoveryRun.findUniqueOrThrow({ where: { id: run.id } });
    const remaining = Math.max(limit - current.discoveredCount, 0);

    if (searched) {
      await tx.campaign.update({
        where: { id: campaignId },
        data: { discoveryCursor: nextCursor ?? null },
      });
    }

    const candidates =
      remaining === 0
        ? []
        : await tx.prospectEvaluation.findMany({
            where: {
              campaignId,
              decision: EVALUATION_DECISION.qualified,
              score: { gte: minScore },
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
      if (evaluation.discoveryRunId !== run.id) {
        backlogUsed += 1;
      }
      added.push({
        id: created.id,
        fullName: created.fullName,
        matchScore: evaluation.score,
        matchReasons: reasons,
      });
    }

    await tx.discoveryRun.update({
      where: { id: run.id },
      data: {
        discoveredCount: { increment: added.length },
        status: "completed",
      },
    });
  });

  const quota = await getDiscoveryQuota(userId, campaignId);

  return {
    ...baseResult,
    added: added.length,
    prospects: added,
    skippedDuplicates,
    remainingAfter: quota.remaining,
    usedToday: quota.used,
    providerReturned,
    emptyProvider: searched && providerReturned === 0,
    quotaReached: false,
    evaluated,
    belowThreshold,
    excluded,
    backlogUsed,
    aiBatches,
    postsChecked,
    inactive,
  };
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
}) {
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
  await prisma.prospectEvaluation.upsert({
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
  });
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
