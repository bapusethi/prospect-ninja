import { z } from "zod";
import { PLANS, PLAN_IDS } from "@/config/plans";

const stringList = z
  .array(z.string().trim().min(1).max(120))
  .max(40)
  .default([]);

export const COMPANY_SIZES = [
  { id: "1-10", label: "1–10", min: 1, max: 10 },
  { id: "11-50", label: "11–50", min: 11, max: 50 },
  { id: "51-200", label: "51–200", min: 51, max: 200 },
  { id: "201-500", label: "201–500", min: 201, max: 500 },
  { id: "501+", label: "501+", min: 501, max: undefined },
] as const;

export const MESSAGE_TONES = [
  "professional",
  "friendly",
  "conversational",
  "direct",
] as const;

export const companySizeSchema = z.enum([
  "1-10",
  "11-50",
  "51-200",
  "201-500",
  "501+",
]);

export const toneSchema = z.enum(MESSAGE_TONES);

/** Default minimum AI fit score (1-100) for a candidate to become a prospect. */
export const DEFAULT_MIN_MATCH_SCORE = 50;

export const icpSchema = z.object({
  jobTitles: stringList,
  industries: stringList,
  locations: stringList,
  companySize: companySizeSchema.optional(),
  companySizeMin: z.number().int().min(1).optional(),
  companySizeMax: z.number().int().min(1).optional(),
  keywords: stringList,
  exclusions: stringList,
  productService: z.string().trim().max(2000).default(""),
  tone: toneSchema.default("professional"),
});

export type Icp = z.infer<typeof icpSchema>;

export const campaignInputSchema = z.object({
  name: z.string().trim().min(2, "Campaign name is required.").max(120),
  description: z
    .string()
    .trim()
    .min(10, "Add a short campaign description.")
    .max(1000),
  isActive: z.boolean().default(true),
  /** The campaign's own lower cap (spec 010, PLN-7). Null: the plan's limit. Missing: unchanged. */
  dailyDiscoverLimit: z.preprocess(normalizeDailyCap, z.number().int().nullable().optional()),
  /** 1-100; missing means DEFAULT_MIN_MATCH_SCORE. Clamped when saved. */
  minMatchScore: z.preprocess(
    (value) => (value === undefined || value === null || value === "" ? undefined : Number(value)),
    z.number().int("Minimum match score must be a whole number.").min(1).max(100).optional(),
  ),
  icp: z.object({
    jobTitles: stringList,
    industries: stringList,
    locations: stringList,
    companySize: companySizeSchema.optional(),
    /** Exact employee range (e.g. 1–50); takes precedence over companySize. */
    companySizeMin: z.number().int().min(1).optional(),
    companySizeMax: z.number().int().min(1).optional(),
    keywords: stringList,
    exclusions: stringList,
    productService: z
      .string()
      .trim()
      .min(10, "Describe the product or service.")
      .max(2000),
    tone: toneSchema,
  }),
});

export type CampaignInput = z.infer<typeof campaignInputSchema>;

export const campaignStatusSchema = z.object({
  isActive: z.boolean(),
});

export function companySizeBounds(
  size: z.infer<typeof companySizeSchema> | undefined,
): {
  companySizeMin?: number;
  companySizeMax?: number;
} {
  if (!size) {
    return {};
  }
  const match = COMPANY_SIZES.find((item) => item.id === size);
  return {
    companySizeMin: match?.min,
    companySizeMax: match?.max,
  };
}

/** The ICP's employee range as a RocketReach-style string: "1-50", "501+". */
export function companySizeRange(icp: {
  companySizeMin?: number;
  companySizeMax?: number;
}): string | undefined {
  if (!icp.companySizeMin) {
    return undefined;
  }
  return icp.companySizeMax
    ? `${icp.companySizeMin}-${icp.companySizeMax}`
    : `${icp.companySizeMin}+`;
}

export function parseIcp(value: unknown): Icp {
  return icpSchema.parse(value ?? {});
}

const HIGHEST_PROSPECT_LIMIT = Math.max(
  ...PLAN_IDS.map((plan) => PLANS[plan].prospectsPerCampaignPerDay),
);

/**
 * A campaign's own daily cap: a whole number from 1. Null (no cap, the plan's
 * limit applies) when empty, invalid, or no lower than any plan's limit.
 */
export function normalizeDailyCap(value: unknown): number | null | undefined {
  if (value === undefined) {
    return undefined;
  }
  const cap = Math.trunc(Number(value));
  if (!cap || cap >= HIGHEST_PROSPECT_LIMIT) {
    return null;
  }
  return Math.max(cap, 1);
}

export function clampMinMatchScore(value: number | undefined): number {
  if (value === undefined || value === null || Number.isNaN(value)) {
    return DEFAULT_MIN_MATCH_SCORE;
  }
  return Math.min(Math.max(Math.trunc(value), 1), 100);
}
