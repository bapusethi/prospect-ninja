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

/** A prospect wrote: tag their conversation (spec 012, CLS-6). */
export const inboxClassifyRequested = eventType("inbox/classify.requested", {
  schema: staticSchema<{
    userId: string;
    /** LinkedIn provider id of the prospect. */
    memberId: string;
  }>(),
});

/** We wrote in this chat. Its payload doesn't say to whom (spec 012, CLS-3). */
export const inboxReplyRecorded = eventType("inbox/reply.recorded", {
  schema: staticSchema<{ userId: string; chatId: string }>(),
});

/** Tag all of a user's campaign threads that need it (spec 012, CLS-8). */
export const inboxClassifyAllRequested = eventType("inbox/classify-all.requested", {
  schema: staticSchema<{ userId: string }>(),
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
 * Queues the inbox job for a new LinkedIn message, theirs or ours. Failure is
 * logged, not thrown: the message is saved, and the prospect's next message or
 * a manual run picks the thread up.
 */
export async function requestInboxUpdate(
  message: { userId: string; memberId: string } | { userId: string; chatId: string },
): Promise<boolean> {
  try {
    await inngest.send(
      "memberId" in message ? inboxClassifyRequested.create(message) : inboxReplyRecorded.create(message),
    );
    return true;
  } catch (error) {
    console.error("Failed to queue inbox tagging", error);
    return false;
  }
}

/** Queues tagging of all of a user's campaign threads. Returns false when Inngest can't be reached. */
export async function requestInboxClassifyAll(userId: string): Promise<boolean> {
  try {
    await inngest.send(inboxClassifyAllRequested.create({ userId }));
    return true;
  } catch (error) {
    console.error("Failed to queue inbox tagging for a user", error);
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
