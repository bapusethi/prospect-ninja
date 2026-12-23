import { eventType, Inngest, staticSchema } from "inngest";

export const inngest = new Inngest({ id: "prospect-ninja" });

/**
 * Requests a discovery pass for a single campaign. `pass` counts automatic
 * follow-up passes in a chain (omitted = 1, a fresh chain).
 */
export const campaignDiscoverRequested = eventType(
  "campaign/discover.requested",
  {
    schema: staticSchema<{ campaignId: string; pass?: number }>(),
  },
);

/** Requests an AI outreach draft for a newly discovered prospect. */
export const prospectDraftRequested = eventType("prospect/draft.requested", {
  schema: staticSchema<{ prospectId: string }>(),
});

/** Sends a batch of one user's approved messages in the background (spec 010, PLN-9). */
export const sendRequested = eventType("outreach/send.requested", {
  schema: staticSchema<{
    userId: string;
    /** The Unipile account to send from. */
    accountId: string;
    messageIds: string[];
    /** The messages' sendQueuedAt; one with another value isn't this batch's any more. */
    queuedAt: string;
    /** From the waiting list (PLN-8). */
    resumed: boolean;
  }>(),
});

/** One event per prospect; the id dedupes repeat requests for the same prospect. */
export function draftRequestEvents(prospectIds: string[]) {
  return prospectIds.map((prospectId) =>
    prospectDraftRequested.create(
      { prospectId },
      { id: `draft-${prospectId}` },
    ),
  );
}

/**
 * Queues draft generation for new prospects. Failure to reach Inngest is
 * logged, not thrown: the prospects are already saved and the user can still
 * generate drafts manually.
 */
export async function requestDrafts(prospectIds: string[]): Promise<boolean> {
  if (prospectIds.length === 0) {
    return false;
  }
  try {
    await inngest.send(draftRequestEvents(prospectIds));
    return true;
  } catch (error) {
    console.error("Failed to queue draft generation", error);
    return false;
  }
}

/**
 * Queues a discovery run for one campaign, started from the app. The id
 * dedupes repeat clicks within the same minute. Returns false when Inngest
 * can't be reached, so the caller can run discovery inline instead.
 */
export async function requestCampaignDiscovery(campaignId: string): Promise<boolean> {
  const minute = new Date().toISOString().slice(0, 16);
  try {
    await inngest.send(
      campaignDiscoverRequested.create(
        { campaignId },
        { id: `discover-manual-${campaignId}-${minute}` },
      ),
    );
    return true;
  } catch (error) {
    console.error("Failed to queue campaign discovery", error);
    return false;
  }
}
