import { sendRequested, inngest } from "@/inngest/client";
import { prisma } from "@/lib/db";
import { isOnHold } from "@/modules/billing/state";
import { getLiveUnipileAccountId } from "@/modules/integrations/service";
import { WAITING_REASONS } from "@/modules/limits/invitationText";
import { checkInvitation, clearPendingSends } from "@/modules/limits/invitations";
import { MESSAGE_STATUS } from "@/modules/outreach/constants";

/** Spec 010: background sends (PLN-9) and the waiting list (PLN-8). */

/** Messages per event, well under Inngest's limit of steps per run. */
const BATCH_SIZE = 100;
/** A send still queued after this long was lost: it goes back to the user (or the waiting list). */
const LOST_AFTER_MS = 12 * 60 * 60 * 1000;

/**
 * Marks approved messages as queued and hands them to the background job, in
 * the given order. Returns false when Inngest can't be reached; the messages
 * are then no longer queued. `resumed`: they come from the waiting list, so
 * they are known to be connection requests.
 */
export async function queueSends(
  userId: string,
  accountId: string,
  messageIds: string[],
  options: { resumed?: boolean; now?: Date } = {},
): Promise<boolean> {
  if (messageIds.length === 0) {
    return true;
  }
  const { resumed = false, now = new Date() } = options;
  await prisma.outreachMessage.updateMany({
    where: { id: { in: messageIds }, status: MESSAGE_STATUS.approved },
    data: { sendQueuedAt: now },
  });
  try {
    const events = [];
    for (let start = 0; start < messageIds.length; start += BATCH_SIZE) {
      events.push(
        sendRequested.create({
          userId,
          accountId,
          messageIds: messageIds.slice(start, start + BATCH_SIZE),
          queuedAt: now.toISOString(),
          resumed,
        }),
      );
    }
    await inngest.send(events);
    return true;
  } catch (error) {
    console.error("Failed to queue sends", error);
    await prisma.outreachMessage.updateMany({
      where: { id: { in: messageIds }, sendQueuedAt: now },
      data: { sendQueuedAt: null },
    });
    return false;
  }
}

/**
 * Hourly: queues waiting messages whose time has come, oldest approval first,
 * as many as the limits allow. Users on hold or without a working LinkedIn
 * account get theirs back instead.
 */
export async function resumeWaitingMessages(now = new Date()) {
  const lost = await prisma.outreachMessage.updateMany({
    where: { sendQueuedAt: { lt: new Date(now.getTime() - LOST_AFTER_MS) } },
    data: { sendQueuedAt: null },
  });

  const waiting = await prisma.outreachMessage.findMany({
    where: { status: MESSAGE_STATUS.approved, sendWaitReason: { in: WAITING_REASONS } },
    select: {
      id: true,
      approvedAt: true,
      sendAfter: true,
      sendQueuedAt: true,
      campaign: { select: { userId: true } },
    },
    orderBy: { approvedAt: "asc" },
  });
  const byUser = new Map<string, typeof waiting>();
  for (const message of waiting) {
    const { userId } = message.campaign;
    byUser.set(userId, [...(byUser.get(userId) ?? []), message]);
  }

  const result = { queued: 0, stillWaiting: 0, returned: 0, lost: lost.count, failed: 0 };
  for (const [userId, messages] of byUser) {
    try {
      const accountId = await getLiveUnipileAccountId(userId);
      if (!accountId || (await isOnHold(userId, now))) {
        result.returned += await clearPendingSends(userId);
        continue;
      }
      const due: string[] = [];
      for (const message of messages) {
        if (message.sendQueuedAt || (message.sendAfter && message.sendAfter > now)) {
          continue;
        }
        const wait = await checkInvitation(accountId, userId, message.approvedAt, now);
        if (!wait) {
          due.push(message.id);
          continue;
        }
        result.stillWaiting += 1;
        await prisma.outreachMessage.updateMany({
          where: { id: message.id, sendWaitReason: { in: WAITING_REASONS } },
          data: { sendAfter: wait.until, sendWaitReason: wait.reason },
        });
      }
      if (await queueSends(userId, accountId, due, { resumed: true, now })) {
        result.queued += due.length;
      } else {
        result.failed += due.length;
      }
    } catch (error) {
      // One user's problem must not hold up the others; the next run tries again.
      console.error("Failed to resume waiting messages", { userId, error });
      result.failed += messages.length;
    }
  }
  return result;
}
