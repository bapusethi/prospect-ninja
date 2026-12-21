import { cron, NonRetriableError, RetryAfterError } from "inngest";
import { prisma } from "@/lib/db";
import { activeBillingUserWhere, isOnHold } from "@/modules/billing/state";
import { chunk, FIT_BATCH_SIZE } from "@/modules/ai/fit";
import { UnipileError } from "@/modules/integrations/unipileClient";
import {
  checkCandidatePosts,
  emptyPassStats,
  excludeDiscoveryCandidates,
  finishDiscoveryPass,
  MAX_DISCOVERY_PASSES,
  prepareDiscovery,
  scoreDiscoveryCandidates,
  searchDiscoveryCandidates,
} from "@/modules/prospects/service";
import {
  campaignDiscoverRequested,
  draftRequestEvents,
  inngest,
} from "@/inngest/client";

/**
 * Daily at 2 pm Sydney time (follows daylight saving): find active campaigns and queue one discovery job per
 * campaign. Mirrors discoverAllActiveCampaigns(), but fans out instead of
 * looping in a single request.
 */
export const scheduleCampaignDiscovery = inngest.createFunction(
  {
    id: "schedule-campaign-discovery",
    triggers: [cron("TZ=Australia/Sydney 0 14 * * *")],
  },
  async ({ step }) => {
    // Users on hold are skipped as if their campaigns were paused (PAY-6).
    const campaigns = await step.run("load-active-campaigns", async () => {
      const billing = activeBillingUserWhere();
      return prisma.campaign.findMany({
        where: { isActive: true, ...(billing ? { user: billing } : {}) },
        select: { id: true },
      });
    });

    if (campaigns.length === 0) {
      return { queued: 0 };
    }

    // Event ids are deduplicated by Inngest, so a re-run on the same day
    // does not queue a campaign twice.
    const day = new Date().toISOString().slice(0, 10);
    await step.sendEvent(
      "queue-campaign-discovery",
      campaigns.map((campaign) =>
        campaignDiscoverRequested.create(
          { campaignId: campaign.id },
          { id: `discover-${campaign.id}-${day}` },
        ),
      ),
    );

    return { queued: campaigns.length };
  },
);

// Errors that will fail the same way on every retry: the campaign was deleted
// or paused after this pass was queued.
const PERMANENT_ERRORS = ["Campaign not found.", "Campaign is paused."];

/** Retry wait when LinkedIn rate-limits the account without saying for how long. */
const DEFAULT_RATE_LIMIT_WAIT_MS = 60 * 60 * 1000;

/**
 * Maps step errors to Inngest retry behaviour: permanent errors stop the run;
 * a LinkedIn rate limit retries the step once the limit resets, instead of
 * spending the step's retries (and more requests) straight away.
 */
async function failFastOnPermanent<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (PERMANENT_ERRORS.includes(message)) {
      throw new NonRetriableError(message);
    }
    if (error instanceof UnipileError && error.isRateLimited) {
      // A minute's margin past the reset.
      const wait = (error.retryAfterMs ?? DEFAULT_RATE_LIMIT_WAIT_MS) + 60_000;
      throw new RetryAfterError("LinkedIn request limit reached for this account.", wait, {
        cause: error,
      });
    }
    throw error;
  }
}

/**
 * First step of a queued pass. Null when the owner is on hold (spec 006,
 * PAY-6): the pass was queued before the hold, so it makes no Unipile or AI call.
 */
export async function prepareCampaignDiscovery(campaignId: string) {
  // The owner is always the campaign's userId, so look it up rather
  // than requiring callers to pass it.
  const campaign = await prisma.campaign.findUnique({
    where: { id: campaignId },
    select: { userId: true },
  });
  if (!campaign) {
    throw new NonRetriableError("Campaign not found.");
  }
  if (await isOnHold(campaign.userId)) {
    return null;
  }
  const prepared = await failFastOnPermanent(() => prepareDiscovery(campaign.userId, campaignId));
  return { userId: campaign.userId, prepared };
}

/**
 * One discovery pass for one campaign, as separate steps so each gets its own
 * request (and timeout) and a retry resumes at the failed step: prepare →
 * search (candidates saved) → exclude → posts → one step per AI batch → add
 * prospects. A pass that ends short of the quota, with more search pages,
 * queues the next pass, up to MAX_DISCOVERY_PASSES.
 */
export const discoverCampaign = inngest.createFunction(
  {
    id: "discover-campaign",
    triggers: [campaignDiscoverRequested],
    retries: 3,
    // Keep LinkedIn searches and AI scoring load bounded, and never run two
    // passes for the same campaign at once (each would pay for its own
    // search and scoring). A queued next pass waits for this one to finish.
    concurrency: [{ limit: 2 }, { key: "event.data.campaignId", limit: 1 }],
  },
  async ({ event, step, runId }) => {
    const { campaignId } = event.data;
    const chainPass = event.data.pass ?? 1;

    const start = await step.run("prepare", () => prepareCampaignDiscovery(campaignId));
    if (!start) {
      return { skipped: "billing_hold" };
    }
    if (start.prepared.quotaReached) {
      return start.prepared.result;
    }
    const { userId } = start;
    const { plan } = start.prepared;
    const stats = emptyPassStats();

    if (plan.shortfall > 0) {
      const search = await step.run("search", () =>
        failFastOnPermanent(() => searchDiscoveryCandidates(userId, campaignId, plan)),
      );
      stats.searched = search.searched;
      stats.exhausted = search.exhausted;
      stats.budgetExhausted = search.budgetExhausted;
      stats.providerReturned = search.providerReturned;

      const exclusion = await step.run("exclude", () =>
        failFastOnPermanent(() =>
          excludeDiscoveryCandidates(userId, campaignId, plan, search.candidateIds),
        ),
      );
      stats.excluded = exclusion.excluded;

      if (exclusion.toScore.length > 0) {
        const posts = await step.run("posts", () =>
          failFastOnPermanent(() => checkCandidatePosts(userId, campaignId, plan, exclusion.toScore)),
        );
        stats.postsChecked = posts.checked;
        stats.inactive = posts.inactive;

        // One step per AI call, run in parallel.
        const batches = await Promise.all(
          chunk(exclusion.toScore, FIT_BATCH_SIZE).map((ids, index) =>
            step.run(`score-batch-${index + 1}`, () =>
              failFastOnPermanent(() => scoreDiscoveryCandidates(userId, campaignId, plan, ids)),
            ),
          ),
        );
        for (const batch of batches) {
          stats.evaluated += batch.evaluated;
          stats.belowThreshold += batch.belowThreshold;
          stats.aiBatches += batch.aiBatches;
        }
      }
    }

    const result = await step.run("add-prospects", () =>
      failFastOnPermanent(() =>
        finishDiscoveryPass(userId, campaignId, plan, stats, {
          pass: chainPass,
          maxPasses: MAX_DISCOVERY_PASSES,
        }),
      ),
    );

    if (result.prospects.length > 0) {
      await step.sendEvent(
        "queue-draft-generation",
        draftRequestEvents(result.prospects.map((prospect) => prospect.id)),
      );
    }

    if (result.stopReason === null) {
      // Keyed on this run, so a retried run never queues two next passes.
      await step.sendEvent(
        "queue-next-pass",
        campaignDiscoverRequested.create(
          { campaignId, pass: chainPass + 1 },
          { id: `discover-next-${campaignId}-${runId}` },
        ),
      );
    }

    return result;
  },
);

export const discoverFunctions = [scheduleCampaignDiscovery, discoverCampaign];
