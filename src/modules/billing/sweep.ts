import type { Prisma } from "@prisma/client";
import { isAdminEmail } from "@/lib/adminEmails";
import { prisma } from "@/lib/db";
import { utcDateOnly } from "@/lib/dates";
import { DAY_MS, GRACE_WARNING_DAYS, REMINDER_DAYS, freePeriodDays } from "./config";
import { sendBillingEmail } from "./emails";
import {
  billingUserSelect,
  contextFromEnv,
  effectiveFreePeriodEnd,
  getBillingState,
  graceEndsAt,
  loadEnforcedFrom,
  unpaidUserWhere,
} from "./state";

/**
 * Spec 006, PAY-10: the hourly billing sweep. It only sends emails; the hold
 * itself is computed from dates on every request, so a late sweep never gives
 * free use.
 */

/** Resend's free tier allows 100 emails a day; launch emails stay under this per UTC day. */
function launchEmailsPerDay(): number {
  const parsed = Number(process.env.BILLING_LAUNCH_EMAILS_PER_DAY);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 80;
}

const sweepSelect = {
  ...billingUserSelect,
  id: true,
  name: true,
  stripeSubscriptionId: true,
  createdAt: true,
} as const;

export type SweepResult = {
  enforced: boolean;
  reminders: number;
  holds: number;
  graceEnding: number;
  launch: number;
  failed: number;
};

/** `userWhere` narrows the sweep to some users (scripts/test-billing.ts); omit it in production. */
export async function runBillingSweep(
  now = new Date(),
  options: { userWhere?: Prisma.UserWhereInput } = {},
): Promise<SweepResult> {
  const scope = options.userWhere ?? {};
  const result: SweepResult = { enforced: false, reminders: 0, holds: 0, graceEnding: 0, launch: 0, failed: 0 };
  const enforcedFrom = await loadEnforcedFrom();
  const ctx = contextFromEnv(enforcedFrom);
  if (!ctx.enforced) {
    return result;
  }
  result.enforced = true;

  async function send(run: () => Promise<boolean>, counter: keyof Omit<SweepResult, "enforced" | "failed">) {
    try {
      if (await run()) {
        result[counter] += 1;
      }
    } catch {
      result.failed += 1;
    }
  }

  // 1. Reminder: free, ≤ 2 days left, no card. Keyed by the end date, so an
  // extension gets a fresh reminder.
  const soon = new Date(now.getTime() + REMINDER_DAYS * DAY_MS);
  const reminderCandidates = await prisma.user.findMany({
    where: { AND: [scope, unpaidUserWhere(now, ctx.graceDays), { freePeriodEndsAt: { gt: now, lte: soon } }] },
    select: sweepSelect,
  });
  for (const user of reminderCandidates) {
    if (getBillingState(user, now, ctx) !== "free" || !user.freePeriodEndsAt) {
      continue;
    }
    const end = user.freePeriodEndsAt;
    await send(
      () =>
        sendBillingEmail({
          user,
          type: "reminder_sent",
          key: `reminder:${user.id}:${end.toISOString()}`,
          template: { kind: "reminder", freePeriodEndsAt: end },
        }),
      "reminders",
    );
  }

  // 2. Hold started. One email per hold: keyed by the free period end and the
  // subscription, so a new end date or a new subscription that ends sends again.
  const holdCandidates = await prisma.user.findMany({
    where: {
      AND: [
        scope,
        unpaidUserWhere(now, ctx.graceDays),
        { OR: [{ freePeriodEndsAt: { lte: now } }, ...(enforcedFrom ? [{ freePeriodEndsAt: null }] : [])] },
      ],
    },
    select: sweepSelect,
  });
  for (const user of holdCandidates) {
    if (getBillingState(user, now, ctx) !== "on_hold") {
      continue;
    }
    const end = effectiveFreePeriodEnd(user, ctx);
    await send(
      () =>
        sendBillingEmail({
          user,
          type: "hold_email_sent",
          key: `hold:${user.id}:${end?.toISOString() ?? "-"}:${user.stripeSubscriptionId ?? "-"}`,
          template: { kind: "hold", subscriptionEnded: Boolean(user.stripeSubscriptionId) },
        }),
      "holds",
    );
  }

  // 3. Grace ending: past_due, 7 days before the 30-day grace ends.
  const warnFrom = new Date(now.getTime() - (ctx.graceDays - GRACE_WARNING_DAYS) * DAY_MS);
  const graceCandidates = await prisma.user.findMany({
    where: {
      AND: [
        scope,
        {
          subscriptionStatus: "past_due",
          pastDueSince: { lte: warnFrom, gt: new Date(now.getTime() - ctx.graceDays * DAY_MS) },
        },
      ],
    },
    select: sweepSelect,
  });
  for (const user of graceCandidates) {
    const graceEnd = graceEndsAt(user, ctx.graceDays);
    if (!graceEnd || !user.pastDueSince || isAdminEmail(user.email)) {
      continue;
    }
    const since = user.pastDueSince;
    await send(
      () =>
        sendBillingEmail({
          user,
          type: "grace_ending_sent",
          key: `grace_ending:${user.id}:${since.toISOString()}`,
          template: { kind: "grace_ending", graceEndsAt: graceEnd },
        }),
      "graceEnding",
    );
  }

  // 4. Launch email (PAY-2, PAY-11): users who existed at launch and are still
  // in their free period, spread across days to stay under the email quota.
  if (enforcedFrom) {
    const sentToday = await prisma.billingEvent.count({
      where: { type: "launch_email_sent", createdAt: { gte: utcDateOnly(now) } },
    });
    const budget = launchEmailsPerDay() - sentToday;
    if (budget > 0) {
      const launchCandidates = await prisma.user.findMany({
        where: {
          AND: [
            scope,
            {
              createdAt: { lte: enforcedFrom },
              freePeriodEndsAt: { gt: now },
              billingEvents: { none: { type: "launch_email_sent" } },
            },
          ],
        },
        select: sweepSelect,
        orderBy: { createdAt: "asc" },
        take: budget,
      });
      for (const user of launchCandidates) {
        if (getBillingState(user, now, ctx) !== "free" || !user.freePeriodEndsAt) {
          continue;
        }
        const end = user.freePeriodEndsAt;
        await send(
          () =>
            sendBillingEmail({
              user,
              type: "launch_email_sent",
              key: `launch:${user.id}`,
              template: { kind: "launch", freePeriodEndsAt: end },
            }),
          "launch",
        );
      }
    }
  }

  return result;
}

export type LaunchResult =
  | { launched: true; enforcedFrom: Date; users: number; freePeriodEndsAt: Date }
  | { launched: false; reason: "already_launched"; enforcedFrom: Date }
  | { launched: false; reason: "not_enforced" };

/**
 * PAY-2 / PAY-11: run once when enforcement is first turned on. Every existing
 * user's free period ends 7 days after launch. Claiming BillingSettings.enforcedFrom
 * and the backfill are one transaction, so a second run changes nothing.
 * Launch emails go out from the sweep.
 */
export async function launchBilling(
  now = new Date(),
  options: { enforced: boolean; userWhere?: Prisma.UserWhereInput },
): Promise<LaunchResult> {
  if (!options.enforced) {
    return { launched: false, reason: "not_enforced" };
  }
  const endsAt = new Date(now.getTime() + freePeriodDays() * DAY_MS);
  return prisma.$transaction(async (tx) => {
    await tx.billingSettings.upsert({ where: { id: 1 }, create: { id: 1 }, update: {} });
    const claimed = await tx.billingSettings.updateMany({
      where: { id: 1, enforcedFrom: null },
      data: { enforcedFrom: now },
    });
    if (claimed.count === 0) {
      const row = await tx.billingSettings.findUniqueOrThrow({ where: { id: 1 } });
      return { launched: false, reason: "already_launched", enforcedFrom: row.enforcedFrom! } as const;
    }
    const updated = await tx.user.updateMany({
      where: { AND: [options.userWhere ?? {}, { createdAt: { lte: now } }] },
      data: { freePeriodEndsAt: endsAt },
    });
    return { launched: true, enforcedFrom: now, users: updated.count, freePeriodEndsAt: endsAt } as const;
  });
}
