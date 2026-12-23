import type { Prisma, UserBilling } from "@prisma/client";
import { isAdminEmail } from "@/lib/adminEmails";
import { prisma } from "@/lib/db";
import { DEFAULT_PLAN, isPlanId, type PlanId } from "@/config/plans";
import { DAY_MS, isBillingActive, paymentGraceDays } from "./config";
import { chosenPlan, effectivePlan, planSource, planStartsAt, type PlanSource } from "./plans";

/**
 * Spec 006 — billing state, computed on every request and never stored.
 * A user is billed only if they have a free period end date: users without
 * one are exempt until an admin gives them a date (PAY-2).
 */

export type BillingState = "exempt" | "paid" | "free" | "on_hold";

/** What the state depends on: the user's email and their UserBilling row (if any). */
export type BillingUser = {
  email: string;
  freePeriodEndsAt: Date | null;
  subscriptionStatus: string | null;
  pastDueSince: Date | null;
};

export type BillingContext = {
  /** Stripe is configured (PAY-11). Without it, everyone is exempt. */
  active: boolean;
  graceDays: number;
};

/** A UserBilling row's fields, or all empty for a user without one. */
export type BillingRow = Omit<UserBilling, "id" | "userId" | "createdAt" | "updatedAt">;

export const EMPTY_BILLING: BillingRow = {
  freePeriodEndsAt: null,
  stripeCustomerId: null,
  stripeSubscriptionId: null,
  subscriptionStatus: null,
  cancelAtPeriodEnd: false,
  currentPeriodEnd: null,
  pastDueSince: null,
  plan: null,
  planOverride: null,
  previousPlan: null,
  planChangedAt: null,
};

/** Select on User: the email plus the billing row. Flatten with `withBilling`. */
export const userBillingSelect = { email: true, billing: true } as const;

/** A user's fields merged with their billing row (empty when they have none). */
export function withBilling<T extends { billing: UserBilling | null }>(
  user: T,
): Omit<T, "billing"> & BillingRow {
  const { billing, ...rest } = user;
  const row: BillingRow = billing
    ? {
        freePeriodEndsAt: billing.freePeriodEndsAt,
        stripeCustomerId: billing.stripeCustomerId,
        stripeSubscriptionId: billing.stripeSubscriptionId,
        subscriptionStatus: billing.subscriptionStatus,
        cancelAtPeriodEnd: billing.cancelAtPeriodEnd,
        currentPeriodEnd: billing.currentPeriodEnd,
        pastDueSince: billing.pastDueSince,
        plan: billing.plan,
        planOverride: billing.planOverride,
        previousPlan: billing.previousPlan,
        planChangedAt: billing.planChangedAt,
      }
    : EMPTY_BILLING;
  return { ...rest, ...row };
}

const PAID_STATUSES = ["trialing", "active"];

export function contextFromEnv(): BillingContext {
  return { active: isBillingActive(), graceDays: paymentGraceDays() };
}

/** End of the 30-day grace that started with the first failed charge (PAY-9). */
export function graceEndsAt(
  user: Pick<BillingUser, "subscriptionStatus" | "pastDueSince">,
  graceDays = paymentGraceDays(),
): Date | null {
  if (user.subscriptionStatus !== "past_due" || !user.pastDueSince) {
    return null;
  }
  return new Date(user.pastDueSince.getTime() + graceDays * DAY_MS);
}

/** "Paid" as defined in spec 006 §5. */
export function isPaid(
  user: Pick<BillingUser, "subscriptionStatus" | "pastDueSince">,
  now: Date,
  graceDays = paymentGraceDays(),
): boolean {
  const status = user.subscriptionStatus;
  if (status && PAID_STATUSES.includes(status)) {
    return true;
  }
  if (status === "past_due") {
    // pastDueSince is set by the webhook that reports past_due; until it is
    // stored, the grace has only just started.
    const end = graceEndsAt(user, graceDays);
    return !end || now < end;
  }
  return false;
}

/** The state table in spec 006 §5, in order. Pure. */
export function getBillingState(
  user: BillingUser,
  now: Date,
  ctx: BillingContext = contextFromEnv(),
): BillingState {
  if (!ctx.active || isAdminEmail(user.email)) {
    return "exempt";
  }
  if (isPaid(user, now, ctx.graceDays)) {
    return "paid";
  }
  const end = user.freePeriodEndsAt;
  if (!end) {
    return "exempt";
  }
  return now < end ? "free" : "on_hold";
}

/** Whole days left, rounded up ("1 day left" until the very end). Never negative. */
export function daysLeft(end: Date | null, now: Date): number | null {
  if (!end) {
    return null;
  }
  return Math.max(Math.ceil((end.getTime() - now.getTime()) / DAY_MS), 0);
}

export type BillingInfo = {
  state: BillingState;
  freePeriodEndsAt: string | null;
  daysLeft: number | null;
  subscriptionStatus: string | null;
  cancelAtPeriodEnd: boolean;
  currentPeriodEnd: string | null;
  graceEndsAt: string | null;
  hasCustomer: boolean;
  /** The user has had a subscription (hold screen: "Your subscription has ended"). */
  hadSubscription: boolean;
  /** Spec 010: the plan whose limits apply now. */
  plan: PlanId;
  /** The plan that applies from `planStartsAt` (the same as `plan` when that is null). */
  chosenPlan: PlanId;
  planStartsAt: string | null;
  planSource: PlanSource;
  /** The plan they picked or pay for, whatever an admin set. Preselected in the plan form. */
  ownPlan: PlanId;
};

export function billingInfoFrom(row: BillingRow & { email: string }, now: Date, ctx: BillingContext): BillingInfo {
  const end = row.freePeriodEndsAt;
  const grace = graceEndsAt(row, ctx.graceDays);
  return {
    state: getBillingState(row, now, ctx),
    freePeriodEndsAt: end?.toISOString() ?? null,
    daysLeft: daysLeft(end, now),
    subscriptionStatus: row.subscriptionStatus,
    cancelAtPeriodEnd: row.cancelAtPeriodEnd,
    currentPeriodEnd: row.currentPeriodEnd?.toISOString() ?? null,
    graceEndsAt: grace?.toISOString() ?? null,
    hasCustomer: Boolean(row.stripeCustomerId),
    hadSubscription: Boolean(row.stripeSubscriptionId),
    plan: effectivePlan(row, now),
    chosenPlan: chosenPlan(row),
    planStartsAt: planStartsAt(row, now)?.toISOString() ?? null,
    planSource: planSource(row),
    ownPlan: isPlanId(row.plan) ? row.plan : DEFAULT_PLAN,
  };
}

/** A user's email and billing row, flattened. Null if the user is gone. */
export async function loadUserBilling(userId: string) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: userBillingSelect });
  return user ? withBilling(user) : null;
}

/** GET /api/v1/billing, the banner and the hold screen. Null if the user is gone. */
export async function getBillingInfo(userId: string, now = new Date()): Promise<BillingInfo | null> {
  const row = await loadUserBilling(userId);
  return row ? billingInfoFrom(row, now, contextFromEnv()) : null;
}

export async function getUserBillingState(userId: string, now = new Date()): Promise<BillingState> {
  const ctx = contextFromEnv();
  if (!ctx.active) {
    return "exempt";
  }
  const row = await loadUserBilling(userId);
  if (!row) {
    // A user that no longer exists has nothing to unlock.
    return "on_hold";
  }
  return getBillingState(row, now, ctx);
}

export const BILLING_REQUIRED_MESSAGE = "Your free period has ended. Add a card to continue.";

/** PAY-6: mapped to 402 `billing_required` in lib/http.ts. */
export class BillingRequiredError extends Error {
  readonly code = "billing_required";

  constructor() {
    super(BILLING_REQUIRED_MESSAGE);
    this.name = "BillingRequiredError";
  }
}

/** PAY-6: throws BillingRequiredError when the user is on hold. The one shared check. */
export async function assertBillingActive(
  user: { id: string },
  now = new Date(),
): Promise<BillingState> {
  const state = await getUserBillingState(user.id, now);
  if (state === "on_hold") {
    throw new BillingRequiredError();
  }
  return state;
}

/** True when background work for this user must not run (PAY-6). */
export async function isOnHold(userId: string, now = new Date()): Promise<boolean> {
  return (await getUserBillingState(userId, now)) === "on_hold";
}

function adminEmailList(): string[] {
  return (process.env.ADMIN_EMAILS ?? "")
    .split(/[\s,]+/)
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean);
}

// ---------------------------------------------------------------------------
// Prisma filters on User, for the jobs and the admin list. A user without a
// UserBilling row has no end date and no subscription.

function billingIs(where: Prisma.UserBillingWhereInput): Prisma.UserWhereInput {
  return { billing: { is: where } };
}

/** No end date (no row, or no date in it): not billed (PAY-2). */
export const noFreePeriodEndWhere: Prisma.UserWhereInput = {
  OR: [{ billing: { is: null } }, billingIs({ freePeriodEndsAt: null })],
};

/** "Paid" (spec 006 §5). */
export function paidUserWhere(now: Date, graceDays = paymentGraceDays()): Prisma.UserWhereInput {
  return billingIs({
    OR: [
      { subscriptionStatus: { in: PAID_STATUSES } },
      {
        subscriptionStatus: "past_due",
        OR: [{ pastDueSince: null }, { pastDueSince: { gt: new Date(now.getTime() - graceDays * DAY_MS) } }],
      },
    ],
  });
}

/** "Not paid". Spelled out, because NOT over a nullable column drops nulls. */
export function unpaidUserWhere(now: Date, graceDays = paymentGraceDays()): Prisma.UserWhereInput {
  return {
    OR: [
      { billing: { is: null } },
      billingIs({
        OR: [
          { subscriptionStatus: null },
          { subscriptionStatus: { notIn: [...PAID_STATUSES, "past_due"] } },
          { subscriptionStatus: "past_due", pastDueSince: { lte: new Date(now.getTime() - graceDays * DAY_MS) } },
        ],
      }),
    ],
  };
}

/** The free period ends after `now`. */
export function freePeriodOpenWhere(now: Date): Prisma.UserWhereInput {
  return billingIs({ freePeriodEndsAt: { gt: now } });
}

/** The free period has ended by `now`. */
export function freePeriodOverWhere(now: Date): Prisma.UserWhereInput {
  return billingIs({ freePeriodEndsAt: { lte: now } });
}

/** On hold (ignoring the admin exemption). */
export function onHoldUserWhere(now: Date, graceDays = paymentGraceDays()): Prisma.UserWhereInput {
  return { AND: [unpaidUserWhere(now, graceDays), freePeriodOverWhere(now)] };
}

/**
 * Users who are not on hold (exempt, paid or free). Used by the discovery
 * fan-out (DISC-7, PAY-6). Null when billing is not active.
 */
export function activeBillingUserWhere(now = new Date()): Prisma.UserWhereInput | null {
  const ctx = contextFromEnv();
  if (!ctx.active) {
    return null;
  }
  const admins = adminEmailList();
  return {
    OR: [
      ...(admins.length > 0 ? [{ email: { in: admins, mode: "insensitive" as const } }] : []),
      paidUserWhere(now, ctx.graceDays),
      freePeriodOpenWhere(now),
      noFreePeriodEndWhere,
    ],
  };
}

/** Writes billing fields, creating the user's UserBilling row if needed. */
export function upsertUserBilling(
  db: Pick<Prisma.TransactionClient, "userBilling">,
  userId: string,
  data: Partial<BillingRow>,
) {
  return db.userBilling.upsert({
    where: { userId },
    create: { userId, ...data },
    update: data,
  });
}
