import { z } from "zod";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { getAiProvider } from "@/modules/ai";
import { AIProviderImpl } from "@/modules/ai/aiProviderImpl";
import {
  judgeConnectionNotes,
  MAX_JUDGE_BATCH,
  type JudgeResult,
  type StructuredCompletion,
} from "@/modules/ai/judge";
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
      user: { select: { email: true } },
    },
  });
  return prospects.map(({ recentPosts, campaign, user, ...prospect }) => ({
    ...prospect,
    campaignName: campaign.name,
    ownerEmail: user.email,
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
});

export type TestDraftInput = z.infer<typeof testDraftSchema>;

/** Judging runs only for connection requests (spec 007, JDG-7). */
export function willJudge(input: Pick<TestDraftInput, "judge" | "messageType">) {
  return input.judge && input.messageType === "connection_request";
}

/** The prospect's draft context, exactly as the playground drafts with it. */
async function loadDraftContext(prospectId: string, messageType: TestDraftInput["messageType"]) {
  const prospect = await prisma.prospect.findUnique({
    where: { id: prospectId },
    include: { campaign: true },
  });
  if (!prospect) {
    throw new Error("Prospect not found.");
  }
  assertCampaignCanDraft(prospect.campaign);

  // Cached posts only: the playground never calls LinkedIn.
  const posts = prospect.isDemo ? [] : cachedPosts(prospect.recentPosts);
  const context = buildProspectDraftContext(prospect, prospect.campaign, posts, messageType);
  return { context, posts };
}

/** The judge's LLM call, or null in demo mode (code checks only). */
function judgeCompletion(): StructuredCompletion | null {
  if (env.aiProvider.toLowerCase() === "demo") {
    return null;
  }
  // "legacy" and "auto" resolve to OpenAI, as drafting's fit scoring does.
  const judge = new AIProviderImpl(undefined, env.judgeModel);
  return (request) => judge.generateStructured(request);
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
  const { context, posts } = await loadDraftContext(parsed.prospectId, parsed.messageType);

  const provider = getAiProvider();
  const started = Date.now();
  const settled = await Promise.allSettled(
    Array.from({ length: parsed.count }, () => provider.generate(context, { systemPrompt: parsed.content })),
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
});

/** Spec 007, Judge again: re-judges drafts already shown, in one call. Stores nothing. */
export async function judgeMessagesForProspect(input: unknown) {
  const parsed = judgeMessagesSchema.parse(input);
  const { context } = await loadDraftContext(parsed.prospectId, "connection_request");
  const results = await judgeConnectionNotes({
    context,
    messages: parsed.messages,
    complete: judgeCompletion(),
  });
  return {
    judgements: results.map((result) => ({
      judgement: result.judgement,
      ...(result.judgeError ? { judgeError: result.judgeError } : {}),
    })),
  };
}
