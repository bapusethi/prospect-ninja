import type { Prisma } from "@prisma/client";
import { isAdminEmail } from "@/lib/adminEmails";
import { prisma } from "@/lib/db";
import {
  DAY_MS,
  PRICE,
  freePeriodDays,
  isBillingEnforced,
  paymentGraceDays,
} from "./config";

/** Spec 006 — billing state, computed on every request and never stored. */

export type BillingState = "exempt" | "paid" | "free" | "on_hold";

/** The User columns the state depends on. */
export type BillingUser = {
  email: string;
  freePeriodEndsAt: Date | null;
  subscriptionStatus: string | null;
  pastDueSince: Date | null;
};

export type BillingContext = {
  enforced: boolean;
  /** BillingSettings.enforcedFrom: launch time (PAY-2), null before launch. */
  enforcedFrom: Date | null;
  freePeriodDays: number;
  graceDays: number;
};

export const billingUserSelect = {
  email: true,
  freePeriodEndsAt: true,
  subscriptionStatus: true,
  pastDueSince: true,
} as const;

const PAID_STATUSES = ["trialing", "active"];

export function contextFromEnv(enforcedFrom: Date | null = null): BillingContext {
  return {
    enforced: isBillingEnforced(),
    enforcedFrom,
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
 * When the free period ends. A null column with enforcement launched counts as
 * launch + 7 days (defensive; launch fills every row). Null before launch: no
 * end yet, so the user is never held.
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
  ctx: BillingContext = contextFromEnv(),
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

export async function loadEnforcedFrom(): Promise<Date | null> {
  const row = await prisma.billingSettings.findUnique({ where: { id: 1 } });
  return row?.enforcedFrom ?? null;
}

/** Context with enforcedFrom loaded only when it can matter. */
async function contextFor(user: Pick<BillingUser, "freePeriodEndsAt">): Promise<BillingContext> {
  const ctx = contextFromEnv();
  if (ctx.enforced && !user.freePeriodEndsAt) {
    ctx.enforcedFrom = await loadEnforcedFrom();
  }
  return ctx;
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

const infoSelect = {
  ...billingUserSelect,
  cancelAtPeriodEnd: true,
  currentPeriodEnd: true,
  stripeCustomerId: true,
  stripeSubscriptionId: true,
} as const;

type InfoRow = Prisma.UserGetPayload<{ select: typeof infoSelect }>;

export function billingInfoFrom(row: InfoRow, now: Date, ctx: BillingContext): BillingInfo {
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

/** GET /api/v1/billing, the banner and the hold screen. Null if the user is gone. */
export async function getBillingInfo(userId: string, now = new Date()): Promise<BillingInfo | null> {
  const row = await prisma.user.findUnique({ where: { id: userId }, select: infoSelect });
  if (!row) {
    return null;
  }
  return billingInfoFrom(row, now, await contextFor(row));
}

export async function getUserBillingState(userId: string, now = new Date()): Promise<BillingState> {
  if (!isBillingEnforced()) {
    return "exempt";
  }
  const row = await prisma.user.findUnique({ where: { id: userId }, select: billingUserSelect });
  if (!row) {
    // A user that no longer exists has nothing to unlock.
    return "on_hold";
  }
  return getBillingState(row, now, await contextFor(row));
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

/** Prisma filter for "paid" (spec 006 §5). */
export function paidUserWhere(now: Date, graceDays = paymentGraceDays()): Prisma.UserWhereInput {
  return {
    OR: [
      { subscriptionStatus: { in: PAID_STATUSES } },
      {
        subscriptionStatus: "past_due",
        OR: [
          { pastDueSince: null },
          { pastDueSince: { gt: new Date(now.getTime() - graceDays * DAY_MS) } },
        ],
      },
    ],
  };
}

/** Prisma filter for "not paid". Spelled out, because NOT over a nullable column drops nulls. */
export function unpaidUserWhere(now: Date, graceDays = paymentGraceDays()): Prisma.UserWhereInput {
  return {
    OR: [
      { subscriptionStatus: null },
      { subscriptionStatus: { notIn: [...PAID_STATUSES, "past_due"] } },
      {
        subscriptionStatus: "past_due",
        pastDueSince: { lte: new Date(now.getTime() - graceDays * DAY_MS) },
      },
    ],
  };
}

/**
 * Prisma filter for users who are not on hold (exempt, paid or free). Used by
 * the discovery fan-out (DISC-7, PAY-6). Null when billing is not enforced.
 */
export async function activeBillingUserWhere(now = new Date()): Promise<Prisma.UserWhereInput | null> {
  const ctx = contextFromEnv(await loadEnforcedFrom());
  if (!ctx.enforced) {
    return null;
  }
  const nullEndIsFree =
    !ctx.enforcedFrom || now < new Date(ctx.enforcedFrom.getTime() + ctx.freePeriodDays * DAY_MS);
  const admins = adminEmailList();
  return {
    OR: [
      ...(admins.length > 0 ? [{ email: { in: admins, mode: "insensitive" as const } }] : []),
      paidUserWhere(now, ctx.graceDays),
      { freePeriodEndsAt: { gt: now } },
      ...(nullEndIsFree ? [{ freePeriodEndsAt: null }] : []),
    ],
  };
}
