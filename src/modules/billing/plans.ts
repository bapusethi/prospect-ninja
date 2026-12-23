import type { Prisma, UserBilling } from "@prisma/client";
import { DEFAULT_PLAN, PLANS, isPlanId, type PlanId, type PlanLimits } from "@/config/plans";
import { nextUtcMidnight, utcDateOnly } from "@/lib/dates";
import { prisma } from "@/lib/db";

/**
 * Spec 010: which plan a user is on. The plan sets limits only; whether they
 * may use the app at all is the billing state (spec 006).
 */

export type PlanRow = Pick<UserBilling, "plan" | "planOverride" | "previousPlan" | "planChangedAt">;

const planSelect = { plan: true, planOverride: true, previousPlan: true, planChangedAt: true } as const;

/** The admin's choice, else the user's (or Stripe's), else Starter (PLN-2). */
export function chosenPlan(row: Pick<PlanRow, "plan" | "planOverride"> | null): PlanId {
  for (const value of [row?.planOverride, row?.plan]) {
    if (isPlanId(value)) {
      return value;
    }
  }
  return DEFAULT_PLAN;
}

/** True on the UTC day the plan changed, while the old one still applies (PLN-1). */
function changedToday(row: PlanRow, now: Date): boolean {
  return Boolean(row.planChangedAt && utcDateOnly(row.planChangedAt) >= utcDateOnly(now));
}

/** The plan whose limits apply at `now`: a change starts at the next 00:00 UTC. */
export function effectivePlan(row: PlanRow | null, now: Date): PlanId {
  if (row && changedToday(row, now) && isPlanId(row.previousPlan)) {
    return row.previousPlan;
  }
  return chosenPlan(row);
}

/** When the chosen plan starts, or null when it already applies. */
export function planStartsAt(row: PlanRow | null, now: Date): Date | null {
  return effectivePlan(row, now) === chosenPlan(row) ? null : nextUtcMidnight(now);
}

/**
 * The columns to write for a plan change. The plan in force at the start of the
 * day is kept, so a second change on the same day doesn't replace it.
 */
export function planChangeData(
  row: PlanRow | null,
  change: Partial<Pick<PlanRow, "plan" | "planOverride">>,
  now: Date,
): Partial<PlanRow> {
  const next = { plan: row?.plan ?? null, planOverride: row?.planOverride ?? null, ...change };
  if (chosenPlan(next) === chosenPlan(row) || (row && changedToday(row, now))) {
    return change;
  }
  return { ...change, previousPlan: effectivePlan(row, now), planChangedAt: now };
}

export async function getUserPlan(userId: string, now = new Date()): Promise<PlanId> {
  const row = await prisma.userBilling.findUnique({ where: { userId }, select: planSelect });
  return effectivePlan(row, now);
}

/** The limits that apply to a user now. The one lookup behind every limit check. */
export async function getUserPlanLimits(userId: string, now = new Date()): Promise<PlanLimits> {
  return PLANS[await getUserPlan(userId, now)];
}

/** A campaign's daily prospect limit: the plan's, or the campaign's own lower cap (PLN-7). */
export function campaignProspectLimit(campaignCap: number | null, limits: PlanLimits): number {
  return Math.min(campaignCap ?? limits.prospectsPerCampaignPerDay, limits.prospectsPerCampaignPerDay);
}

export type PlanSource = "admin" | "stripe" | "trial" | "default";

export function planSource(
  row: Pick<UserBilling, "plan" | "planOverride" | "stripeSubscriptionId"> | null,
): PlanSource {
  if (isPlanId(row?.planOverride)) {
    return "admin";
  }
  if (row?.stripeSubscriptionId) {
    return "stripe";
  }
  return isPlanId(row?.plan) ? "trial" : "default";
}

/** One plan change at a time per user, so two can't both record "the plan before". */
export async function lockPlan(tx: Prisma.TransactionClient, userId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`plan:${userId}`}))`;
}

/** Users whose chosen plan is `plan`, for the admin list. Mirrors chosenPlan(). */
export function chosenPlanWhere(plan: PlanId): Prisma.UserWhereInput {
  const matches: Prisma.UserWhereInput[] = [
    { billing: { is: { planOverride: plan } } },
    { billing: { is: { planOverride: null, plan } } },
  ];
  if (plan === DEFAULT_PLAN) {
    matches.push({ billing: { is: null } }, { billing: { is: { planOverride: null, plan: null } } });
  }
  return { OR: matches };
}
