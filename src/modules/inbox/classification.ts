import { prisma } from "@/lib/db";
import { classifyCompletion } from "@/modules/ai/classifyCompletion";
import { classifyConversation } from "@/modules/ai/classifyThread";
import { usableProductDescription } from "@/modules/ai/facts";
import type { StructuredCompletion } from "@/modules/ai/judge";
import { isOnHold } from "@/modules/billing/state";
import { parseIcp } from "@/modules/campaigns/schema";
import {
  getInboxThread,
  listCampaignThreads,
  membersOfChat,
  threadIdFor,
  type CampaignThread,
} from "@/modules/inbox/service";
import { getUnipileConnection } from "@/modules/integrations/unipileAuth";

/**
 * Spec 012: writes the AI's tags for inbox threads. modules/inbox/service.ts
 * reads them and decides what is shown. Only threads with a campaign are ever
 * sent to the AI (CLS-1), and the user's own status is never touched (CLS-4).
 */

export type ClassifyOutcome =
  | "classified"
  /** The prospect's newest message has been read already; no AI call. */
  | "up_to_date"
  | "no_campaign"
  | "no_messages"
  | "billing_hold"
  | "demo";

/**
 * Tags one conversation as it is now. Throws when the AI call fails, leaving
 * the earlier tags as they were.
 */
export async function classifyThread(
  userId: string,
  memberId: string,
  complete: StructuredCompletion | null = classifyCompletion(),
): Promise<ClassifyOutcome> {
  if (!complete) {
    return "demo";
  }
  if (await isOnHold(userId)) {
    return "billing_hold";
  }
  const threadId = threadIdFor(memberId);
  const thread = await getInboxThread(userId, threadId);
  if (!thread?.lastInboundId) {
    return "no_messages";
  }
  if (!thread.campaignId) {
    return "no_campaign";
  }
  const key = { userId_linkedinProviderId: { userId, linkedinProviderId: memberId } };
  const known = await prisma.inboxThreadClassification.findUnique({
    where: key,
    select: { classifiedMessageId: true },
  });
  if (known?.classifiedMessageId === thread.lastInboundId) {
    return "up_to_date";
  }

  const campaign = await prisma.campaign.findFirstOrThrow({
    where: { id: thread.campaignId, userId },
    select: { name: true, description: true, icp: true },
  });
  const tags = await classifyConversation(
    {
      campaignName: campaign.name,
      offer: usableProductDescription(parseIcp(campaign.icp).productService) ?? (campaign.description.trim() || null),
      messages: thread.messages
        .filter((message) => message.direction !== "connection")
        .map((message) => ({ from: message.direction === "out" ? "us" : "prospect", text: message.text })),
    },
    complete,
  );

  // We may have replied while the AI was reading. Its answer about waiting is then out of date.
  const now = await getInboxThread(userId, threadId);
  const data = {
    interested: tags.interested,
    needsReply: tags.needsReply && !now?.lastFromMe,
    reason: tags.reason,
    model: tags.model,
    classifiedMessageId: thread.lastInboundId,
    classifiedAt: new Date(),
  };
  await prisma.inboxThreadClassification.upsert({
    where: key,
    create: { userId, linkedinProviderId: memberId, ...data },
    update: data,
  });
  return "classified";
}

/**
 * Our own message arrived in this chat: whoever it answers no longer needs a
 * reply (CLS-3). Makes no AI call. Returns the number of tags removed.
 */
export async function recordOurReply(userId: string, chatId: string): Promise<number> {
  const accountId = (await getUnipileConnection(userId))?.externalAccountId;
  if (!accountId) {
    return 0;
  }
  let cleared = 0;
  for (const memberId of await membersOfChat(accountId, chatId)) {
    // They may have written again since; the newest message decides.
    const thread = await getInboxThread(userId, threadIdFor(memberId));
    if (thread?.lastFromMe) {
      const { count } = await prisma.inboxThreadClassification.updateMany({
        where: { userId, linkedinProviderId: memberId, needsReply: true },
        data: { needsReply: false },
      });
      cleared += count;
    }
  }
  return cleared;
}

/** The user's campaign threads, and those whose newest prospect message the AI has not read yet. */
async function findPending(userId: string, accountId: string) {
  const [{ threads, threadIds }, rows] = await Promise.all([
    listCampaignThreads(userId, accountId),
    prisma.inboxThreadClassification.findMany({
      where: { userId },
      select: { linkedinProviderId: true, classifiedMessageId: true },
    }),
  ]);
  const read = new Map(rows.map((row) => [row.linkedinProviderId, row.classifiedMessageId]));
  return {
    total: threads.length,
    pending: threads.filter((thread) => read.get(thread.memberId) !== thread.lastInboundId),
    threadIds,
  };
}

/** Members whose threads need tagging, for the background job behind the admin button (CLS-8). */
export async function pendingMembers(userId: string): Promise<string[]> {
  const accountId = (await getUnipileConnection(userId))?.externalAccountId;
  if (!accountId || (await isOnHold(userId))) {
    return [];
  }
  return (await findPending(userId, accountId)).pending.map((thread) => thread.memberId);
}

export type InboxTagStatus = {
  /** Threads with a campaign. */
  total: number;
  /** Of those, how many still need tagging: one AI call each. */
  remaining: number;
  /** Why the admin button can't be used, or null when it can. */
  disabledReason: string | null;
};

/** What the admin panel shows (CLS-8). Null for an unknown user. */
export async function getInboxTagStatus(userId: string): Promise<InboxTagStatus | null> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
  if (!user) {
    return null;
  }
  const accountId = (await getUnipileConnection(userId))?.externalAccountId;
  if (!accountId) {
    return { total: 0, remaining: 0, disabledReason: "This user has no linked LinkedIn account." };
  }
  const { total, pending } = await findPending(userId, accountId);
  let disabledReason: string | null = null;
  if (await isOnHold(userId)) {
    disabledReason = "This user is on a billing hold.";
  } else if (!classifyCompletion()) {
    disabledReason = "AI is in demo mode, so nothing can be tagged.";
  } else if (pending.length === 0) {
    disabledReason = total === 0 ? "No threads with a campaign." : "Every campaign thread is tagged.";
  }
  return { total, remaining: pending.length, disabledReason };
}

/** AI calls in flight at once in classifyPending. */
const SCRIPT_CONCURRENCY = 3;

export type PendingResult = { thread: CampaignThread; error: string | null };

/**
 * Tags every campaign thread that needs it, across all stored messages (CLS-7).
 * Without `apply` it only lists them. One failure doesn't stop the rest.
 * Used by scripts/classify-inbox.ts.
 */
export async function classifyPending(
  userId: string,
  { threadIds = [], apply = false }: { threadIds?: string[]; apply?: boolean } = {},
  complete: StructuredCompletion | null = classifyCompletion(),
): Promise<PendingResult[]> {
  const accountId = (await getUnipileConnection(userId))?.externalAccountId;
  if (!accountId) {
    throw new Error("This user has no linked LinkedIn account.");
  }
  if (await isOnHold(userId)) {
    throw new Error("This user is on a billing hold.");
  }
  if (apply && !complete) {
    throw new Error("AI is in demo mode, so nothing can be tagged.");
  }
  const found = await findPending(userId, accountId);
  const missing = threadIds.filter((id) => !found.threadIds.has(id));
  if (missing.length > 0) {
    throw new Error(`Not a thread in this user's inbox: ${missing.join(", ")}`);
  }
  const wanted = new Set(threadIds);
  const targets = found.pending.filter((thread) => wanted.size === 0 || wanted.has(thread.threadId));

  const results: PendingResult[] = [];
  for (let i = 0; i < targets.length; i += SCRIPT_CONCURRENCY) {
    results.push(
      ...(await Promise.all(
        targets.slice(i, i + SCRIPT_CONCURRENCY).map(async (thread) => {
          try {
            if (apply) {
              await classifyThread(userId, thread.memberId, complete);
            }
            return { thread, error: null };
          } catch (error) {
            return { thread, error: error instanceof Error ? error.message : String(error) };
          }
        }),
      )),
    );
  }
  return results;
}
