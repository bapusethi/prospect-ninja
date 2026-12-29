import { parseAiDraftOutput } from "@/modules/ai/output";
import { buildFactPack, objectiveRequestsMeeting } from "@/modules/ai/facts";
import {
  normalizeFitOutput,
  type FitBatchResult,
  type FitCampaign,
  type FitCandidate,
} from "@/modules/ai/fit";
import { DEFAULT_NOTE_LIMIT } from "@/modules/ai/noteLimit";
import type { AiProvider, DraftContext, GeneratedDraft, GenerateOptions } from "@/modules/ai/types";

function hits(text: string, terms: string[]): string[] {
  const haystack = text.toLowerCase();
  return terms.filter((term) => term.trim() && haystack.includes(term.trim().toLowerCase()));
}

/** Rule-based stand-in for the AI fit score, so demo mode makes no API calls. */
export function demoFitScore(
  campaign: FitCampaign,
  candidate: FitCandidate,
): { score: number; reasons: string[] } {
  const role = [candidate.jobTitle, candidate.headline].filter(Boolean).join(" ");
  const everything = [role, candidate.company, candidate.industry, candidate.location, candidate.summary]
    .filter(Boolean)
    .join(" ");
  const excluded = hits(everything, campaign.exclusions);
  if (excluded.length > 0) {
    return { score: 5, reasons: [`Matches exclusion ${excluded.join(", ")}.`] };
  }
  // Mirrors the old keyword rule: any one matching field clears the default
  // minimum of 50; no match at all stays below it.
  let score = 35;
  const reasons: string[] = [];
  const title = hits(role, campaign.jobTitles);
  if (title.length > 0) {
    score += 40;
    reasons.push(`Title matches ${title.join(", ")}.`);
  }
  const industry = hits([candidate.industry, candidate.headline].filter(Boolean).join(" "), campaign.industries);
  if (industry.length > 0) {
    score += 20;
    reasons.push(`Industry matches ${industry.join(", ")}.`);
  }
  const location = campaign.locations.filter((term) =>
    (candidate.location ?? "").toLowerCase().includes((term.split(",")[0] ?? term).trim().toLowerCase()),
  );
  if (location.length > 0) {
    score += 20;
    reasons.push(`Location matches ${location.join(", ")}.`);
  }
  const keywords = hits(everything, campaign.keywords);
  if (keywords.length > 0) {
    score += 10;
    reasons.push(`Keywords match ${keywords.join(", ")}.`);
  }
  return { score: Math.min(score, 100), reasons: reasons.length > 0 ? reasons : ["No targeting field matched."] };
}

export class DemoAiProvider implements AiProvider {
  id = "demo";
  label = "Demo AI provider";
  model = "demo-template";

  async generate(context: DraftContext, options: GenerateOptions = {}): Promise<GeneratedDraft> {
    const pack = buildFactPack(context);
    const first =
      pack.verifiedProfile.firstName ??
      pack.verifiedProfile.prospectName?.split(/\s+/)[0];
    const title = pack.verifiedProfile.jobTitle;
    const company = pack.verifiedProfile.companyName;
    const sender = pack.campaign.senderName;
    const product = pack.campaign.productService;
    const objective = pack.campaign.outreachObjective;

    const messageType = context.messageType ?? "professional";
    const website = pack.verifiedProfile.website;
    const campaignContext = pack.campaign.campaignContext;

    const lines = ["DEMO OUTPUT — generated locally, not by an external AI model.", ""];
    if (first) {
      lines.push(`Hi ${first},`, "");
    }

    if (messageType === "connection_request") {
      const note = [
        title && company
          ? `I'd like to connect given your work as ${title} at ${company}.`
          : company
            ? `I'd like to connect regarding ${company}.`
            : "I'd like to connect based on the campaign context we stored.",
        campaignContext,
        product,
      ]
        .filter(Boolean)
        .join(" ");
      lines.push(note.slice(0, options.noteLimit ?? DEFAULT_NOTE_LIMIT));
    } else if (messageType === "follow_up") {
      lines.push(
        title && company
          ? `Following up on my earlier note about your role as ${title} at ${company}.`
          : "Following up on my earlier outreach note.",
      );
      if (campaignContext) {
        lines.push(campaignContext);
      } else if (product) {
        lines.push(product);
      }
    } else {
      if (title && company) {
        lines.push(
          `Your role as ${title} at ${company} is the verified context used here.`,
        );
      } else if (company) {
        lines.push(`${company} is the verified company on file.`);
      } else {
        lines.push("Reaching out based only on the campaign context we stored.");
      }
      if (website) {
        lines.push(`Company site on file: ${website}.`);
      }
      if (sender) {
        lines.push(`This note is from ${sender}.`);
      }
      if (campaignContext) {
        lines.push(campaignContext);
      } else if (product) {
        lines.push(product);
      }
      if (objective && objectiveRequestsMeeting(objective)) {
        lines.push(objective);
      } else if (objective) {
        lines.push(objective);
      }
    }

    const evidence = [
      ...Object.entries(pack.verifiedProfile)
        .slice(0, 4)
        .map(([key, value]) => `verified:${key}: ${value}`),
      ...Object.entries(pack.campaign)
        .filter(([key]) => key === "productService" || key === "senderName")
        .map(([key, value]) => `campaign:${key}: ${value}`),
    ].slice(0, 6);

    const parsed = parseAiDraftOutput({
      message: lines.join("\n"),
      personalizationReason:
        "Uses verified prospect fields and campaign copy only. DEMO OUTPUT, not an external model.",
      personalizationEvidence:
        evidence.length > 0
          ? evidence
          : ["missing: insufficient verified profile fields"],
      confidence: pack.verifiedProfile.jobTitle && pack.verifiedProfile.companyName ? 0.6 : 0.4,
    });

    return {
      ...parsed,
      provider: this.id,
      model: this.model,
      demo: true,
      // Rule-based: no system prompt is used (spec 004, PRM-3).
      promptVersion: null,
      systemPrompt: null,
    };
  }

  async scoreFitBatch(campaign: FitCampaign, candidates: FitCandidate[]): Promise<FitBatchResult> {
    const output = {
      results: candidates.map((candidate) => ({ key: candidate.key, ...demoFitScore(campaign, candidate) })),
    };
    return {
      ...normalizeFitOutput(output, candidates),
      provider: this.id,
      model: this.model,
      demo: true,
      usage: { inputTokens: 0, outputTokens: 0 },
      latencyMs: 0,
    };
  }
}

export const demoAiProvider = new DemoAiProvider();
