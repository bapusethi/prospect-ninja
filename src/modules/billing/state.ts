import type { Prisma, UserBilling } from "@prisma/client";
import { isAdminEmail } from "@/lib/adminEmails";
import { prisma } from "@/lib/db";
import {
  DAY_MS,
  PRICE,
  billingEnforcedFrom,
  freePeriodDays,
  isBillingEnforced,
  paymentGraceDays,
} from "./config";

/** Spec 006 — billing state, computed on every request and never stored. */

export type BillingState = "exempt" | "paid" | "free" | "on_hold";

/** What the state depends on: the user's email and their UserBilling row (if any). */
export type BillingUser = {
  email: string;
  freePeriodEndsAt: Date | null;
  subscriptionStatus: string | null;
  pastDueSince: Date | null;
};

export type BillingContext = {
  enforced: boolean;
  /** BILLING_ENFORCED_FROM: launch time (PAY-2), null before it is set. */
  enforcedFrom: Date | null;
  freePeriodDays: number;
  graceDays: number;
};

/** A UserBilling row's fields, or all empty for a user without one. */
export type BillingRow = Omit<UserBilling, "userId" | "createdAt" | "updatedAt">;

export const EMPTY_BILLING: BillingRow = {
  freePeriodEndsAt: null,
  stripeCustomerId: null,
  stripeSubscriptionId: null,
  subscriptionStatus: null,
  cancelAtPeriodEnd: false,
  currentPeriodEnd: null,
  pastDueSince: null,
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
      }
    : EMPTY_BILLING;
  return { ...rest, ...row };
}

const PAID_STATUSES = ["trialing", "active"];

export function contextFromEnv(now = new Date()): BillingContext {
  return {
    enforced: isBillingEnforced(now),
    enforcedFrom: billingEnforcedFrom(),
    freePeriodDays: freePeriodDays(),
    graceDays: paymentGraceDays(),
  };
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

/**
 * When the free period ends: the user's own date, or launch + 7 days for users
 * without one (everyone who existed at launch, PAY-2). Null before launch.
 */
export function effectiveFreePeriodEnd(
  user: Pick<BillingUser, "freePeriodEndsAt">,
  ctx: Pick<BillingContext, "enforcedFrom" | "freePeriodDays">,
): Date | null {
  if (user.freePeriodEndsAt) {
    return user.freePeriodEndsAt;
  }
  if (ctx.enforcedFrom) {
    return new Date(ctx.enforcedFrom.getTime() + ctx.freePeriodDays * DAY_MS);
  }
  return null;
}

/** The state table in spec 006 §5, in order. Pure. */
export function getBillingState(
  user: BillingUser,
  now: Date,
  ctx: BillingContext = contextFromEnv(now),
): BillingState {
  if (!ctx.enforced || isAdminEmail(user.email)) {
    return "exempt";
  }
  if (isPaid(user, now, ctx.graceDays)) {
    return "paid";
  }
  const end = effectiveFreePeriodEnd(user, ctx);
  if (!end || now < end) {
    return "free";
  }
  return "on_hold";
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
  price: typeof PRICE;
};

export function billingInfoFrom(row: BillingRow & { email: string }, now: Date, ctx: BillingContext): BillingInfo {
  const end = effectiveFreePeriodEnd(row, ctx);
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
    price: PRICE,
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
  return row ? billingInfoFrom(row, now, contextFromEnv(now)) : null;
}

export async function getUserBillingState(userId: string, now = new Date()): Promise<BillingState> {
  const ctx = contextFromEnv(now);
  if (!ctx.enforced) {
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
// UserBilling row has no end date of their own and no subscription.

const noBillingRow: Prisma.UserWhereInput = { billing: { is: null } };

function billingIs(where: Prisma.UserBillingWhereInput): Prisma.UserWhereInput {
  return { billing: { is: where } };
}

/** Users whose end comes from BILLING_ENFORCED_FROM: no row, or no date in it. */
const usesLaunchEnd: Prisma.UserWhereInput = {
  OR: [noBillingRow, billingIs({ freePeriodEndsAt: null })],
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
      noBillingRow,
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

/** The (effective) free period ends after `now`. */
export function freePeriodOpenWhere(now: Date, ctx: BillingContext = contextFromEnv(now)): Prisma.UserWhereInput {
  const launchEnd = effectiveFreePeriodEnd({ freePeriodEndsAt: null }, ctx);
  return {
    OR: [
      billingIs({ freePeriodEndsAt: { gt: now } }),
      ...(!launchEnd || launchEnd > now ? [usesLaunchEnd] : []),
    ],
  };
}

/** The (effective) free period has ended by `now`. */
export function freePeriodOverWhere(now: Date, ctx: BillingContext = contextFromEnv(now)): Prisma.UserWhereInput {
  const launchEnd = effectiveFreePeriodEnd({ freePeriodEndsAt: null }, ctx);
  return {
    OR: [
      billingIs({ freePeriodEndsAt: { lte: now } }),
      ...(launchEnd && launchEnd <= now ? [usesLaunchEnd] : []),
    ],
  };
}

/** On hold (ignoring the admin exemption). */
export function onHoldUserWhere(now: Date, ctx: BillingContext = contextFromEnv(now)): Prisma.UserWhereInput {
  return { AND: [unpaidUserWhere(now, ctx.graceDays), freePeriodOverWhere(now, ctx)] };
}

/**
 * Users who are not on hold (exempt, paid or free). Used by the discovery
 * fan-out (DISC-7, PAY-6). Null when billing is not enforced.
 */
export function activeBillingUserWhere(now = new Date()): Prisma.UserWhereInput | null {
  const ctx = contextFromEnv(now);
  if (!ctx.enforced) {
    return null;
  }
  const admins = adminEmailList();
  return {
    OR: [
      ...(admins.length > 0 ? [{ email: { in: admins, mode: "insensitive" as const } }] : []),
      paidUserWhere(now, ctx.graceDays),
      freePeriodOpenWhere(now, ctx),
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
