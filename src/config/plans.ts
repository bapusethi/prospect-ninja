/**
 * Payment plans and their limits (spec 010, PLN-1). This is the only place the
 * numbers live: change one here and deploy. Prices are set in Stripe.
 *
 * The daily limit on message approvals equals connectionRequestsPerUserPerDay.
 * Days are UTC days; unused requests don't carry over.
 */
export const PLANS = {
  starter: {
    name: "Starter",
    prospectsPerCampaignPerDay: 15,
    connectionRequestsPerUserPerDay: 15,
    connectionRequestsPerUserPerWeek: 200,
  },
  growth: {
    name: "Growth",
    prospectsPerCampaignPerDay: 30,
    connectionRequestsPerUserPerDay: 30, // Unipile refuses more than 50 a day by default
    connectionRequestsPerUserPerWeek: 200, // LinkedIn: ~200 a week on a paid account
  },
} as const satisfies Record<string, PlanLimits>;

export type PlanLimits = {
  name: string;
  prospectsPerCampaignPerDay: number;
  connectionRequestsPerUserPerDay: number;
  /** Not enforced yet: it ships with the sending limits (PLN-8). */
  connectionRequestsPerUserPerWeek: number;
};

export type PlanId = keyof typeof PLANS;

export const PLAN_IDS = Object.keys(PLANS) as PlanId[];

/** The plan of anyone without one. */
export const DEFAULT_PLAN: PlanId = "starter";

export function isPlanId(value: unknown): value is PlanId {
  return typeof value === "string" && (PLAN_IDS as string[]).includes(value);
}
