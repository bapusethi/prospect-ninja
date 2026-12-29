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
  /**
   * The stored system prompt version that wrote this draft (spec 004, PRM-4).
   * null for the prompt in code, an unsaved playground prompt, or demo output.
   */
  promptVersion: number | null;
  /** The prompt `promptVersion` belongs to, when it isn't the usual one (spec 011, FLA-3). */
  promptKey?: string;
  /**
   * The exact system prompt text sent to the model (spec 004, PRM-7): the
   * active version's, the prompt in code, or the playground's. null for demo output.
   */
  systemPrompt: string | null;
};

export type GenerateOptions = {
  /** Use this system prompt instead of the active one (the admin playground, PRM-6). */
  systemPrompt?: string;
  /** The sender's note limit (spec 011, FLA-3). Left out: the prompt's own. */
  noteLimit?: number;
  /** Lengths of drafts already written that were over `noteLimit`. */
  tooLong?: number[];
};

export interface AiProvider {
  id: string;
  label: string;
  model: string;
  generate(context: DraftContext, options?: GenerateOptions): Promise<GeneratedDraft>;
  /** Rates a batch of discovery candidates 1-100 against a campaign, in one call. */
  scoreFitBatch(campaign: FitCampaign, candidates: FitCandidate[]): Promise<FitBatchResult>;
}

export interface MessageGenerator {
  id: string;
  generateDraft(context: DraftContext): Promise<{ body: string; source: string }>;
}
