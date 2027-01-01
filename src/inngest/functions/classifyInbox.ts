import {
  inboxClassifyAllRequested,
  inboxClassifyRequested,
  inboxReplyRecorded,
  inngest,
} from "@/inngest/client";
import { classifyThread, pendingMembers, recordOurReply } from "@/modules/inbox/classification";

/** Spec 012, CLS-6: tags a conversation about a minute after the prospect's latest message. */
export const classifyInboxThread = inngest.createFunction(
  {
    id: "classify-inbox-thread",
    triggers: [inboxClassifyRequested],
    retries: 3,
    // Several messages in a row lead to one run.
    debounce: { key: 'event.data.userId + ":" + event.data.memberId', period: "1m" },
    // Keep AI provider load bounded, and never tag the same person twice at once.
    concurrency: [{ limit: 3 }, { key: 'event.data.userId + ":" + event.data.memberId', limit: 1 }],
  },
  async ({ event, step }) => {
    const { userId, memberId } = event.data;
    return step.run("classify", async () => ({ outcome: await classifyThread(userId, memberId) }));
  },
);

/** Spec 012, CLS-3: our own message ends the prospect's wait. No AI call. */
export const recordInboxReply = inngest.createFunction(
  { id: "record-inbox-reply", triggers: [inboxReplyRecorded], retries: 3, concurrency: { limit: 3 } },
  async ({ event, step }) => {
    const { userId, chatId } = event.data;
    return step.run("record", async () => ({ cleared: await recordOurReply(userId, chatId) }));
  },
);

/** Events per step.sendEvent call, well under Inngest's request size limit. */
const FAN_OUT_BATCH = 500;

/** Spec 012, CLS-8: the admin button. Queues one classify event per thread that needs tagging. */
export const classifyInboxAll = inngest.createFunction(
  {
    id: "classify-inbox-all",
    triggers: [inboxClassifyAllRequested],
    retries: 3,
    concurrency: { key: "event.data.userId", limit: 1 },
  },
  async ({ event, step }) => {
    const { userId } = event.data;
    const members = await step.run("find-threads", () => pendingMembers(userId));
    for (let i = 0; i < members.length; i += FAN_OUT_BATCH) {
      await step.sendEvent(
        `queue-${i / FAN_OUT_BATCH}`,
        members.slice(i, i + FAN_OUT_BATCH).map((memberId) => inboxClassifyRequested.create({ userId, memberId })),
      );
    }
    return { queued: members.length };
  },
);

export const inboxFunctions = [classifyInboxThread, recordInboxReply, classifyInboxAll];
