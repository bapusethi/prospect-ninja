import { prisma } from "../src/lib/db";
import { utcDateOnly } from "../src/lib/dates";
import { createCampaign, updateCampaign } from "../src/modules/campaigns/service";
import type { FitBatchResult, FitCampaign, FitCandidate } from "../src/modules/ai/fit";
import type { AiProvider } from "../src/modules/ai/types";
import type { ProviderProspectRecord } from "../src/modules/discovery/types";
import type { CampaignInput } from "../src/modules/campaigns/schema";
import { demoProspectProvider } from "../src/modules/discovery/demoProvider";
import type { ProspectProvider } from "../src/modules/discovery/types";
import {
  checkCandidatePosts,
  deleteProspect,
  discoverForCampaign,
  emptyPassStats,
  excludeDiscoveryCandidates,
  finishDiscoveryPass,
  getDiscoveryQuota,
  getProspect,
  listProspects,
  MAX_DISCOVERY_PASSES,
  prepareDiscovery,
  scoreDiscoveryCandidates,
  searchDiscoveryCandidates,
} from "../src/modules/prospects/service";

const icp: CampaignInput = {
  name: "Discovery QA",
  description: "Campaign used to verify prospect discovery rules.",
  isActive: true,
  dailyDiscoverLimit: 15,
  icp: {
    jobTitles: ["CEO", "Founder", "CTO", "Marketing Director"],
    industries: ["SaaS", "FinTech", "Healthcare"],
    locations: ["Australia", "United States", "United Kingdom"],
    companySize: "11-50",
    keywords: ["software"],
    exclusions: [],
    productService: "Human-approved LinkedIn outreach for B2B teams.",
    tone: "professional",
  },
};

const emptyProvider: ProspectProvider = {
  id: "empty",
  label: "Empty",
  async validateConnection() {
    return { ok: true, message: "ok" };
  },
  async searchProspects() {
    return { records: [] };
  },
  async getProspectDetails() {
    return null;
  },
};

const errorProvider: ProspectProvider = {
  id: "error",
  label: "Error",
  async validateConnection() {
    return { ok: true, message: "ok" };
  },
  async searchProspects() {
    throw new Error("Provider unavailable.");
  },
  async getProspectDetails() {
    return null;
  },
};

// Always use the demo provider here, so a real LinkedIn account never runs searches in tests.
const demo = demoProspectProvider;


function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`FAIL: ${message}`);
  }
}

/** 40 people over 4 pages of 10; cursor "p<n>" fetches page n. Score is encoded in the id. */
function person(n: number): ProviderProspectRecord {
  return {
    provider: "stub-linkedin",
    providerProspectId: `stub-${n}`,
    firstName: `Stub${n}`,
    lastName: "Person",
    headline: `Head of Sales at Company ${n}`,
    jobTitle: "Head of Sales",
    company: `Company ${n}`,
    industry: "",
    location: "Sydney, Australia",
    professionalSummary: "",
    profileUrl: `https://www.linkedin.com/in/stub-person-${n}`,
    isDemo: false,
  };
}

function pagedProvider(log: { cursors: Array<string | undefined> }): ProspectProvider {
  return {
    id: "stub-linkedin",
    label: "Stub LinkedIn",
    async validateConnection() {
      return { ok: true, message: "ok" };
    },
    async searchProspects(criteria) {
      log.cursors.push(criteria.cursor);
      const skip = new Set(criteria.excludeIds ?? []);
      let page = criteria.cursor ? Number(criteria.cursor.slice(1)) : 0;
      const records: ProviderProspectRecord[] = [];
      while (page < 4 && records.length < criteria.limit) {
        for (let i = 0; i < 10; i++) {
          const record = person(page * 10 + i);
          if (!skip.has(record.providerProspectId)) {
            records.push(record);
          }
        }
        page += 1;
      }
      return { records, nextCursor: page < 4 ? `p${page}` : undefined };
    },
    async getProspectDetails() {
      return null;
    },
  };
}

/** Stub AI: person n scores 100 - 2n (n=0 → 100, n=25 → 50, n=39 → 22). */
function stubAi(options: { omit?: Set<string>; junk?: boolean; failOnCall?: number } = {}) {
  const state = { calls: 0, sizes: [] as number[] };
  const ai: AiProvider = {
    id: "stub-ai",
    label: "Stub AI",
    model: "stub-model",
    async generate() {
      throw new Error("not used");
    },
    async scoreFitBatch(_campaign: FitCampaign, candidates: FitCandidate[]): Promise<FitBatchResult> {
      state.calls += 1;
      state.sizes.push(candidates.length);
      if (options.failOnCall === state.calls) {
        throw new Error("AI unavailable.");
      }
      const results = candidates
        .filter((c) => !(options.omit?.has(c.key) && state.calls === 1))
        .map((c) => {
          const n = Number(c.key.replace("stub-", ""));
          return { key: c.key, score: 100 - 2 * n, reasons: [`stub ${n}`] };
        });
      if (options.junk) {
        results.push({ key: "not-a-candidate", score: 99, reasons: [] });
        results.push({ key: candidates[0].key, score: 1, reasons: ["duplicate key"] });
      }
      const { normalizeFitOutput } = await import("../src/modules/ai/fit");
      return {
        ...normalizeFitOutput({ results }, candidates),
        provider: "stub-ai",
        model: "stub-model",
        demo: false,
        usage: { inputTokens: 1000, outputTokens: 100 },
        latencyMs: 5,
      };
    },
  };
  return { ai, state };
}

async function resetToday(campaignId: string) {
  // Simulates the next day: today's run no longer counts against the quota.
  // Move today's run to the day before the campaign's oldest run.
  await prisma.$executeRaw`
    UPDATE "DiscoveryRun"
    SET "runDate" = (SELECT MIN("runDate") FROM "DiscoveryRun" WHERE "campaignId" = ${campaignId}) - 1
    WHERE "campaignId" = ${campaignId} AND "runDate" = ${utcDateOnly()}
  `;
}

async function aiScoringTests(ownerId: string) {
  // UAD-2/3/4: 40 candidates, min score 50, quota 15.
  const log = { cursors: [] as Array<string | undefined> };
  const provider = pagedProvider(log);
  const campaign = await createCampaign(ownerId, { ...icp, name: "AI scoring QA", minMatchScore: 50 });
  assert(campaign.minMatchScore === 50, "min score saved");

  const { ai, state } = stubAi({ junk: true });
  const day1 = await discoverForCampaign(ownerId, campaign.id, provider, ai);
  // limit = 2 x 15 = 30 → 3 pages of 10 → 30 candidates → batches 15 + 15.
  assert(day1.providerReturned === 30, `day1 returned 30, got ${day1.providerReturned}`);
  assert(state.calls === 2 && state.sizes.join(",") === "15,15", `two batch calls, got ${state.sizes}`);
  assert(day1.added === 15, `day1 added 15, got ${day1.added}`);
  assert(day1.evaluated === 30, `evaluated 30, got ${day1.evaluated}`);
  // n=0..25 score >= 50 (26 people); n=26..29 below.
  assert(day1.belowThreshold === 4, `4 below threshold, got ${day1.belowThreshold}`);
  const prospects = await prisma.prospect.findMany({
    where: { campaignId: campaign.id },
    orderBy: { matchScore: "desc" },
  });
  assert(prospects[0].matchScore === 100 && prospects[14].matchScore === 72, "best 15 added, best first");
  assert(prospects.every((p) => p.matchScore >= 50), "no prospect below the minimum");
  const evals = await prisma.prospectEvaluation.findMany({ where: { campaignId: campaign.id } });
  assert(evals.length === 30, `30 evaluation rows, got ${evals.length}`);
  const decisions = (d: string) => evals.filter((e) => e.decision === d).length;
  assert(decisions("added") === 15 && decisions("qualified") === 11 && decisions("below_threshold") === 4,
    `decisions added/qualified/below = ${decisions("added")}/${decisions("qualified")}/${decisions("below_threshold")}`);
  assert(evals.every((e) => e.batchId && e.minScoreAtEval === 50), "every evaluation linked to its batch");
  assert(evals.filter((e) => e.decision === "added").every((e) => e.prospectId), "added rows link the prospect");
  const junkScore = evals.find((e) => e.externalId === "stub-0")?.score;
  assert(junkScore === 100, `duplicate key in AI output ignored, got ${junkScore}`);
  const batches = await prisma.aiScoringBatch.findMany({ where: { campaignId: campaign.id } });
  assert(batches.length === 2 && batches.every((b) => b.inputTokens === 1000 && b.status === "ok"), "batch accounting");
  const saved = await prisma.campaign.findUniqueOrThrow({ where: { id: campaign.id } });
  assert(saved.discoveryCursor === "p3", `cursor saved as p3, got ${saved.discoveryCursor}`);
  // Every search result is kept as a candidate, linked to its evaluation.
  const candidates = await prisma.discoveryCandidate.findMany({ where: { campaignId: campaign.id } });
  assert(candidates.length === 30, `30 candidates saved, got ${candidates.length}`);
  assert(candidates.every((c) => c.status === "scored" && c.evaluationId && c.pass === 1), "candidates scored and linked");
  assert(day1.stopReason === "quota_met" && day1.pass === 1, `day1 stop quota_met, got ${day1.stopReason}`);

  // UAD-5 day 2: the 11 qualified leftovers come first; a search for the
  // shortfall of 4 resumes from the saved cursor; nobody is scored twice.
  await resetToday(campaign.id);
  const second = stubAi();
  const day2 = await discoverForCampaign(ownerId, campaign.id, provider, second.ai);
  assert(log.cursors[1] === "p3", `day2 resumed from p3, got ${log.cursors[1]}`);
  assert(day2.backlogUsed === 11, `11 from backlog, got ${day2.backlogUsed}`);
  // The new page (people 30-39) all score below 50, so only the backlog is added.
  assert(day2.added === 11 && day2.belowThreshold === 10, `day2 added 11, got ${day2.added}`);
  assert(second.state.sizes.join(",") === "10", `only the 10 new people scored, got ${second.state.sizes}`);
  const allEvals = await prisma.prospectEvaluation.count({ where: { campaignId: campaign.id } });
  assert(allEvals === 40, `40 evaluations after day 2, got ${allEvals}`);

  // Day 3: search exhausted (cursor null), backlog empty, nothing new.
  await resetToday(campaign.id);
  const after2 = await prisma.campaign.findUniqueOrThrow({ where: { id: campaign.id } });
  assert(after2.discoveryCursor === null, "exhausted search clears the cursor");
  const third = stubAi();
  const day3 = await discoverForCampaign(ownerId, campaign.id, provider, third.ai);
  assert(day3.added === 0 && third.state.calls === 0, "no re-scoring of evaluated people");

  // Backlog covering the quota skips the search entirely.
  const userB = await freshUser("backlog");
  const campaignB = await createCampaign(userB, { ...icp, name: "AI backlog QA", dailyDiscoverLimit: 5 });
  const logB = { cursors: [] as Array<string | undefined> };
  await discoverForCampaign(userB, campaignB.id, pagedProvider(logB), stubAi().ai);
  await resetToday(campaignB.id);
  const backlogOnly = await discoverForCampaign(userB, campaignB.id, errorProvider, stubAi().ai);
  assert(backlogOnly.added === 5 && backlogOnly.backlogUsed === 5, "backlog alone filled the quota, no search");

  // Editing the description clears the cursor and makes the backlog stale.
  // Run once more after a day so campaign B has a fresh backlog and a cursor.
  await resetToday(campaignB.id);
  await discoverForCampaign(userB, campaignB.id, pagedProvider(logB), stubAi().ai);
  const before = await prisma.prospectEvaluation.count({ where: { campaignId: campaignB.id, decision: "qualified" } });
  assert(before > 0, "campaign B still has qualified candidates");
  await updateCampaign(userB, campaignB.id, { ...icp, name: "AI backlog QA", dailyDiscoverLimit: 5, description: "A different description for new targeting." });
  const staleCount = await prisma.prospectEvaluation.count({ where: { campaignId: campaignB.id, decision: "stale" } });
  const updatedB = await prisma.campaign.findUniqueOrThrow({ where: { id: campaignB.id } });
  assert(staleCount === before && updatedB.discoveryCursor === null, "targeting change: stale backlog, cursor cleared");
  assert(updatedB.minMatchScore === 50, "omitted min score keeps the saved value");

  // A higher minimum adds fewer: min 90 → only n=0..5 qualify.
  const userHigh = await freshUser("high");
  const campaignHigh = await createCampaign(userHigh, { ...icp, name: "AI high bar QA", minMatchScore: 90 });
  const high = await discoverForCampaign(userHigh, campaignHigh.id, pagedProvider({ cursors: [] }), stubAi().ai);
  assert(high.added === 6, `min 90 adds 6, got ${high.added}`);
  // Inline discovery runs one pass: short of the quota with more pages → pass cap.
  assert(high.stopReason === "pass_cap", `inline short pass stops at the cap, got ${high.stopReason}`);

  // Omitted keys get one retry in a smaller batch.
  const userOmit = await freshUser("omit");
  const campaignOmit = await createCampaign(userOmit, { ...icp, name: "AI omit QA", dailyDiscoverLimit: 5 });
  const omitted = stubAi({ omit: new Set(["stub-1", "stub-2"]) });
  await discoverForCampaign(userOmit, campaignOmit.id, pagedProvider({ cursors: [] }), omitted.ai);
  assert(omitted.state.sizes.join(",") === "10,2", `retry batch of the 2 omitted, got ${omitted.state.sizes}`);
  const omitBatches = await prisma.aiScoringBatch.findMany({ where: { campaignId: campaignOmit.id }, orderBy: { createdAt: "asc" } });
  assert(omitBatches[0].status === "partial" && omitBatches[1].status === "ok", "partial batch recorded");

  // An AI failure fails the run, adds nothing and keeps earlier batches.
  const userFail = await freshUser("fail");
  const campaignFail = await createCampaign(userFail, { ...icp, name: "AI fail QA" });
  const failing = stubAi({ failOnCall: 2 });
  let failed = false;
  try {
    await discoverForCampaign(userFail, campaignFail.id, pagedProvider({ cursors: [] }), failing.ai);
  } catch (error) {
    failed = error instanceof Error && error.message === "AI unavailable.";
  }
  assert(failed, "AI failure propagates");
  const failProspects = await prisma.prospect.count({ where: { campaignId: campaignFail.id } });
  const failBatches = await prisma.aiScoringBatch.findMany({ where: { campaignId: campaignFail.id } });
  const failEvals = await prisma.prospectEvaluation.count({ where: { campaignId: campaignFail.id } });
  assert(failProspects === 0, "no prospects after AI failure");
  assert(failBatches.some((b) => b.status === "failed") && failBatches.some((b) => b.status === "ok"), "failed and ok batches recorded");
  assert(failEvals > 0, "evaluations from the successful batch are kept");
  const failRun = await prisma.discoveryRun.findFirstOrThrow({ where: { campaignId: campaignFail.id } });
  assert(failRun.status === "failed", "run marked failed");

  await resumeAfterFailureTests();
  await passChainTests();
  await searchBudgetTests();
}

/** Searches spend from the account's daily budget; an empty budget skips the search and stops the chain. */
async function searchBudgetTests() {
  const { env } = await import("../src/lib/env");
  const { unipileClient } = await import("../src/modules/integrations/unipileClient");
  const { createCachedParameterResolver } = await import("../src/modules/discovery/unipileUsage");
  const accountId = `acc-budget-${Date.now()}`;
  const budget = env.unipileDailySearchBudget;
  const maxPagesSeen: Array<number | undefined> = [];
  const base = pagedProvider({ cursors: [] });
  const budgeted: ProspectProvider = {
    ...base,
    searchAccountId: accountId,
    async searchProspects(criteria) {
      maxPagesSeen.push(criteria.maxPages);
      return { ...(await base.searchProspects(criteria)), pageRequests: 1 };
    },
  };
  const usage = () =>
    prisma.unipileSearchUsage.findUniqueOrThrow({ where: { accountId_day: { accountId, day: utcDateOnly() } } });

  // 3 requests left: the search may use 3 pages, makes 1, and gives 2 back.
  await prisma.unipileSearchUsage.create({ data: { accountId, day: utcDateOnly(), requests: budget - 3 } });
  const userId = await freshUser("budget");
  const campaign = await createCampaign(userId, { ...icp, name: "Budget QA", minMatchScore: 90 });
  const first = await queuedPass(userId, campaign.id, 1, budgeted, stubAi().ai);
  assert(maxPagesSeen[0] === 3, `search limited to the 3 pages left, got ${maxPagesSeen[0]}`);
  assert((await usage()).requests === budget - 2, `1 request spent, 2 released, got ${(await usage()).requests}`);
  assert(first.stopReason === null, `budget left → next pass, got ${first.stopReason}`);

  // Budget used up: no search, and the chain stops with search_budget.
  await prisma.unipileSearchUsage.update({ where: { accountId_day: { accountId, day: utcDateOnly() } }, data: { requests: budget } });
  const blocked = await queuedPass(userId, campaign.id, 2, budgeted, stubAi().ai);
  assert(maxPagesSeen.length === 1, "no search with an empty budget");
  assert(blocked.stopReason === "search_budget", `chain stops on budget, got ${blocked.stopReason}`);
  const run = await prisma.discoveryRun.findFirstOrThrow({ where: { campaignId: campaign.id } });
  assert(run.stopReason === "search_budget", "run records search_budget");

  // Filter lookups are cached across resolvers; only the first costs a request.
  // The cache is shared and permanent, so test values are unique per run.
  const label = `Test City ${Date.now()}`;
  const nowhere = `Nowhere ${Date.now()}`;
  const lookups: string[] = [];
  const realLookup = unipileClient.searchParameters;
  unipileClient.searchParameters = async (_account, type, text) => {
    lookups.push(`${type}:${text}`);
    return text === nowhere ? [] : [{ id: `id-${text}`, name: text }];
  };
  try {
    const lookupAccount = `${accountId}-lookups`;
    const one = createCachedParameterResolver(lookupAccount);
    assert((await one("LOCATION", label)) === `id-${label}`, "first lookup resolves");
    assert((await one("LOCATION", nowhere)) === undefined, "no match → undefined");
    const two = createCachedParameterResolver(lookupAccount);
    assert((await two("LOCATION", label.toUpperCase())) === `id-${label}`, "cached value, case-insensitive");
    assert((await two("LOCATION", nowhere)) === undefined, "no match is cached too");
    assert(lookups.length === 2, `2 Unipile lookups for 4 resolves, got ${lookups.length}`);
    const lookupUsage = await prisma.unipileSearchUsage.findUniqueOrThrow({
      where: { accountId_day: { accountId: lookupAccount, day: utcDateOnly() } },
    });
    assert(lookupUsage.requests === 2, `lookups counted in the budget, got ${lookupUsage.requests}`);
  } finally {
    unipileClient.searchParameters = realLookup;
  }
}

/** Candidates saved by a search survive a failed run; the next run scores them without searching. */
async function resumeAfterFailureTests() {
  const userId = await freshUser("resume");
  const campaign = await createCampaign(userId, { ...icp, name: "Resume QA", dailyDiscoverLimit: 5 });
  const failing = stubAi({ failOnCall: 1 });
  let failed = false;
  try {
    await discoverForCampaign(userId, campaign.id, pagedProvider({ cursors: [] }), failing.ai);
  } catch {
    failed = true;
  }
  assert(failed, "first run fails on the AI call");
  const pending = await prisma.discoveryCandidate.count({ where: { campaignId: campaign.id, status: "pending" } });
  assert(pending === 10, `10 searched candidates kept as pending, got ${pending}`);

  // errorProvider throws if searched: the carried candidates cover the need.
  const second = stubAi();
  const resumed = await discoverForCampaign(userId, campaign.id, errorProvider, second.ai);
  assert(resumed.added === 5 && resumed.providerReturned === 0, `resumed run added 5 without a search, got ${resumed.added}`);
  assert(second.state.sizes.join(",") === "10", `carried 10 scored once, got ${second.state.sizes}`);
  const left = await prisma.discoveryCandidate.count({ where: { campaignId: campaign.id, status: "pending" } });
  assert(left === 0, "no pending candidates left");
  const run = await prisma.discoveryRun.findFirstOrThrow({ where: { campaignId: campaign.id } });
  assert(run.status === "completed" && run.passes === 2, `run completed after 2 passes, got ${run.status}/${run.passes}`);
}

/** Mirrors the background job's steps for one queued pass. */
async function queuedPass(
  userId: string,
  campaignId: string,
  chainPass: number,
  provider: ProspectProvider,
  ai: AiProvider,
) {
  const prepared = await prepareDiscovery(userId, campaignId, { provider, ai });
  if (prepared.quotaReached) {
    return prepared.result;
  }
  const { plan } = prepared;
  const stats = emptyPassStats();
  if (plan.shortfall > 0) {
    const search = await searchDiscoveryCandidates(userId, campaignId, plan, { provider, ai });
    Object.assign(stats, { searched: search.searched, exhausted: search.exhausted, budgetExhausted: search.budgetExhausted, providerReturned: search.providerReturned });
    const exclusion = await excludeDiscoveryCandidates(userId, campaignId, plan, search.candidateIds);
    await checkCandidatePosts(userId, campaignId, plan, exclusion.toScore);
    const scored = await scoreDiscoveryCandidates(userId, campaignId, plan, exclusion.toScore, { provider, ai });
    stats.evaluated = scored.evaluated;
  }
  return finishDiscoveryPass(userId, campaignId, plan, stats, { pass: chainPass, maxPasses: MAX_DISCOVERY_PASSES });
}

/** A short pass asks for another; the chain stops when the search runs out or at the cap. */
async function passChainTests() {
  // Min 90: only people 0-5 qualify. Quota 15.
  const userId = await freshUser("chain");
  const campaign = await createCampaign(userId, { ...icp, name: "Chain QA", minMatchScore: 90 });
  const log = { cursors: [] as Array<string | undefined> };
  const provider = pagedProvider(log);

  const pass1 = await queuedPass(userId, campaign.id, 1, provider, stubAi().ai);
  assert(pass1.added === 6 && pass1.stopReason === null, `pass 1 short → next pass, got ${pass1.added}/${pass1.stopReason}`);
  // Shortfall 9 → asks for 18 from p3; only 10 people are left, so the search ends.
  const pass2 = await queuedPass(userId, campaign.id, 2, provider, stubAi().ai);
  assert(log.cursors[1] === "p3", `pass 2 resumed from p3, got ${log.cursors[1]}`);
  assert(pass2.added === 0 && pass2.stopReason === "provider_exhausted", `pass 2 exhausted, got ${pass2.stopReason}`);
  assert(pass2.pass === 2, `run counts 2 passes, got ${pass2.pass}`);
  const byPass = await prisma.discoveryCandidate.groupBy({ by: ["pass"], where: { campaignId: campaign.id }, _count: { _all: true } });
  const count = (n: number) => byPass.find((row) => row.pass === n)?._count._all ?? 0;
  assert(count(1) === 30 && count(2) === 10, `candidates by pass 30/10, got ${count(1)}/${count(2)}`);
  const run = await prisma.discoveryRun.findFirstOrThrow({ where: { campaignId: campaign.id } });
  assert(run.stopReason === "provider_exhausted" && run.passes === 2, "run records its stop reason");

  // The last allowed pass stops at the cap even when more pages exist.
  const capUser = await freshUser("chain-cap");
  const capCampaign = await createCampaign(capUser, { ...icp, name: "Chain cap QA", minMatchScore: 90 });
  const capped = await queuedPass(capUser, capCampaign.id, MAX_DISCOVERY_PASSES, pagedProvider({ cursors: [] }), stubAi().ai);
  assert(capped.stopReason === "pass_cap", `last pass stops at the cap, got ${capped.stopReason}`);
}

/** Deleting a prospect frees today's slot, and the person is never discovered again. */
async function deleteTests(ownerId: string) {
  const campaign = await createCampaign(ownerId, { ...icp, name: "Delete QA", minMatchScore: 50, dailyDiscoverLimit: 5 });
  const provider = pagedProvider({ cursors: [] });
  const day1 = await discoverForCampaign(ownerId, campaign.id, provider, stubAi().ai);
  assert(day1.added === 5, `added 5, got ${day1.added}`);
  const full = await discoverForCampaign(ownerId, campaign.id, provider, stubAi().ai);
  assert(full.quotaReached, "quota reached before any delete");

  // Delete the best two: their slots come back today.
  const [first, second] = await prisma.prospect.findMany({
    where: { campaignId: campaign.id },
    orderBy: { matchScore: "desc" },
    take: 2,
  });
  await prisma.outreachMessage.create({
    data: { prospectId: first.id, campaignId: campaign.id, status: "draft", body: "hi" },
  });
  const removed = await deleteProspect(ownerId, first.id);
  assert(removed.refunded && removed.quota.remaining === 1, `one slot freed, got ${removed.quota.remaining}`);
  assert((await prisma.outreachMessage.count({ where: { prospectId: first.id } })) === 0, "draft deleted with the prospect");
  await deleteProspect(ownerId, second.id);
  const evals = await prisma.prospectEvaluation.findMany({
    where: { campaignId: campaign.id, externalId: { in: [first.externalId, second.externalId] } },
  });
  assert(evals.length === 2 && evals.every((e) => e.decision === "discarded"), "evaluations marked discarded");

  const refill = await discoverForCampaign(ownerId, campaign.id, provider, stubAi().ai);
  assert(refill.added === 2, `two more discovered after deleting two, got ${refill.added}`);
  const ids = (await prisma.prospect.findMany({ where: { campaignId: campaign.id }, select: { externalId: true } }))
    .map((p) => p.externalId);
  assert(ids.length === 5 && !ids.includes(first.externalId) && !ids.includes(second.externalId), "deleted people not re-added");

  // Another campaign of the same user never adds a discarded person either.
  const other = await createCampaign(ownerId, { ...icp, name: "Delete QA 2", minMatchScore: 50, dailyDiscoverLimit: 15 });
  await discoverForCampaign(ownerId, other.id, pagedProvider({ cursors: [] }), stubAi().ai);
  const otherIds = (await prisma.prospect.findMany({ where: { campaignId: other.id }, select: { externalId: true } }))
    .map((p) => p.externalId);
  assert(!otherIds.includes(first.externalId) && !otherIds.includes(second.externalId), "discarded skipped by other campaigns");

  // A prospect from an earlier day is deleted without changing today's quota.
  const old = await prisma.prospect.findFirstOrThrow({ where: { campaignId: campaign.id } });
  await prisma.prospect.update({ where: { id: old.id }, data: { discoveredAt: new Date(Date.now() - 3 * 86_400_000) } });
  const oldDelete = await deleteProspect(ownerId, old.id);
  assert(!oldDelete.refunded && oldDelete.quota.remaining === 0, "older prospect gives no slot back");

  // Contacted prospects are kept.
  const sent = await prisma.prospect.findFirstOrThrow({ where: { campaignId: campaign.id } });
  await prisma.outreachMessage.create({
    data: { prospectId: sent.id, campaignId: campaign.id, status: "sent", body: "hi" },
  });
  let blocked = false;
  try {
    await deleteProspect(ownerId, sent.id);
  } catch {
    blocked = true;
  }
  assert(blocked, "contacted prospect cannot be deleted");

  // Another user's prospect is not found.
  const stranger = await freshUser("delete-stranger");
  let hidden = false;
  try {
    await deleteProspect(stranger, sent.id);
  } catch (error) {
    hidden = error instanceof Error && error.message === "Prospect not found.";
  }
  assert(hidden, "cannot delete another user's prospect");
}

const scenarioUsers: string[] = [];
/** A fresh user per scenario, so one scenario's prospects never dedupe another's. */
async function freshUser(label: string) {
  const user = await prisma.user.create({
    data: {
      email: `disc-ai-${label}-${Date.now()}-${scenarioUsers.length}@example.com`,
      name: label,
      passwordHash: "test-hash",
    },
  });
  scenarioUsers.push(user.id);
  return user.id;
}

async function main() {
  const suffix = Date.now().toString();
  const owner = await prisma.user.create({
    data: {
      email: `disc-owner-${suffix}@example.com`,
      name: "Owner",
      passwordHash: "test-hash",
    },
  });
  const other = await prisma.user.create({
    data: {
      email: `disc-other-${suffix}@example.com`,
      name: "Other",
      passwordHash: "test-hash",
    },
  });

  const campaign = await createCampaign(owner.id, icp);

  const first = await discoverForCampaign(owner.id, campaign.id, demo);
  if (first.added < 1) {
    throw new Error("Expected demo discovery to store prospects.");
  }
  if (first.added > 15) {
    throw new Error("First discovery exceeded 15 new prospects.");
  }
  const stored = await prisma.prospect.count({
    where: { userId: owner.id, campaignId: campaign.id },
  });
  if (stored !== first.added) {
    throw new Error("Stored prospect count does not match discovery result.");
  }
  const scored = await prisma.prospect.findMany({
    where: { userId: owner.id },
  });
  if (scored.some((row) => row.matchScore <= 0 || !row.isDemo)) {
    throw new Error("Prospects must be demo records with a positive match score.");
  }
  if (
    scored.some(
      (row) =>
        !String(row.summary ?? "").includes("DEMO DATA") &&
        !String(row.summary ?? "").includes("synthetic"),
    )
  ) {
    throw new Error("Demo records must be labelled as synthetic sample data.");
  }

  const retry = await discoverForCampaign(owner.id, campaign.id, demo);
  const afterRetry = await prisma.prospect.count({
    where: { userId: owner.id, campaignId: campaign.id },
  });
  if (afterRetry !== stored) {
    throw new Error("Retry created duplicate prospects.");
  }
  if (retry.added !== 0 && retry.skippedDuplicates < 1 && stored < 15) {
    // If catalog still had unused matches under quota, added could be > 0.
    // When catalog is exhausted or quota filled, added is 0.
  }

  const campaignB = await createCampaign(owner.id, {
    ...icp,
    name: "Discovery QA B",
  });
  await discoverForCampaign(owner.id, campaignB.id, demo);
  const quotaB = await getDiscoveryQuota(owner.id, campaignB.id);
  if (quotaB.used > 15 || quotaB.used + quotaB.remaining !== 15) {
    throw new Error("Quota accounting is incorrect.");
  }

  const hidden = await getProspect(other.id, scored[0]?.id ?? "missing");
  if (hidden) {
    throw new Error("Other user must not read owner prospects.");
  }
  const otherList = await listProspects(other.id);
  if (otherList.total !== 0) {
    throw new Error("Other user list leaked owner prospects.");
  }
  try {
    await discoverForCampaign(other.id, campaign.id, demo);
    throw new Error("Other user was allowed to discover on owner campaign.");
  } catch (error) {
    if (!(error instanceof Error) || error.message !== "Campaign not found.") {
      throw error;
    }
  }

  // Once today's quota is used up, discovery must not call the provider (paid searches).
  // Use the second user, who has no prospects yet, so the demo catalog has no duplicates.
  const campaignOne = await createCampaign(other.id, {
    ...icp,
    name: "Discovery QA quota",
    dailyDiscoverLimit: 1,
  });
  const fill = await discoverForCampaign(other.id, campaignOne.id, demo);
  if (fill.added !== 1) {
    throw new Error("Expected one demo prospect to fill a daily limit of 1.");
  }
  // errorProvider throws if called, so success proves the provider was skipped.
  const skipped = await discoverForCampaign(other.id, campaignOne.id, errorProvider);
  if (!skipped.quotaReached || skipped.added !== 0) {
    throw new Error("A used-up quota must return quotaReached without calling the provider.");
  }

  const campaignEmpty = await createCampaign(owner.id, {
    ...icp,
    name: "Discovery QA empty",
  });
  const empty = await discoverForCampaign(owner.id, campaignEmpty.id, emptyProvider);
  if (empty.added !== 0 || empty.emptyProvider !== true) {
    throw new Error("Empty provider should add nothing.");
  }

  try {
    await discoverForCampaign(owner.id, campaignEmpty.id, errorProvider);
    throw new Error("Error provider should fail.");
  } catch (error) {
    if (!(error instanceof Error) || error.message !== "Provider unavailable.") {
      throw error;
    }
  }

  const campaignC = await createCampaign(owner.id, {
    ...icp,
    name: "Discovery QA concurrent",
  });
  const [a, b] = await Promise.all([
    discoverForCampaign(owner.id, campaignC.id, demo),
    discoverForCampaign(owner.id, campaignC.id, demo),
  ]);
  const concurrentCount = await prisma.prospect.count({
    where: { campaignId: campaignC.id },
  });
  if (concurrentCount > 15) {
    throw new Error("Concurrent discovery exceeded the daily cap.");
  }
  if (a.added + b.added !== concurrentCount) {
    throw new Error("Concurrent totals do not match stored rows.");
  }

  await aiScoringTests(await freshUser("scoring"));
  await deleteTests(await freshUser("delete"));

  await prisma.user.deleteMany({
    where: { id: { in: [owner.id, other.id, ...scenarioUsers] } },
  });
  console.log("Discovery module tests passed.");
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
