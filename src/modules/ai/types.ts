import type { AiDraftOutput } from "@/modules/ai/output";
import type { FitBatchResult, FitCampaign, FitCandidate } from "@/modules/ai/fit";

export type OutreachMessageType =
  | "connection_request"
  | "follow_up"
  | "professional";

export type DraftContext = {
  senderName?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  prospectName: string;
  jobTitle?: string | null;
  headline?: string | null;
  companyName?: string | null;
  companySize?: string | null;
  location?: string | null;
  industry?: string | null;
  summary?: string | null;
  website?: string | null;
  campaignName: string;
  campaignDescription?: string | null;
  campaignContext?: string | null;
  messageType?: OutreachMessageType;
  /** The prospect's recent LinkedIn posts, newest first. */
  recentPosts?: Array<{ date: string; text: string; isRepost: boolean }>;
  icpTitles: string[];
  icpIndustries: string[];
  icpLocations: string[];
  productService?: string;
  outreachObjective?: string;
  tone?: string;
};

export type GeneratedDraft = AiDraftOutput & {
  provider: string;
  model: string;
  demo: boolean;
};

export interface AiProvider {
  id: string;
  label: string;
  model: string;
  generate(context: DraftContext): Promise<GeneratedDraft>;
  /** Rates a batch of discovery candidates 1-100 against a campaign, in one call. */
  scoreFitBatch(campaign: FitCampaign, candidates: FitCandidate[]): Promise<FitBatchResult>;
}

export interface MessageGenerator {
  id: string;
  generateDraft(context: DraftContext): Promise<{ body: string; source: string }>;
}
