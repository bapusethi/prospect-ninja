import { cron } from "inngest";
import { inngest, sendRequested } from "@/inngest/client";
import { prisma } from "@/lib/db";
import { isOnHold } from "@/modules/billing/state";
import { getLiveUnipileAccountId } from "@/modules/integrations/service";
import { checkInvitation, clearPendingSends, takeSendTurn } from "@/modules/limits/invitations";
import { MESSAGE_STATUS } from "@/modules/outreach/constants";
import { resumeWaitingMessages } from "@/modules/outreach/sendQueue";
import { sendMessage } from "@/modules/outreach/service";

export type QueuedSend = {
  userId: string;
  accountId: string;
  messageId: string;
  /** The message's sendQueuedAt when it was queued. A different value: it was taken out or queued again. */
  queuedAt: string;
  resumed?: boolean;
};

/** The message if it is still queued by this job and its owner may still send, else null. */
async function stillQueued({ userId, accountId, messageId, queuedAt }: QueuedSend) {
  const message = await prisma.outreachMessage.findFirst({
    where: {
      id: messageId,
      campaign: { userId },
      status: MESSAGE_STATUS.approved,
      sendQueuedAt: new Date(queuedAt),
    },
    select: { id: true, approvedAt: true },
  });
  if (!message) {
    return null;
  }
  // On hold (PAY-6), or LinkedIn disconnected or replaced: everything goes back to the user.
  if ((await getLiveUnipileAccountId(userId)) !== accountId || (await isOnHold(userId))) {
    await clearPendingSends(userId);
    return null;
  }
  return message;
}

/**
 * Before each queued send: when it may start, or null to skip it. A message
 * from the waiting list that still has to wait is put back without a call to
 * Unipile.
 */
export async function prepareQueuedSend(input: QueuedSend): Promise<string | null> {
  const message = await stillQueued(input);
  if (!message) {
    return null;
  }
  if (input.resumed) {
    const wait = await checkInvitation(input.accountId, input.userId, message.approvedAt);
    if (wait) {
      await prisma.outreachMessage.updateMany({
        where: { id: message.id, sendQueuedAt: new Date(input.queuedAt) },
        data: { sendQueuedAt: null, sendAfter: wait.until, sendWaitReason: wait.reason },
      });
      return null;
    }
  }
  return (await takeSendTurn(input.accountId)).toISOString();
}

/**
 * Sends one queued message through sendMessage. Never throws once the send may
 * have started, so Inngest doesn't retry it; a retried step finds the message
 * no longer queued and does nothing (PLN-9).
 */
export async function runQueuedSend(input: QueuedSend) {
  if (!(await stillQueued(input))) {
    return { outcome: "skipped" };
  }
  try {
    const message = await sendMessage(input.userId, input.messageId, {
      queuedAt: new Date(input.queuedAt),
      accountId: input.accountId,
    });
    return { outcome: message.sendWaitReason ?? message.status };
  } catch (error) {
    // The reason is in the message's audit log; make sure it isn't left as "Sending…".
    await prisma.outreachMessage.updateMany({
      where: { id: input.messageId, sendQueuedAt: new Date(input.queuedAt) },
      data: { sendQueuedAt: null },
    });
    return { outcome: "error", error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * PLN-9: a batch of one user's messages, in order. Each send first reserves its
 * turn in the database: Inngest's concurrency limit doesn't count sleeping
 * runs, so it can't keep two batches for one account apart by itself.
 */
export const sendQueuedMessages = inngest.createFunction(
  {
    id: "send-queued-messages",
    triggers: [sendRequested],
    retries: 3,
    concurrency: { key: "event.data.accountId", limit: 1 },
  },
  async ({ event, step }) => {
    const { userId, accountId, messageIds, queuedAt, resumed } = event.data;
    const results: Record<string, number> = {};
    for (const messageId of messageIds) {
      const input = { userId, accountId, messageId, queuedAt, resumed };
      const startAt = await step.run(`prepare-${messageId}`, () => prepareQueuedSend(input));
      let outcome = "skipped";
      if (startAt) {
        await step.sleepUntil(`wait-${messageId}`, new Date(startAt));
        ({ outcome } = await step.run(`send-${messageId}`, () => runQueuedSend(input)));
      }
      results[outcome] = (results[outcome] ?? 0) + 1;
    }
    return results;
  },
);

/** PLN-8: hourly, just after the hour because the daily limit starts again at 00:00 UTC. */
export const resumeWaiting = inngest.createFunction(
  {
    id: "resume-waiting-messages",
    name: "outreach/resume-waiting",
    triggers: [cron("5 * * * *")],
    retries: 3,
    concurrency: { limit: 1 },
  },
  async ({ step }) => step.run("resume", () => resumeWaitingMessages()),
);

export const sendFunctions = [sendQueuedMessages, resumeWaiting];
