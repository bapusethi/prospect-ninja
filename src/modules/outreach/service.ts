import { Prisma } from "@prisma/client";
import { prisma, runInteractiveTransaction } from "@/lib/db";
import { hashBody } from "@/lib/crypto";
import { getAiProvider } from "@/modules/ai";
import { writeBestDraft } from "@/modules/ai/bestOf";
import { judgeCompletion } from "@/modules/ai/judgeCompletion";
import { env } from "@/lib/env";
import { usableProductDescription } from "@/modules/ai/facts";
import { parseIcp } from "@/modules/campaigns/schema";
import { getActiveProvider, getLiveUnipileAccountId } from "@/modules/integrations/service";
import { markNeedsReconnect } from "@/modules/integrations/unipileAuth";
import {
  getRecentPostsForProspect,
  type RecentPost,
} from "@/modules/integrations/unipileActivity";
import type { SendResult } from "@/modules/integrations/types";
import type { DraftContext, OutreachMessageType } from "@/modules/ai/types";
import {
  DailyApprovalLimitError,
  getApprovalUsage,
  giveBackApprovalSlot,
  takeApprovalSlot,
} from "@/modules/limits/approvals";
import { isSendLost, SEND_CLAIM_MS, SEND_LOST_MS, WAIT_REASON, WAITING_REASONS } from "@/modules/limits/invitationText";
import { NOT_SENDING, planWaits } from "@/modules/limits/invitations";
import { queueSends } from "@/modules/outreach/sendQueue";
import {
  AUDIT_ACTION,
  GENERATION_STATUS,
  MESSAGE_STATUS,
} from "@/modules/outreach/constants";
import { z } from "zod";
import {
  countWords,
  draftWordLimitMessage,
  MAX_DRAFT_CHARS,
  MAX_DRAFT_WORDS,
} from "@/modules/ai/output";

const editSchema = z.object({
  body: z
    .string()
    .trim()
    .min(10)
    .max(MAX_DRAFT_CHARS)
    .refine((body) => countWords(body) <= MAX_DRAFT_WORDS, draftWordLimitMessage),
});

async function writeAudit(input: {
  messageId: string;
  actorUserId: string;
  action: string;
  bodySnapshot: string;
  metadata?: Prisma.InputJsonValue;
}) {
  await prisma.messageAuditEvent.create({
    data: {
      messageId: input.messageId,
      actorUserId: input.actorUserId,
      action: input.action,
      bodySnapshot: input.bodySnapshot,
      metadata: input.metadata,
    },
  });
}

const PROTECTED_STATUSES = new Set<string>([
  MESSAGE_STATUS.approved,
  MESSAGE_STATUS.rejected,
  MESSAGE_STATUS.sent,
  MESSAGE_STATUS.invitationSent,
  MESSAGE_STATUS.demoRecorded,
]);

const PROCESSED_STATUSES: string[] = [
  MESSAGE_STATUS.sent,
  MESSAGE_STATUS.invitationSent,
  MESSAGE_STATUS.demoRecorded,
];

/** Delivered (or recorded) messages are final and can't be edited, approved or re-sent. */
function isProcessed(status: string): boolean {
  return PROCESSED_STATUSES.includes(status);
}

function isUserEdited(message: {
  body: string;
  originalBody: string | null;
  status: string;
}): boolean {
  if (PROTECTED_STATUSES.has(message.status)) {
    return true;
  }
  return Boolean(message.originalBody && message.body !== message.originalBody);
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** No send of the message is in progress. */
function notBeingSent(now = new Date()): Prisma.OutreachMessageWhereInput {
  return {
    OR: [{ sendStartedAt: null }, { sendStartedAt: { lt: new Date(now.getTime() - SEND_CLAIM_MS) } }],
  };
}

const DEMO_PROSPECT_MESSAGE =
  "This is a DEMO DATA prospect, not a real LinkedIn member, so it can't receive real messages.";
const BEING_SENT_MESSAGE = "This message is being sent right now. Reload the page in a moment.";

/**
 * The user's change to a message (edit, reject, mark as sent). It also takes the
 * message out of the send queue and off the waiting list (spec 010, PLN-8, PLN-9).
 */
async function changeMessage(
  tx: Prisma.TransactionClient,
  id: string,
  data: Prisma.OutreachMessageUpdateManyMutationInput,
) {
  const { count } = await tx.outreachMessage.updateMany({
    where: { id, status: { notIn: PROCESSED_STATUSES }, ...notBeingSent() },
    data: { ...data, ...NOT_SENDING },
  });
  if (count === 0) {
    throw new Error(BEING_SENT_MESSAGE);
  }
  return tx.outreachMessage.findUniqueOrThrow({ where: { id } });
}

export async function generateDraftForProspect(
  userId: string,
  prospectId: string,
  options: { replaceExisting?: boolean } = {},
) {
  const { message } = await draftProspect(userId, prospectId, options);
  return message;
}

type ProspectForDraft = {
  firstName: string;
  lastName: string;
  fullName: string;
  jobTitle: string | null;
  headline: string | null;
  companyName: string | null;
  companySize: string | null;
  location: string | null;
  industry: string | null;
  summary: string | null;
};

type CampaignForDraft = { name: string; description: string; icp: Prisma.JsonValue };

/** Drafting needs a real product description; placeholder copy is refused (AI-2). */
export function assertCampaignCanDraft(campaign: CampaignForDraft) {
  if (!usableProductDescription(parseIcp(campaign.icp).productService)) {
    throw new Error(
      "Configure a real product or service description on the campaign before generating outreach. Placeholder or test copy cannot be used.",
    );
  }
}

/**
 * The AI input for a prospect's draft. Shared by real drafting and the admin
 * prompt playground, so a test draft sees exactly what production sends (spec 004, PRM-6).
 */
export function buildProspectDraftContext(
  prospect: ProspectForDraft,
  campaign: CampaignForDraft,
  posts: RecentPost[],
  messageType?: OutreachMessageType,
): DraftContext {
  const icp = parseIcp(campaign.icp);
  return {
    firstName: prospect.firstName,
    lastName: prospect.lastName,
    prospectName: prospect.fullName,
    jobTitle: prospect.jobTitle,
    headline: prospect.headline,
    companyName: prospect.companyName,
    companySize: prospect.companySize,
    location: prospect.location,
    industry: prospect.industry,
    summary: prospect.summary,
    recentPosts: posts,
    campaignName: campaign.name,
    campaignDescription: campaign.description,
    icpTitles: icp.jobTitles,
    icpIndustries: icp.industries,
    icpLocations: icp.locations,
    productService: icp.productService,
    tone: icp.tone,
    ...(messageType ? { messageType } : {}),
  };
}

/** Drafts one prospect; `fetchedLive` says whether LinkedIn was called for their posts. */
async function draftProspect(
  userId: string,
  prospectId: string,
  options: { replaceExisting?: boolean },
) {
  const prospect = await prisma.prospect.findFirst({
    where: { id: prospectId, userId },
    include: { campaign: true, messages: true },
  });
  if (!prospect) {
    throw new Error("Prospect not found.");
  }

  const existing = prospect.messages[0];
  if (existing && isUserEdited(existing)) {
    throw new Error(
      "Existing edited or approved draft was not overwritten.",
    );
  }
  if (existing && !options.replaceExisting) {
    throw new Error(
      "Confirm replacement of the existing draft before regenerating.",
    );
  }

  assertCampaignCanDraft(prospect.campaign);
  // Recent LinkedIn posts personalise the draft; empty when LinkedIn isn't linked.
  // Regenerating reuses cached posts of any age, so it doesn't wait on LinkedIn.
  const activity = await getRecentPostsForProspect(userId, prospect, {
    anyCacheAge: Boolean(existing),
  });

  // Spec 008: write several drafts and keep the one the judge scores best.
  const provider = getAiProvider();
  const { draft, judge } = await writeBestDraft(
    buildProspectDraftContext(prospect, prospect.campaign, activity.posts),
    {
      generate: (context) => provider.generate(context),
      complete: env.draftCandidates > 1 ? judgeCompletion() : null,
      count: env.draftCandidates,
    },
  );

  const payload = {
    body: draft.message,
    originalBody: draft.message,
    personalizationReason: draft.personalizationReason,
    personalizationEvidence: draft.personalizationEvidence,
    aiProvider: draft.provider,
    aiModel: draft.model,
    generationStatus: draft.demo
      ? GENERATION_STATUS.demo
      : GENERATION_STATUS.completed,
    confidence: draft.confidence,
    status: MESSAGE_STATUS.draft,
    approvedAt: null,
    approvedBodyHash: null,
  };

  const message = await runInteractiveTransaction(async (tx) => {
    const saved = existing
      ? await tx.outreachMessage.update({
          where: { id: existing.id },
          data: payload,
        })
      : await tx.outreachMessage.create({
          data: {
            prospectId: prospect.id,
            campaignId: prospect.campaignId,
            ...payload,
          },
        });
    await tx.messageAuditEvent.create({
      data: {
        messageId: saved.id,
        actorUserId: userId,
        action: AUDIT_ACTION.generated,
        bodySnapshot: draft.message,
        metadata: {
          provider: draft.provider,
          model: draft.model,
          regenerated: Boolean(existing),
          recentPosts: activity.posts.length,
          promptVersion: draft.promptVersion,
          systemPrompt: draft.systemPrompt,
          ...(judge ? { judge } : {}),
        },
      },
    });
    return saved;
  });
  return { message, fetchedLive: activity.fetchedLive };
}

export async function generateDraftsForCampaign(
  userId: string,
  campaignId: string,
) {
  const campaign = await prisma.campaign.findFirst({
    where: { id: campaignId, userId },
  });
  if (!campaign) {
    throw new Error("Campaign not found.");
  }

  const prospects = await prisma.prospect.findMany({
    where: { userId, campaignId },
    include: { messages: true },
    orderBy: { discoveredAt: "asc" },
  });

  const results: Array<{
    prospectId: string;
    status: "succeeded" | "failed" | "skipped";
    error?: string;
    messageId?: string;
  }> = [];

  const provider = getAiProvider();
  const throttleMs = provider.id === "openai" ? 350 : 0;

  for (const prospect of prospects) {
    const existing = prospect.messages[0];
    if (existing) {
      results.push({ prospectId: prospect.id, status: "skipped" });
      continue;
    }
    let fetchedLive = false;
    try {
      const drafted = await draftProspect(userId, prospect.id, {});
      fetchedLive = drafted.fetchedLive;
      results.push({
        prospectId: prospect.id,
        status: "succeeded",
        messageId: drafted.message.id,
      });
    } catch (error) {
      results.push({
        prospectId: prospect.id,
        status: "failed",
        error: error instanceof Error ? error.message : "Generation failed",
      });
    }
    if (fetchedLive) {
      // Unipile advises spacing LinkedIn calls at random intervals.
      await delay(2000 + Math.random() * 3000);
    } else if (throttleMs > 0) {
      await delay(throttleMs);
    }
  }

  return {
    succeeded: results.filter((item) => item.status === "succeeded").length,
    failed: results.filter((item) => item.status === "failed").length,
    skipped: results.filter((item) => item.status === "skipped").length,
    results,
  };
}

export async function listApprovalQueue(userId: string) {
  return prisma.outreachMessage.findMany({
    where: {
      campaign: { userId },
      status: {
        in: [
          MESSAGE_STATUS.draft,
          MESSAGE_STATUS.pendingReview,
          MESSAGE_STATUS.approved,
          MESSAGE_STATUS.rejected,
        ],
      },
    },
    include: {
      prospect: true,
      campaign: { select: { name: true } },
    },
    orderBy: { updatedAt: "desc" },
  });
}

export async function getMessage(userId: string, id: string) {
  return prisma.outreachMessage.findFirst({
    where: { id, campaign: { userId } },
    include: {
      prospect: true,
      campaign: true,
      auditEvents: {
        orderBy: { createdAt: "desc" },
        include: { actor: { select: { name: true, email: true } } },
      },
    },
  });
}

export async function editMessage(userId: string, id: string, body: string) {
  const parsed = editSchema.parse({ body });
  const message = await getMessage(userId, id);
  if (!message) {
    throw new Error("Message not found.");
  }
  if (isProcessed(message.status)) {
    throw new Error("Sent or recorded messages cannot be edited.");
  }
  return runInteractiveTransaction(async (tx) => {
    const updated = await changeMessage(tx, id, {
      body: parsed.body,
      status: MESSAGE_STATUS.pendingReview,
      approvedAt: null,
      approvedBodyHash: null,
    });
    await tx.messageAuditEvent.create({
      data: {
        messageId: id,
        actorUserId: userId,
        action: AUDIT_ACTION.edited,
        bodySnapshot: parsed.body,
      },
    });
    return updated;
  });
}

export async function approveMessage(userId: string, id: string) {
  const message = await getMessage(userId, id);
  if (!message) {
    throw new Error("Message not found.");
  }
  if (message.status === MESSAGE_STATUS.rejected) {
    throw new Error("Rejected messages cannot be approved. Edit first.");
  }
  if (isProcessed(message.status)) {
    throw new Error("This message was already processed.");
  }
  const bodyHash = hashBody(message.body);
  if (
    message.status === MESSAGE_STATUS.approved &&
    message.approvedAt &&
    message.approvedBodyHash === bodyHash
  ) {
    // Already approved as it stands: not a new approval, so no slot (DAL-2).
    return message;
  }

  // Every approval, from any page or route, counts toward the daily limit (DAL-1).
  const slot = await takeApprovalSlot(userId);
  if (!slot) {
    throw new DailyApprovalLimitError(await getApprovalUsage(userId));
  }
  try {
    return await runInteractiveTransaction(async (tx) => {
      const updated = await tx.outreachMessage.update({
        where: { id },
        data: {
          status: MESSAGE_STATUS.approved,
          approvedAt: new Date(),
          approvedBodyHash: bodyHash,
        },
      });
      await tx.messageAuditEvent.create({
        data: {
          messageId: id,
          actorUserId: userId,
          action: AUDIT_ACTION.approved,
          bodySnapshot: message.body,
        },
      });
      return updated;
    });
  } catch (error) {
    // Nothing was approved, so the slot goes back (DAL-4).
    await giveBackApprovalSlot(userId, slot.day);
    throw error;
  }
}

export async function rejectMessage(userId: string, id: string) {
  const message = await getMessage(userId, id);
  if (!message) {
    throw new Error("Message not found.");
  }
  if (isProcessed(message.status)) {
    throw new Error("This message was already processed.");
  }
  return runInteractiveTransaction(async (tx) => {
    const updated = await changeMessage(tx, id, {
      status: MESSAGE_STATUS.rejected,
      approvedAt: null,
      approvedBodyHash: null,
    });
    await tx.messageAuditEvent.create({
      data: {
        messageId: id,
        actorUserId: userId,
        action: AUDIT_ACTION.rejected,
        bodySnapshot: message.body,
      },
    });
    return updated;
  });
}

/**
 * Sends an approved message (INV-2). When a connection request limit is reached
 * it isn't sent: it is returned still `approved`, with `sendAfter` and
 * `sendWaitReason` set (spec 010, PLN-8). `queued` is set for background sends:
 * only a message still in that queue is sent, and only from that account.
 */
export async function sendMessage(
  userId: string,
  id: string,
  queued?: { queuedAt: Date; accountId: string },
) {
  const message = await getMessage(userId, id);
  if (!message) {
    throw new Error("Message not found.");
  }

  const approved =
    message.status === MESSAGE_STATUS.approved &&
    Boolean(message.approvedAt) &&
    message.approvedBodyHash === hashBody(message.body);

  await writeAudit({
    messageId: id,
    actorUserId: userId,
    action: AUDIT_ACTION.sendAttempted,
    bodySnapshot: message.body,
    metadata: { approved, ...(queued ? { background: true } : {}) },
  });

  if (isProcessed(message.status)) {
    throw new Error("This message was already processed.");
  }
  if (!approved) {
    throw new Error(
      "Message must be explicitly approved before sending. Edits require a new approval.",
    );
  }

  const provider = await getActiveProvider(userId);
  if (provider.id === "unipile" && message.prospect.isDemo) {
    throw new Error(DEMO_PROSPECT_MESSAGE);
  }
  if (queued && provider.id !== "unipile") {
    // LinkedIn was disconnected meanwhile: don't record a simulated send instead.
    throw new Error("LinkedIn isn't linked any more.");
  }

  // Claim the message, so that it is sent once however many senders there are.
  const claimedAt = new Date();
  const claim = await prisma.outreachMessage.updateMany({
    where: {
      id,
      status: MESSAGE_STATUS.approved,
      body: message.body,
      approvedBodyHash: message.approvedBodyHash,
      ...(queued ? { sendQueuedAt: queued.queuedAt } : {}),
      ...notBeingSent(claimedAt),
    },
    data: { sendStartedAt: claimedAt, sendQueuedAt: null },
  });
  if (claim.count === 0) {
    throw new Error(BEING_SENT_MESSAGE);
  }

  let result: SendResult;
  try {
    result = await provider.sendMessage({
      approvedAt: message.approvedAt,
      linkedinProviderId: message.prospect.linkedinProviderId,
      prospect: {
        provider: message.prospect.provider as "demo" | "heyreach",
        externalId: message.prospect.externalId,
        linkedinUrl: message.prospect.linkedinUrl,
        fullName: message.prospect.fullName,
        headline: message.prospect.headline ?? undefined,
        companyName: message.prospect.companyName ?? undefined,
        location: message.prospect.location ?? undefined,
        industry: message.prospect.industry ?? undefined,
        rawProfile: (message.prospect.rawProfile ?? {}) as Record<
          string,
          string | number | undefined
        >,
      },
      body: message.body,
    });
  } catch (error) {
    await prisma.outreachMessage.update({ where: { id }, data: { sendStartedAt: null } });
    throw error;
  }

  if (
    result.resolvedProviderId &&
    result.resolvedProviderId !== message.prospect.linkedinProviderId
  ) {
    await prisma.prospect.update({
      where: { id: message.prospect.id },
      data: { linkedinProviderId: result.resolvedProviderId },
    });
  }

  if (result.wait) {
    const { reason, until } = result.wait;
    return runInteractiveTransaction(async (tx) => {
      const waiting = await tx.outreachMessage.update({
        where: { id },
        data: { sendStartedAt: null, sendAfter: until, sendWaitReason: reason },
      });
      await tx.messageAuditEvent.create({
        data: {
          messageId: id,
          actorUserId: userId,
          action: AUDIT_ACTION.sendWaiting,
          bodySnapshot: message.body,
          metadata: { provider: provider.id, reason, until: until?.toISOString() ?? null },
        },
      });
      return waiting;
    });
  }

  if (!result.ok) {
    if (result.needsReconnect) {
      await markNeedsReconnect(userId, result.error ?? "LinkedIn session expired.");
    }
    // Nothing was delivered. Fixable problems (expired session, note too long)
    // keep the message approved so the user can retry; others mark it failed.
    const keepApproved = Boolean(result.needsReconnect || result.retryable);
    await runInteractiveTransaction(async (tx) => {
      await tx.outreachMessage.update({
        where: { id },
        data: { ...NOT_SENDING, ...(keepApproved ? {} : { status: MESSAGE_STATUS.failed }) },
      });
      await tx.messageAuditEvent.create({
        data: {
          messageId: id,
          actorUserId: userId,
          action: AUDIT_ACTION.sendFailed,
          bodySnapshot: message.body,
          metadata: { provider: provider.id, error: result.error },
        },
      });
    });
    throw new Error(result.error ?? "Send failed.");
  }

  if (result.simulated || provider.id === "demo") {
    return runInteractiveTransaction(async (tx) => {
      const recorded = await tx.outreachMessage.update({
        where: { id },
        data: {
          ...NOT_SENDING,
          status: MESSAGE_STATUS.demoRecorded,
          sentAt: new Date(),
        },
      });
      await tx.messageAuditEvent.create({
        data: {
          messageId: id,
          actorUserId: userId,
          action: AUDIT_ACTION.demoSend,
          bodySnapshot: message.body,
          metadata: {
            provider: provider.id,
            note: "Not sent — demo provider",
          },
        },
      });
      return recorded;
    });
  }

  const invitation = result.kind === "invitation";
  return runInteractiveTransaction(async (tx) => {
    const sent = await tx.outreachMessage.update({
      where: { id },
      data: {
        ...NOT_SENDING,
        status: invitation ? MESSAGE_STATUS.invitationSent : MESSAGE_STATUS.sent,
        sentAt: new Date(),
      },
    });
    await tx.messageAuditEvent.create({
      data: {
        messageId: id,
        actorUserId: userId,
        action: invitation
          ? AUDIT_ACTION.invitationSent
          : AUDIT_ACTION.sendSucceeded,
        bodySnapshot: message.body,
        metadata: {
          provider: provider.id,
          kind: result.kind ?? "message",
          ...(result.providerMessageId
            ? { providerMessageId: result.providerMessageId }
            : {}),
        },
      },
    });
    return sent;
  });
}

export async function listHistory(userId: string) {
  return prisma.outreachMessage.findMany({
    where: {
      campaign: { userId },
      status: {
        in: [
          MESSAGE_STATUS.demoRecorded,
          MESSAGE_STATUS.sent,
          MESSAGE_STATUS.invitationSent,
          MESSAGE_STATUS.failed,
        ],
      },
    },
    include: {
      prospect: true,
      campaign: { select: { name: true } },
    },
    orderBy: { updatedAt: "desc" },
  });
}

/**
 * Messages still waiting on the user: drafts not yet decided, plus approved
 * messages whose send didn't go through (e.g. expired session) so they can retry.
 */
const DRAFT_QUEUE_STATUSES = [
  MESSAGE_STATUS.draft,
  MESSAGE_STATUS.pendingReview,
  MESSAGE_STATUS.approved,
];

/** Not queued (or the queued send was lost) and not waiting: the app won't send it by itself, so it needs the user. */
function needsUser(now = new Date()): Prisma.OutreachMessageWhereInput {
  return {
    AND: [
      { OR: [{ sendQueuedAt: null }, { sendQueuedAt: { lte: new Date(now.getTime() - SEND_LOST_MS) } }] },
      { OR: [{ sendWaitReason: null }, { sendWaitReason: WAIT_REASON.gaveUp }] },
    ],
  };
}

/** Include: the latest failed send, for `sendProblem`. */
const lastSendFailure = {
  where: { action: AUDIT_ACTION.sendFailed },
  orderBy: { createdAt: "desc" },
  take: 1,
  select: { createdAt: true, metadata: true },
} satisfies Prisma.OutreachMessage$auditEventsArgs;

/**
 * Why an approved message is still here: the error of its last send since it
 * was approved. Background sends have no page to show it on when it happens.
 */
export function sendProblem(message: {
  status: string;
  approvedAt: Date | null;
  sendQueuedAt: Date | null;
  auditEvents: Array<{ createdAt: Date; metadata: Prisma.JsonValue }>;
}): string | null {
  if (message.status === MESSAGE_STATUS.approved && isSendLost(message)) {
    return "the background send didn't start within an hour, so this hasn't been sent. You can send it now.";
  }
  const event = message.auditEvents[0];
  if (message.status !== MESSAGE_STATUS.approved || !event || !message.approvedAt || event.createdAt < message.approvedAt) {
    return null;
  }
  const error = (event.metadata as { error?: unknown } | null)?.error;
  return typeof error === "string" ? error : null;
}

export async function listDraftQueue(userId: string, campaignId?: string) {
  return prisma.outreachMessage.findMany({
    where: {
      campaign: { userId },
      status: { in: DRAFT_QUEUE_STATUSES },
      ...(campaignId ? { campaignId } : {}),
    },
    include: {
      prospect: true,
      campaign: { select: { id: true, name: true } },
      auditEvents: lastSendFailure,
    },
    orderBy: { createdAt: "asc" },
  });
}

export async function countDraftQueue(userId: string) {
  return prisma.outreachMessage.count({
    where: { campaign: { userId }, status: { in: DRAFT_QUEUE_STATUSES }, ...needsUser() },
  });
}

/** Gap between bulk sends that aren't made through Unipile's background queue. */
const BULK_SEND_THROTTLE_MS = 1500;

/**
 * Approves queued drafts (every one, optionally for one campaign, or only `ids`)
 * and sends them. Ids not in the user's queue are ignored. Already-approved
 * messages (earlier failed sends) are just sent again; queued and waiting ones
 * are left alone, because the app sends those by itself.
 *
 * With LinkedIn linked, the sends run in the background (spec 010, PLN-9):
 * `queued` of them now, `waiting` when the connection request limits allow.
 * `notQueued` were approved but the background system couldn't be reached.
 * Without it they are recorded here, one at a time (`sent`, `simulated`).
 */
export async function approveAndSendDrafts(
  userId: string,
  options: { campaignId?: string; ids?: string[] } = {},
) {
  const wanted = options.ids ? new Set(options.ids) : null;
  const drafts = (await listDraftQueue(userId, options.campaignId)).filter(
    (message) =>
      (!wanted || wanted.has(message.id)) &&
      (!message.sendQueuedAt || isSendLost(message)) &&
      !WAITING_REASONS.includes(message.sendWaitReason ?? ""),
  );
  const accountId = await getLiveUnipileAccountId(userId);
  const result = { queued: 0, waiting: 0, notQueued: 0, sent: 0, simulated: 0, limitSkipped: 0 };
  const failed: Array<{ id: string; error: string }> = [];
  const toQueue: Array<{ id: string; approvedAt: Date | null }> = [];
  let limitReached = false;
  let attempted = 0;
  for (const message of drafts) {
    const needsApproval = message.status !== MESSAGE_STATUS.approved;
    // Past the daily limit, unapproved messages are left as they are, with no
    // LinkedIn call. Already-approved ones are still retried (DAL-6).
    if (needsApproval && limitReached) {
      result.limitSkipped += 1;
      continue;
    }
    try {
      if (accountId && message.prospect.isDemo) {
        throw new Error(DEMO_PROSPECT_MESSAGE);
      }
      let { approvedAt } = message;
      if (needsApproval) {
        try {
          ({ approvedAt } = await approveMessage(userId, message.id));
        } catch (error) {
          if (error instanceof DailyApprovalLimitError) {
            limitReached = true;
            result.limitSkipped += 1;
            continue;
          }
          throw error;
        }
      }
      if (accountId) {
        toQueue.push({ id: message.id, approvedAt });
        continue;
      }
      if (attempted > 0) {
        await delay(BULK_SEND_THROTTLE_MS);
      }
      attempted += 1;
      const sent = await sendMessage(userId, message.id);
      if (sent.status === MESSAGE_STATUS.demoRecorded) {
        result.simulated += 1;
      } else {
        result.sent += 1;
      }
    } catch (error) {
      failed.push({
        id: message.id,
        error: error instanceof Error ? error.message : "Send failed",
      });
    }
  }
  if (accountId && toQueue.length > 0) {
    Object.assign(result, await queueApproved(userId, accountId, toQueue));
  }
  return { ...result, failed, usage: await getApprovalUsage(userId) };
}

/**
 * Queues approved messages, oldest approval first. Those past the connection
 * request limits show as waiting straight away. They are still tried, because a
 * message to someone already connected isn't a connection request.
 */
async function queueApproved(
  userId: string,
  accountId: string,
  messages: Array<{ id: string; approvedAt: Date | null }>,
) {
  const ordered = [...messages].sort(
    (a, b) => (a.approvedAt?.getTime() ?? 0) - (b.approvedAt?.getTime() ?? 0),
  );
  const ids = ordered.map((message) => message.id);
  const waits = await planWaits(userId, accountId, ids.length);
  await prisma.outreachMessage.updateMany({
    where: { id: { in: ids } },
    data: { sendAfter: null, sendWaitReason: null },
  });
  for (const [index, wait] of waits.entries()) {
    if (wait) {
      await prisma.outreachMessage.update({
        where: { id: ids[index] },
        data: { sendAfter: wait.until, sendWaitReason: wait.reason },
      });
    }
  }
  if (!(await queueSends(userId, accountId, ids))) {
    await prisma.outreachMessage.updateMany({
      where: { id: { in: ids }, sendQueuedAt: null },
      data: { sendAfter: null, sendWaitReason: null },
    });
    return { notQueued: ids.length };
  }
  const waiting = waits.filter(Boolean).length;
  return { queued: ids.length - waiting, waiting };
}

/** Approved messages that haven't gone out yet. */
export async function listReadyToSend(userId: string, campaignId?: string) {
  return prisma.outreachMessage.findMany({
    where: {
      campaign: { userId },
      status: MESSAGE_STATUS.approved,
      ...(campaignId ? { campaignId } : {}),
    },
    include: {
      prospect: true,
      campaign: { select: { id: true, name: true } },
      auditEvents: lastSendFailure,
    },
    orderBy: { approvedAt: "asc" },
  });
}

export async function countReadyToSend(userId: string) {
  return prisma.outreachMessage.count({
    where: { campaign: { userId }, status: MESSAGE_STATUS.approved },
  });
}

/** Records that the user sent an approved message themselves, outside the app. */
export async function markMessageSent(userId: string, id: string) {
  const message = await getMessage(userId, id);
  if (!message) {
    throw new Error("Message not found.");
  }
  if (isProcessed(message.status)) {
    throw new Error("This message was already processed.");
  }
  if (message.status !== MESSAGE_STATUS.approved) {
    throw new Error("Only approved messages can be marked as sent.");
  }
  return runInteractiveTransaction(async (tx) => {
    const updated = await changeMessage(tx, id, {
      status: MESSAGE_STATUS.sent,
      sentAt: new Date(),
    });
    await tx.messageAuditEvent.create({
      data: {
        messageId: id,
        actorUserId: userId,
        action: AUDIT_ACTION.markedSent,
        bodySnapshot: message.body,
      },
    });
    return updated;
  });
}
