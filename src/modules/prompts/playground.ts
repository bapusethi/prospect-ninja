import { z } from "zod";
import { prisma } from "@/lib/db";
import { getAiProvider } from "@/modules/ai";
import {
  judgeConnectionNotes,
  MAX_JUDGE_BATCH,
  type JudgeResult,
} from "@/modules/ai/judge";
import { judgeCompletion } from "@/modules/ai/judgeCompletion";
import { linkedinAccountLimits } from "@/config/linkedinAccounts";
import { cachedPosts } from "@/modules/integrations/unipileActivity";
import {
  assertCampaignCanDraft,
  buildProspectDraftContext,
} from "@/modules/outreach/service";
import { promptContentSchema } from "@/modules/prompts/service";

/**
 * Spec 004, PRM-6: the admin prompt playground. Everything here reads only:
 * no row is created or changed, and LinkedIn (Unipile) is never called.
 */

const MAX_RESULTS = 20;

/** Prospects from every user, matched on name, company, headline or LinkedIn URL. */
export async function searchProspects(query: string) {
  const q = query.trim().slice(0, 200);
  const prospects = await prisma.prospect.findMany({
    where: q
      ? {
          OR: [
            { fullName: { contains: q, mode: "insensitive" } },
            { companyName: { contains: q, mode: "insensitive" } },
            { headline: { contains: q, mode: "insensitive" } },
            { linkedinUrl: { contains: q, mode: "insensitive" } },
          ],
        }
      : undefined,
    orderBy: { discoveredAt: "desc" },
    take: MAX_RESULTS,
    select: {
      id: true,
      fullName: true,
      headline: true,
      jobTitle: true,
      companyName: true,
      linkedinUrl: true,
      isDemo: true,
      recentPosts: true,
      recentPostsFetchedAt: true,
      campaign: { select: { name: true } },
      user: { select: { email: true, linkedinPremium: true } },
    },
  });
  return prospects.map(({ recentPosts, campaign, user, ...prospect }) => ({
    ...prospect,
    campaignName: campaign.name,
    ownerEmail: user.email,
    ownerPremium: user.linkedinPremium,
    recentPosts: cachedPosts(recentPosts),
  }));
}

export const testDraftSchema = z.object({
  prospectId: z.string().trim().min(1, "Choose a prospect."),
  content: promptContentSchema,
  messageType: z.enum(["connection_request", "follow_up", "professional"]).optional(),
  /** Spec 007, JDG-7: drafts per run. */
  count: z.number().int().min(1, "Write at least 1 draft.").max(MAX_JUDGE_BATCH, `Write at most ${MAX_JUDGE_BATCH} drafts.`).default(1),
  /** Spec 007: judge the drafts. Only connection requests are judged. */
  judge: z.boolean().default(false),
  /** Spec 011, FLA-3: test as this LinkedIn type. Left out: the prospect owner's. */
  linkedinPremium: z.boolean().optional(),
});

export type TestDraftInput = z.infer<typeof testDraftSchema>;

/** Judging runs only for connection requests (spec 007, JDG-7). */
export function willJudge(input: Pick<TestDraftInput, "judge" | "messageType">) {
  return input.judge && input.messageType === "connection_request";
}

/** The prospect's draft context, exactly as the playground drafts with it. */
async function loadDraftContext(
  prospectId: string,
  messageType: TestDraftInput["messageType"],
  linkedinPremium: boolean | undefined,
) {
  const prospect = await prisma.prospect.findUnique({
    where: { id: prospectId },
    include: { campaign: true, user: { select: { linkedinPremium: true } } },
  });
  if (!prospect) {
    throw new Error("Prospect not found.");
  }
  assertCampaignCanDraft(prospect.campaign);

  // Cached posts only: the playground never calls LinkedIn.
  const posts = prospect.isDemo ? [] : cachedPosts(prospect.recentPosts);
  const context = buildProspectDraftContext(prospect, prospect.campaign, posts, messageType);
  const noteLimit = linkedinAccountLimits(linkedinPremium ?? prospect.user.linkedinPremium).noteMaxChars;
  return { context, posts, noteLimit };
}

function errorText(reason: unknown, fallback: string) {
  return reason instanceof Error ? reason.message : fallback;
}

/**
 * Writes `count` drafts with an unsaved prompt, in parallel, and judges the
 * connection requests in one call (spec 007). Returns them; stores nothing.
 */
export async function testDraftForProspect(input: unknown) {
  const parsed = testDraftSchema.parse(input);
  const { context, posts, noteLimit } = await loadDraftContext(
    parsed.prospectId,
    parsed.messageType,
    parsed.linkedinPremium,
  );

  const provider = getAiProvider();
  const started = Date.now();
  const settled = await Promise.allSettled(
    Array.from({ length: parsed.count }, () => provider.generate(context, { systemPrompt: parsed.content, noteLimit })),
  );
  const drafts = settled.map((result) => {
    if (result.status === "rejected") {
      return { draft: null, error: errorText(result.reason, "Generation failed.") };
    }
    const draft = result.value;
    return {
      draft: {
        message: draft.message,
        personalizationReason: draft.personalizationReason,
        personalizationEvidence: draft.personalizationEvidence,
        confidence: draft.confidence,
        provider: draft.provider,
        model: draft.model,
        demo: draft.demo,
      },
    };
  });
  const latencyMs = Date.now() - started;

  let judgements: Array<JudgeResult | null> = drafts.map(() => null);
  if (willJudge(parsed)) {
    const written = drafts.flatMap((item, index) => (item.draft ? [{ index, message: item.draft.message }] : []));
    const results = await judgeConnectionNotes({
      context,
      messages: written.map((item) => item.message),
      complete: judgeCompletion(),
      noteLimit,
    });
    judgements = drafts.map(() => null);
    written.forEach((item, position) => {
      judgements[item.index] = results[position];
    });
  }

  return {
    drafts: drafts.map((item, index) => ({
      ...item,
      judgement: judgements[index]?.judgement ?? null,
      ...(judgements[index]?.judgeError ? { judgeError: judgements[index]?.judgeError } : {}),
    })),
    noteLimit,
    recentPostsUsed: posts.length,
    latencyMs,
  };
}

export const judgeMessagesSchema = z.object({
  prospectId: z.string().trim().min(1, "Choose a prospect."),
  messages: z
    .array(z.string().max(5000))
    .min(1, "Send at least 1 draft.")
    .max(MAX_JUDGE_BATCH, `Send at most ${MAX_JUDGE_BATCH} drafts.`),
  linkedinPremium: z.boolean().optional(),
});

/** Spec 007, Judge again: re-judges drafts already shown, in one call. Stores nothing. */
export async function judgeMessagesForProspect(input: unknown) {
  const parsed = judgeMessagesSchema.parse(input);
  const { context, noteLimit } = await loadDraftContext(
    parsed.prospectId,
    "connection_request",
    parsed.linkedinPremium,
  );
  const results = await judgeConnectionNotes({
    context,
    messages: parsed.messages,
    complete: judgeCompletion(),
    noteLimit,
  });
  return {
    noteLimit,
    judgements: results.map((result) => ({
      judgement: result.judgement,
      ...(result.judgeError ? { judgeError: result.judgeError } : {}),
    })),
  };
}
