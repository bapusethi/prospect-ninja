import type { DraftContext } from "@/modules/ai/types";

const PLACEHOLDER_PATTERN =
  /\b(lorem ipsum|placeholder|asdf|xxx)\b|test(ing)? the system|^test$|^testing$|^n\/?a$|^todo$/i;

const MEETING_PATTERN =
  /\b(meet(ing)?|call|chat|intro|book|schedule|demo|appointment)\b/i;

export function isPlaceholderCopy(value: string | null | undefined): boolean {
  const text = value?.trim() ?? "";
  if (text.length < 8) {
    return true;
  }
  return PLACEHOLDER_PATTERN.test(text);
}

export function usableProductDescription(
  value: string | null | undefined,
): string | undefined {
  const text = value?.trim();
  if (!text || isPlaceholderCopy(text)) {
    return undefined;
  }
  return text;
}

export function configuredSenderName(
  value: string | null | undefined,
): string | undefined {
  const text = value?.trim();
  if (!text || isPlaceholderCopy(text)) {
    return undefined;
  }
  return text;
}

export function objectiveRequestsMeeting(
  value: string | null | undefined,
): boolean {
  const text = value?.trim() ?? "";
  if (!text || isPlaceholderCopy(text)) {
    return false;
  }
  return MEETING_PATTERN.test(text);
}

export function buildFactPack(context: DraftContext) {
  const verifiedProfile: Record<string, string> = {};
  const campaign: Record<string, string> = {};
  const missing: string[] = [];
  const headline = context.headline?.trim() || undefined;
  const jobTitle = context.jobTitle?.trim() || headline;

  const profileFields: Array<[string, string | null | undefined]> = [
    ["firstName", context.firstName],
    ["lastName", context.lastName],
    ["prospectName", context.prospectName],
    ["jobTitle", jobTitle],
    // The full LinkedIn headline often says what the prospect focuses on,
    // beyond the bare title. Skip it when it only repeats the job title.
    ["headline", headline && headline.toLowerCase() !== jobTitle?.toLowerCase() ? headline : undefined],
    ["companyName", context.companyName],
    ["companySize", context.companySize],
    ["location", context.location],
    ["industry", context.industry],
    ["summary", context.summary],
    ["website", context.website],
  ];
  for (const [key, value] of profileFields) {
    const trimmed = value?.trim();
    if (trimmed) {
      verifiedProfile[key] = trimmed;
    } else {
      missing.push(key);
    }
  }

  const senderName = configuredSenderName(context.senderName);
  if (senderName) {
    campaign.senderName = senderName;
  } else {
    missing.push("senderName");
  }

  const product = usableProductDescription(context.productService);
  if (product) {
    campaign.productService = product;
  } else {
    missing.push("productService");
  }

  const objective = context.outreachObjective?.trim();
  if (objective && !isPlaceholderCopy(objective)) {
    campaign.outreachObjective = objective;
    campaign.objectiveRequestsMeeting = String(
      objectiveRequestsMeeting(objective),
    );
  } else {
    missing.push("outreachObjective");
  }

  if (context.campaignName.trim()) {
    campaign.campaignName = context.campaignName.trim();
  }
  const campaignDescription = context.campaignDescription?.trim();
  if (campaignDescription && !isPlaceholderCopy(campaignDescription)) {
    campaign.campaignDescription = campaignDescription;
  }
  const campaignContext = context.campaignContext?.trim();
  if (campaignContext && !isPlaceholderCopy(campaignContext)) {
    campaign.campaignContext = campaignContext;
  }
  if (context.messageType) {
    campaign.messageType = context.messageType;
  }
  if (context.tone?.trim()) {
    campaign.tone = context.tone.trim();
  }
  if (context.icpTitles.length > 0) {
    campaign.icpTitles = context.icpTitles.join(", ");
  }
  if (context.icpIndustries.length > 0) {
    campaign.icpIndustries = context.icpIndustries.join(", ");
  }
  if (context.icpLocations.length > 0) {
    campaign.icpLocations = context.icpLocations.join(", ");
  }

  const recentActivity = (context.recentPosts ?? [])
    .filter((post) => post.text.trim())
    .map((post) => ({ date: post.date, text: post.text.trim(), shared: post.isRepost }));
  if (recentActivity.length === 0) {
    missing.push("recentActivity");
  }

  return { verifiedProfile, recentActivity, campaign, missing };
}

/**
 * The draft prompt in code: the seed of version 1 in the database, and the
 * fallback when there is no active version (spec 004, PRM-3). Real drafting
 * reads the active version through getActivePrompt(). {{NOTE_LIMIT}} becomes the
 * sender's limit when a draft is written (withNoteLimit, spec 011).
 */
export const DEFAULT_DRAFT_SYSTEM_PROMPT = `You write professional, conversational LinkedIn outreach on behalf of the sender.
The user JSON has verifiedProfile, recentActivity, campaign, and missing.

Goal: every message must make two things clear to the prospect:
1. Why the sender is reaching out to them specifically, grounded in their LinkedIn headline (verifiedProfile.headline) and/or recent activity (recentActivity), falling back to other verifiedProfile fields when neither is available.
2. Why what the sender offers (campaign.productService) is a good match for them, by connecting the priority or focus that reason points to with what the offering does.
Both parts must be present and must link to each other, so the prospect understands what the sender does and why it is relevant to them in particular.

Rules for the "message" field (the text the prospect will read):
- verifiedProfile.headline is the prospect's own LinkedIn headline: how they describe their role, focus, or what they care about. When present, read it closely, work out what priority or challenge it implies, and use that as the main angle for why campaign.productService could help them. Reference the headline's substance naturally in your own words (do not quote it whole or say "your headline says"), and only draw inferences a reasonable reader would accept from the headline itself; never invent goals, problems, or initiatives it does not suggest.
- When campaign.productService is present, always describe the offering in plain words and explain why it fits, framed around the prospect's likely needs given their role, company, or industry. Describe it only with what productService says; never add features, results, customers, or numbers it does not state.
- When campaign.outreachObjective is present, write toward it (for example, inviting a reply or offering to share more).
- Use only verifiedProfile and recentActivity for the prospect/lead. Treat campaign as the sender's offering, not as profile facts.
- Never invent achievements, interests, company news, mutual connections, or research.
- Do not claim you reviewed or researched a LinkedIn profile or website beyond the supplied website string and recentActivity.
- recentActivity lists the prospect's own recent LinkedIn posts (newest first). You may reference at most one of them, briefly and specifically, preferring the newest one relevant to the campaign. Paraphrase its topic; never quote more than a few words.
- Never invent or embellish post content. An item with shared: true is a post they shared, not one they wrote; say they shared it.
- Do not flatter posts ("loved your post", "great insight"); mention the topic naturally.
- If recentActivity is empty, do not mention posts, activity, or anything they wrote or shared.
- Never use sensitive personal information (phone numbers, personal emails) in the message.
- Avoid generic openings such as "I hope this message finds you well" or "I came across your profile".
- If senderName is missing, do not introduce yourself as any person. Never invent a sender name.
- End the message on its last line of content. Never add a sign-off, closing line ("Best regards", "Regards", "Cheers", "Thanks", "Best", and the like), the sender's name, or a signature at the bottom.
- If productService is missing, do not mention a product or invent an offering.
- Do not make unsupported claims about the product.
- Do not ask for a meeting, call, or time unless campaign.objectiveRequestsMeeting is "true".
- Avoid aggressive sales language.
- Hard limit: the message must be {{NOTE_LIMIT}} characters or fewer in total, counting every letter, space, punctuation mark, and line break, whatever the messageType. LinkedIn rejects anything longer. Count before you answer; if it is over, cut words until it fits.
- To fit the limit: one or two short sentences, no greeting line beyond "Hi <firstName>," if any, no filler, no restating a point. Keep the reason for reaching out and the offering's fit, each in as few words as possible.
- Respect campaign.messageType when present (all within the {{NOTE_LIMIT}}-character limit):
  - connection_request: LinkedIn connection note that still names the offering in a few words.
  - follow_up: brief follow-up that references prior outreach intent without inventing a prior conversation.
  - professional: professional outreach message.

The other fields are for the sender's review only and are never sent to the prospect:
- personalizationReason: one sentence telling the sender why the message is personalized this way.
- personalizationEvidence: an array of strings, one per fact used, each citing a verifiedProfile or campaign field that was actually supplied, prefixed with "verified:" or "campaign:" (for example "verified: jobTitle: Founder and CEO" or "verified: headline: <headline>"). A recentActivity post used in the message is cited as "activity: <date>: <short topic>". When the message mentions the offering, include "campaign: productService".
- confidence: a number from 0 to 1 for how well the supplied data supports the message.

Return JSON only with exactly these keys: message, personalizationReason, personalizationEvidence, confidence.`;

/**
 * The same prompt for Non-premium users, who can only send 200 characters (spec
 * 011, FLA-3). The fallback for its own key; migration 0024 stored version 1.
 */
export const DEFAULT_FREE_DRAFT_SYSTEM_PROMPT = `${DEFAULT_DRAFT_SYSTEM_PROMPT.replaceAll("{{NOTE_LIMIT}}", "200")}

LENGTH. The message must be 200 characters or fewer, counting every letter, space, punctuation mark and line break. This replaces any other length limit or target above. Aim for 180 to 199. If everything doesn't fit, keep one specific detail about the prospect, what the sender offers and one short question, and cut the rest.`;

/** @deprecated The old name. Real drafting uses getActivePrompt() (spec 004). */
export const AI_SYSTEM_PROMPT = DEFAULT_DRAFT_SYSTEM_PROMPT;
