import { cron, NonRetriableError } from "inngest";
import { prisma } from "@/lib/db";
import { activeBillingUserWhere, isOnHold } from "@/modules/billing/state";
import { discoverForCampaign } from "@/modules/prospects/service";
import {
  campaignDiscoverRequested,
  draftRequestEvents,
  inngest,
} from "@/inngest/client";

/**
 * Daily at 08:00 UTC: find active campaigns and queue one discovery job per
 * campaign. Mirrors discoverAllActiveCampaigns(), but fans out instead of
 * looping in a single request.
 */
export const scheduleCampaignDiscovery = inngest.createFunction(
  {
    id: "schedule-campaign-discovery",
    triggers: [cron("0 8 * * *")],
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

/**
 * One queued campaign discovery. Null when the owner is on hold (spec 006,
 * PAY-6): the job was queued before the hold, so it makes no Unipile or AI call.
 */
export async function runCampaignDiscovery(campaignId: string) {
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

  try {
    return await discoverForCampaign(campaign.userId, campaignId);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    // Campaign deleted or paused since it was queued: retrying won't help.
    if (message === "Campaign not found." || message === "Campaign is paused.") {
      throw new NonRetriableError(message);
    }
    throw error;
  }
}

/** Runs discovery for one campaign, with retries and limited concurrency. */
export const discoverCampaign = inngest.createFunction(
  {
    id: "discover-campaign",
    triggers: [campaignDiscoverRequested],
    retries: 3,
    // Keep LinkedIn searches and AI scoring load bounded, and never run two
    // discoveries for the same campaign at once (each would pay for its own
    // search and scoring).
    concurrency: [{ limit: 2 }, { key: "event.data.campaignId", limit: 1 }],
  },
  async ({ event, step }) => {
    const { campaignId } = event.data;

    const result = await step.run("discover", () => runCampaignDiscovery(campaignId));
    if (!result) {
      return { skipped: "billing_hold" };
    }

    if (result.prospects.length > 0) {
      await step.sendEvent(
        "queue-draft-generation",
        draftRequestEvents(result.prospects.map((prospect) => prospect.id)),
      );
    }

    return result;
  },
);

export const discoverFunctions = [scheduleCampaignDiscovery, discoverCampaign];
