import { z } from "zod";
import { prisma } from "@/lib/db";
import { getAiProvider } from "@/modules/ai";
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
});

/** Generates a draft with an unsaved prompt. Returns it; stores nothing. */
export async function testDraftForProspect(input: unknown) {
  const parsed = testDraftSchema.parse(input);
  const prospect = await prisma.prospect.findUnique({
    where: { id: parsed.prospectId },
    include: { campaign: true },
  });
  if (!prospect) {
    throw new Error("Prospect not found.");
  }
  assertCampaignCanDraft(prospect.campaign);

  // Cached posts only: the playground never calls LinkedIn.
  const posts = prospect.isDemo ? [] : cachedPosts(prospect.recentPosts);
  const context = buildProspectDraftContext(
    prospect,
    prospect.campaign,
    posts,
    parsed.messageType,
  );

  const provider = getAiProvider();
  const started = Date.now();
  const draft = await provider.generate(context, { systemPrompt: parsed.content });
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
    recentPostsUsed: posts.length,
    latencyMs: Date.now() - started,
  };
}
