import { PLANS, isPlanId, type PlanId } from "@/config/plans";
import { prisma, runInteractiveTransaction } from "@/lib/db";
import { getLinkedInConnection } from "@/modules/integrations/service";
import { disconnectUnipile, UNIPILE_PROVIDER } from "@/modules/integrations/unipileAuth";
import { DAY_MS, MAX_FREE_PERIOD_DAYS } from "./config";
import { sendBillingEmail } from "./emails";
import { chosenPlan, effectivePlan, planChangeData, planSource, planStartsAt } from "./plans";
import { getBillingInfo, loadUserBilling, upsertUserBilling } from "./state";
import { BillingApiError } from "./stripe";

/** Specs 006 and 010 — admin billing actions (PAY-7, PAY-8, PLN-10). Callers check isAdminEmail on the real user. */

export const DEACTIVATED_MESSAGE = "Disconnected by an administrator.";
const NOTE_MAX = 500;
const EXTEND_DAYS = [7, 14, 30] as const;
/** Most users one bulk action may change (one list page is at most 100). */
export const BULK_MAX_USERS = 500;

function parseNote(note: unknown): string | null {
  if (note === undefined || note === null || note === "") {
    return null;
  }
  if (typeof note !== "string") {
    throw new BillingApiError("note must be a string.", 400);
  }
  const trimmed = note.trim();
  if (trimmed.length > NOTE_MAX) {
    throw new BillingApiError(`note must be at most ${NOTE_MAX} characters.`, 400);
  }
  return trimmed || null;
}

/** The user and their current free period end (null: not billed yet). */
async function loadTarget(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true, name: true, billing: { select: { freePeriodEndsAt: true } } },
  });
  if (!user) {
    throw new BillingApiError("User not found.", 404);
  }
  return { id: user.id, email: user.email, name: user.name, currentEnd: user.billing?.freePeriodEndsAt ?? null };
}

type FreePeriodChange = { days: number } | { until: Date };

/** Checks `{ days }` or `{ until }` (PAY-8). Throws 400 on bad input. */
function parseChange(input: { days?: unknown; until?: unknown }, now: Date): FreePeriodChange {
  if (input.days !== undefined && input.until !== undefined) {
    throw new BillingApiError("Send either days or until, not both.", 400);
  }
  if (input.days !== undefined) {
    if (!EXTEND_DAYS.includes(input.days as (typeof EXTEND_DAYS)[number])) {
      throw new BillingApiError("days must be 7, 14 or 30.", 400);
    }
    return { days: input.days as number };
  }
  if (input.until !== undefined) {
    const parsed = typeof input.until === "string" ? new Date(input.until) : null;
    if (!parsed || Number.isNaN(parsed.getTime())) {
      throw new BillingApiError("until must be an ISO date.", 400);
    }
    if (parsed.getTime() > now.getTime() + MAX_FREE_PERIOD_DAYS * DAY_MS) {
      throw new BillingApiError(`The free period can end at most ${MAX_FREE_PERIOD_DAYS} days from now.`, 400);
    }
    return { until: parsed };
  }
  throw new BillingApiError("Send days (7, 14 or 30) or until (ISO date).", 400);
}

/** Linked = an account still exists at Unipile, so it is still billed. */
export async function unipileLinkStatus(userId: string) {
  const row = await prisma.integrationConnection.findUnique({
    where: { userId_provider: { userId, provider: UNIPILE_PROVIDER } },
    select: { status: true, externalAccountId: true, displayName: true, lastError: true },
  });
  return {
    linked: Boolean(row?.externalAccountId),
    status: row?.status ?? "not_connected",
    displayName: row?.displayName ?? null,
    lastError: row?.lastError ?? null,
  };
}

/** GET /api/admin/billing/:userId — everything the Billing panel shows (PAY-8). */
export async function getAdminBillingPanel(userId: string, now = new Date()) {
  const user = await loadUserBilling(userId);
  if (!user) {
    throw new BillingApiError("User not found.", 404);
  }
  const [billing, unipile, events] = await Promise.all([
    getBillingInfo(userId, now),
    unipileLinkStatus(userId),
    prisma.billingEvent.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      take: 20,
      select: {
        id: true,
        type: true,
        actorUserId: true,
        oldEndsAt: true,
        newEndsAt: true,
        note: true,
        data: true,
        createdAt: true,
      },
    }),
  ]);
  const end = billing?.freePeriodEndsAt ? new Date(billing.freePeriodEndsAt) : null;
  const daysOnHold =
    billing?.state === "on_hold" && end ? Math.floor((now.getTime() - end.getTime()) / DAY_MS) : null;
  const stripeMode = process.env.STRIPE_SECRET_KEY?.startsWith("sk_test_") ? "test/" : "";
  return {
    userId,
    email: user.email,
    billing,
    daysOnHold,
    pastDueSince: user.pastDueSince?.toISOString() ?? null,
    stripeCustomerUrl: user.stripeCustomerId
      ? `https://dashboard.stripe.com/${stripeMode}customers/${user.stripeCustomerId}`
      : null,
    unipile,
    plan: {
      effective: effectivePlan(user, now),
      chosen: chosenPlan(user),
      override: isPlanId(user.planOverride) ? user.planOverride : null,
      source: planSource(user),
      startsAt: planStartsAt(user, now)?.toISOString() ?? null,
      /** The plan a paying user is charged for, when an override gives them another. */
      paysFor:
        billing?.state === "paid" && chosenPlan(user) !== chosenPlan({ plan: user.plan, planOverride: null })
          ? chosenPlan({ plan: user.plan, planOverride: null })
          : null,
    },
    events,
  };
}

/**
 * PLN-10: put a user on a plan by hand, or `null` to follow Stripe (or their
 * trial choice) again. Changes limits only, from the next 00:00 UTC; Stripe is
 * not called. Writes a plan_changed event unless nothing changed.
 */
export async function setPlanOverride(
  adminId: string,
  userId: string,
  input: { plan?: unknown; note?: unknown },
  now = new Date(),
) {
  const note = parseNote(input.note);
  const override = input.plan;
  if (override !== null && !isPlanId(override)) {
    throw new BillingApiError(`plan must be ${Object.keys(PLANS).join(", ")} or null.`, 400);
  }
  await loadTarget(userId);

  const row = await runInteractiveTransaction(async (tx) => {
    // Two changes at once must not both record "the plan before".
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`plan:${userId}`}))`;
    const current = await tx.userBilling.findUnique({ where: { userId } });
    if ((current?.planOverride ?? null) === override) {
      return current;
    }
    const updated = await upsertUserBilling(tx, userId, planChangeData(current, { planOverride: override }, now));
    await tx.billingEvent.create({
      data: {
        userId,
        type: "plan_changed",
        actorUserId: adminId,
        note,
        data: { oldPlan: chosenPlan(current), newPlan: chosenPlan(updated), override } satisfies {
          oldPlan: PlanId;
          newPlan: PlanId;
          override: PlanId | null;
        },
      },
    });
    return updated;
  });

  return {
    userId,
    plan: effectivePlan(row, now),
    chosen: chosenPlan(row),
    source: planSource(row),
    startsAt: planStartsAt(row, now)?.toISOString() ?? null,
  };
}

/**
 * PAY-8: +7/+14/+30 days from max(current end, now), or a date up to 365 days
 * ahead (a past date ends the free period). Giving a user their first end date
 * starts billing for them (PAY-2). Writes a free_period_changed event. Emails
 * the user: their first date, or "N more days" when the period got longer.
 */
export async function changeFreePeriod(
  adminId: string,
  userId: string,
  input: { days?: unknown; until?: unknown; note?: unknown },
  now = new Date(),
) {
  const note = parseNote(input.note);
  const change = parseChange(input, now);
  return applyChange(adminId, await loadTarget(userId), change, note, now);
}

async function applyChange(
  adminId: string,
  user: Awaited<ReturnType<typeof loadTarget>>,
  change: FreePeriodChange,
  note: string | null,
  now: Date,
) {
  const current = user.currentEnd;
  const base = current && current > now ? current : now;
  const next = "days" in change ? new Date(base.getTime() + change.days * DAY_MS) : change.until;

  await prisma.$transaction([
    upsertUserBilling(prisma, user.id, { freePeriodEndsAt: next }),
    prisma.billingEvent.create({
      data: {
        userId: user.id,
        type: "free_period_changed",
        actorUserId: adminId,
        oldEndsAt: current,
        newEndsAt: next,
        note,
      },
    }),
  ]);

  if (!current) {
    // First end date: billing starts for this user (replaces a launch email).
    if (next > now) {
      sendBillingEmail({ user, template: { kind: "started", freePeriodEndsAt: next } }).catch(() => undefined);
    }
  } else {
    // "N more days": from what they had left (or from now, when on hold).
    const extraDays = Math.round((next.getTime() - base.getTime()) / DAY_MS);
    if (next > base && extraDays >= 1) {
      sendBillingEmail({
        user,
        template: { kind: "extended", days: extraDays, freePeriodEndsAt: next },
      }).catch(() => undefined);
    }
  }

  const info = await getBillingInfo(user.id, now);
  return { userId: user.id, freePeriodEndsAt: next.toISOString(), state: info?.state ?? null };
}

/**
 * PAY-8 bulk action on the /admin user list: the same change for many users,
 * each validated, logged and emailed exactly as a single change. Users that
 * no longer exist are reported, not fatal.
 */
export async function changeFreePeriodBulk(
  adminId: string,
  input: { userIds?: unknown; days?: unknown; until?: unknown; note?: unknown },
  now = new Date(),
) {
  const ids = Array.isArray(input.userIds) ? input.userIds.filter((id): id is string => typeof id === "string") : [];
  if (ids.length === 0) {
    throw new BillingApiError("Select at least one user.", 400);
  }
  if (ids.length > BULK_MAX_USERS) {
    throw new BillingApiError(`At most ${BULK_MAX_USERS} users at a time.`, 400);
  }
  const note = parseNote(input.note);
  const change = parseChange(input, now);
  const updated: Array<{ userId: string; freePeriodEndsAt: string; state: string | null }> = [];
  const failed: Array<{ userId: string; error: string }> = [];
  for (const userId of new Set(ids)) {
    try {
      updated.push(await applyChange(adminId, await loadTarget(userId), change, note, now));
    } catch (error) {
      failed.push({ userId, error: error instanceof Error ? error.message : "Failed." });
    }
  }
  return { updated, failed };
}

/**
 * PAY-7: put a user on hold at once and unlink their Unipile account. Refused
 * for paying users. Unipile first: if it fails, nothing changes (502).
 */
export async function deactivateUser(adminId: string, userId: string, input: { note?: unknown }, now = new Date()) {
  const note = parseNote(input.note);
  const user = await loadTarget(userId);
  const info = await getBillingInfo(userId, now);
  if (info?.state === "paid") {
    throw new BillingApiError("Cancel their subscription in Stripe first.", 409, "subscription_active");
  }

  try {
    await disconnectUnipile(userId, { lastError: DEACTIVATED_MESSAGE });
  } catch (error) {
    console.error("[billing] deactivate: Unipile unlink failed:", error instanceof Error ? error.message : error);
    throw new BillingApiError("Unipile could not unlink the account. Nothing was changed.", 502, "unipile_error");
  }

  // Keep an end that is already in the past, so the hold (and its email) is unchanged.
  const current = user.currentEnd;
  const next = current && current <= now ? current : now;
  await prisma.$transaction([
    upsertUserBilling(prisma, userId, { freePeriodEndsAt: next }),
    prisma.billingEvent.create({
      data: {
        userId,
        type: "user_deactivated",
        actorUserId: adminId,
        oldEndsAt: current,
        newEndsAt: next,
        note,
      },
    }),
  ]);

  const [after, connection] = await Promise.all([getBillingInfo(userId, now), getLinkedInConnection(userId)]);
  return { state: after?.state ?? null, connection };
}
