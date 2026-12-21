import { Prisma } from "@prisma/client";
import { prisma, runInteractiveTransaction } from "@/lib/db";
import { hashBody } from "@/lib/crypto";
import { getAiProvider } from "@/modules/ai";
import { writeBestDraft } from "@/modules/ai/bestOf";
import { judgeCompletion } from "@/modules/ai/judgeCompletion";
import { env } from "@/lib/env";
import { usableProductDescription } from "@/modules/ai/facts";
import { parseIcp } from "@/modules/campaigns/schema";
import { getActiveProvider } from "@/modules/integrations/service";
import { markNeedsReconnect } from "@/modules/integrations/unipileAuth";
import {
  getRecentPostsForProspect,
  type RecentPost,
} from "@/modules/integrations/unipileActivity";
import type { DraftContext, OutreachMessageType } from "@/modules/ai/types";
import {
  DailyApprovalLimitError,
  getApprovalUsage,
  giveBackApprovalSlot,
  takeApprovalSlot,
} from "@/modules/limits/approvals";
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

/** Delivered (or recorded) messages are final and can't be edited, approved or re-sent. */
function isProcessed(status: string): boolean {
  return (
    status === MESSAGE_STATUS.sent ||
    status === MESSAGE_STATUS.invitationSent ||
    status === MESSAGE_STATUS.demoRecorded
  );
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
    const updated = await tx.outreachMessage.update({
      where: { id },
      data: {
        body: parsed.body,
        status: MESSAGE_STATUS.pendingReview,
        approvedAt: null,
        approvedBodyHash: null,
      },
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
    const updated = await tx.outreachMessage.update({
      where: { id },
      data: {
        status: MESSAGE_STATUS.rejected,
        approvedAt: null,
        approvedBodyHash: null,
      },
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

export async function sendMessage(userId: string, id: string) {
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
    metadata: { approved },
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
    throw new Error(
      "This is a DEMO DATA prospect, not a real LinkedIn member, so it can't receive real messages.",
    );
  }
  const result = await provider.sendMessage({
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

  if (
    result.resolvedProviderId &&
    result.resolvedProviderId !== message.prospect.linkedinProviderId
  ) {
    await prisma.prospect.update({
      where: { id: message.prospect.id },
      data: { linkedinProviderId: result.resolvedProviderId },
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
      if (!keepApproved) {
        await tx.outreachMessage.update({
          where: { id },
          data: { status: MESSAGE_STATUS.failed },
        });
      }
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
    },
    orderBy: { createdAt: "asc" },
  });
}

export async function countDraftQueue(userId: string) {
  return prisma.outreachMessage.count({
    where: { campaign: { userId }, status: { in: DRAFT_QUEUE_STATUSES } },
  });
}

/** Gap between bulk sends so LinkedIn doesn't see a burst. */
const BULK_SEND_THROTTLE_MS = 1500;

/**
 * Approves and sends queued drafts one at a time: every one in the queue
 * (optionally for one campaign), or only `ids` when given. Ids not in the
 * user's queue are ignored. Already-approved messages (earlier failed sends)
 * are just re-sent.
 */
export async function approveAndSendDrafts(
  userId: string,
  options: { campaignId?: string; ids?: string[] } = {},
) {
  const wanted = options.ids ? new Set(options.ids) : null;
  const queued = (await listDraftQueue(userId, options.campaignId)).filter(
    (message) => !wanted || wanted.has(message.id),
  );
  let sent = 0;
  let simulated = 0;
  let limitSkipped = 0;
  let limitReached = false;
  let attempted = 0;
  const failed: Array<{ id: string; error: string }> = [];
  for (const message of queued) {
    const needsApproval = message.status !== MESSAGE_STATUS.approved;
    // Past the daily limit, unapproved messages are left as they are, with no
    // LinkedIn call. Already-approved ones are still retried (DAL-6).
    if (needsApproval && limitReached) {
      limitSkipped += 1;
      continue;
    }
    if (attempted > 0) {
      await delay(BULK_SEND_THROTTLE_MS);
    }
    attempted += 1;
    try {
      if (needsApproval) {
        try {
          await approveMessage(userId, message.id);
        } catch (error) {
          if (error instanceof DailyApprovalLimitError) {
            limitReached = true;
            limitSkipped += 1;
            continue;
          }
          throw error;
        }
      }
      const result = await sendMessage(userId, message.id);
      if (result.status === MESSAGE_STATUS.demoRecorded) {
        simulated += 1;
      } else {
        sent += 1;
      }
    } catch (error) {
      failed.push({
        id: message.id,
        error: error instanceof Error ? error.message : "Send failed",
      });
    }
  }
  return {
    sent,
    simulated,
    failed,
    limitSkipped,
    usage: await getApprovalUsage(userId),
  };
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
    const updated = await tx.outreachMessage.update({
      where: { id },
      data: { status: MESSAGE_STATUS.sent, sentAt: new Date() },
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
