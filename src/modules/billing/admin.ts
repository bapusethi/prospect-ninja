import { prisma } from "@/lib/db";
import { getLinkedInConnection } from "@/modules/integrations/service";
import { disconnectUnipile, UNIPILE_PROVIDER } from "@/modules/integrations/unipileAuth";
import { DAY_MS, MAX_FREE_PERIOD_DAYS } from "./config";
import { sendBillingEmail } from "./emails";
import { contextFromEnv, effectiveFreePeriodEnd, getBillingInfo, loadUserBilling, upsertUserBilling } from "./state";
import { BillingApiError } from "./stripe";

/** Spec 006 — admin billing actions (PAY-7, PAY-8). Callers check isAdminEmail on the real user. */

export const DEACTIVATED_MESSAGE = "Disconnected by an administrator.";
const NOTE_MAX = 500;
const EXTEND_DAYS = [7, 14, 30] as const;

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

/** The user, and their current free period end (own date, or launch + 7 days). */
async function loadTarget(userId: string, now: Date) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true, name: true, billing: { select: { freePeriodEndsAt: true } } },
  });
  if (!user) {
    throw new BillingApiError("User not found.", 404);
  }
  const currentEnd = effectiveFreePeriodEnd(
    { freePeriodEndsAt: user.billing?.freePeriodEndsAt ?? null },
    contextFromEnv(now),
  );
  return { id: user.id, email: user.email, name: user.name, currentEnd };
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
    events,
  };
}

/**
 * PAY-8: +7/+14/+30 days from max(current end, now), or a date up to 365 days
 * ahead (a past date ends the free period). Writes a free_period_changed event,
 * and emails the user when the period got longer.
 */
export async function changeFreePeriod(
  adminId: string,
  userId: string,
  input: { days?: unknown; until?: unknown; note?: unknown },
  now = new Date(),
) {
  const note = parseNote(input.note);
  const user = await loadTarget(userId, now);
  const current = user.currentEnd;
  const base = current && current > now ? current : now;

  let next: Date;
  if (input.days !== undefined && input.until !== undefined) {
    throw new BillingApiError("Send either days or until, not both.", 400);
  }
  if (input.days !== undefined) {
    if (!EXTEND_DAYS.includes(input.days as (typeof EXTEND_DAYS)[number])) {
      throw new BillingApiError("days must be 7, 14 or 30.", 400);
    }
    next = new Date(base.getTime() + (input.days as number) * DAY_MS);
  } else if (input.until !== undefined) {
    const parsed = typeof input.until === "string" ? new Date(input.until) : null;
    if (!parsed || Number.isNaN(parsed.getTime())) {
      throw new BillingApiError("until must be an ISO date.", 400);
    }
    next = parsed;
  } else {
    throw new BillingApiError("Send days (7, 14 or 30) or until (ISO date).", 400);
  }
  if (next.getTime() > now.getTime() + MAX_FREE_PERIOD_DAYS * DAY_MS) {
    throw new BillingApiError(`The free period can end at most ${MAX_FREE_PERIOD_DAYS} days from now.`, 400);
  }

  await prisma.$transaction([
    upsertUserBilling(prisma, userId, { freePeriodEndsAt: next }),
    prisma.billingEvent.create({
      data: {
        userId,
        type: "free_period_changed",
        actorUserId: adminId,
        oldEndsAt: current,
        newEndsAt: next,
        note,
      },
    }),
  ]);

  // "N more days": from what they had left (or from now, when on hold).
  const extraDays = Math.round((next.getTime() - base.getTime()) / DAY_MS);
  if (next > base && extraDays >= 1) {
    sendBillingEmail({
      user,
      template: { kind: "extended", days: extraDays, freePeriodEndsAt: next },
    }).catch(() => undefined);
  }

  const info = await getBillingInfo(userId, now);
  return { freePeriodEndsAt: next.toISOString(), state: info?.state ?? null };
}

/**
 * PAY-7: put a user on hold at once and unlink their Unipile account. Refused
 * for paying users. Unipile first: if it fails, nothing changes (502).
 */
export async function deactivateUser(adminId: string, userId: string, input: { note?: unknown }, now = new Date()) {
  const note = parseNote(input.note);
  const user = await loadTarget(userId, now);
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
