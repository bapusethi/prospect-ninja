import { resolveAuthUrl } from "@/lib/auth-env";

function optional(name: string): string | undefined {
  const value = process.env[name];
  if (!value || value.trim().length === 0) {
    return undefined;
  }
  return value;
}

/** DRAFT_CANDIDATES: a whole number from 1 to 5, default 3. */
function draftCandidates(value: string | undefined): number {
  const parsed = value === undefined ? NaN : Number(value);
  if (!Number.isInteger(parsed)) {
    return 3;
  }
  return Math.min(5, Math.max(1, parsed));
}

/** UNIPILE_DAILY_SEARCH_BUDGET: a whole number from 0 up, default 60. */
function searchBudget(value: string | undefined): number {
  const parsed = value === undefined ? NaN : Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : 60;
}

export const env = {
  databaseUrl: process.env.DATABASE_URL,
  authSecret: process.env.AUTH_SECRET,
  authUrl: resolveAuthUrl(),
  openaiApiKey: optional("OPENAI_API_KEY"),
  openaiModel: optional("OPENAI_MODEL") ?? "gpt-4o-mini",
  aiProvider: optional("AI_PROVIDER") ?? "auto",
  /** Spec 007: the model the connection-note judge uses; defaults to the drafting model. */
  judgeModel: optional("JUDGE_MODEL"),
  /** Spec 008, BO3-5: drafts written per prospect, best kept by the judge (1–5; 1 = no judge). */
  draftCandidates: draftCandidates(optional("DRAFT_CANDIDATES")),
  cronSecret: optional("CRON_SECRET"),
  unipileApiKey: optional("UNIPILE_API_KEY"),
  /**
   * LinkedIn search requests discovery may make per Unipile account per UTC
   * day. LinkedIn (through Unipile) allows about 100; the rest is headroom.
   */
  unipileDailySearchBudget: searchBudget(optional("UNIPILE_DAILY_SEARCH_BUDGET")),
  /** Webhook endpoint secret from the Unipile dashboard; verifies unipile-signature. */
  unipileWebhookSecret: optional("UNIPILE_WEBHOOK_SECRET"),
  /** Set UNIPILE_WEBHOOK_VERIFY="false" to accept webhooks without checking the signature. */
  unipileWebhookVerify: optional("UNIPILE_WEBHOOK_VERIFY")?.toLowerCase() !== "false",
  heyreachApiKey: optional("HEYREACH_API_KEY"),
  heyreachApiBaseUrl: optional("HEYREACH_API_BASE_URL"),
  rocketreachApiKey: optional("ROCKETREACH_API_KEY"),
  rocketreachApiBaseUrl:
    optional("ROCKETREACH_API_BASE_URL") ?? "https://api.rocketreach.co/api/v2",
  /**
   * "legacy" uses /person/search (Essentials, Pro, Ultimate plans).
   * "universal" uses /universal/person/search (Universal Credits plans).
   */
  rocketreachApiMode:
    optional("ROCKETREACH_API_MODE") === "universal" ? "universal" : "legacy",
};

export function requireDatabaseUrl(): string {
  if (!env.databaseUrl) {
    throw new Error("DATABASE_URL is not set.");
  }
  return env.databaseUrl;
}
