import type { Prisma } from "@prisma/client";
import { isAdminEmail } from "@/lib/adminEmails";
import { prisma } from "@/lib/db";
import { utcDateOnly } from "@/lib/dates";
import { DAY_MS, GRACE_WARNING_DAYS, REMINDER_DAYS } from "./config";
import { sendBillingEmail } from "./emails";
import {
  contextFromEnv,
  effectiveFreePeriodEnd,
  freePeriodOpenWhere,
  freePeriodOverWhere,
  getBillingState,
  graceEndsAt,
  unpaidUserWhere,
  withBilling,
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

const sweepSelect = { id: true, email: true, name: true, createdAt: true, billing: true } as const;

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
  const ctx = contextFromEnv(now);
  if (!ctx.enforced) {
    return result;
  }
  result.enforced = true;

  async function find(
    where: Prisma.UserWhereInput,
    extra: { orderBy?: Prisma.UserOrderByWithRelationInput; take?: number } = {},
  ) {
    const rows = await prisma.user.findMany({
      where: { AND: [scope, where] },
      select: sweepSelect,
      orderBy: extra.orderBy,
      take: extra.take,
    });
    return rows.map((row) => withBilling(row));
  }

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
  const reminderCandidates = await find({
    AND: [unpaidUserWhere(now, ctx.graceDays), freePeriodOpenWhere(now, ctx), freePeriodOverWhere(soon, ctx)],
  });
  for (const user of reminderCandidates) {
    const end = effectiveFreePeriodEnd(user, ctx);
    if (getBillingState(user, now, ctx) !== "free" || !end) {
      continue;
    }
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
  const holdCandidates = await find({ AND: [unpaidUserWhere(now, ctx.graceDays), freePeriodOverWhere(now, ctx)] });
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
  const graceCandidates = await find({
    billing: {
      is: {
        subscriptionStatus: "past_due",
        pastDueSince: { lte: warnFrom, gt: new Date(now.getTime() - ctx.graceDays * DAY_MS) },
      },
    },
  });
  for (const user of graceCandidates) {
    const graceEnd = graceEndsAt(user, ctx.graceDays);
    const since = user.pastDueSince;
    if (!graceEnd || !since || isAdminEmail(user.email)) {
      continue;
    }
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

  // 4. Launch email (PAY-2): users who existed at launch (BILLING_ENFORCED_FROM)
  // and are still in their free period, once each, spread across days to stay
  // under the email quota.
  if (ctx.enforcedFrom) {
    const sentToday = await prisma.billingEvent.count({
      where: { type: "launch_email_sent", createdAt: { gte: utcDateOnly(now) } },
    });
    const budget = launchEmailsPerDay() - sentToday;
    if (budget > 0) {
      const launchCandidates = await find(
        {
          AND: [
            { createdAt: { lt: ctx.enforcedFrom } },
            { billingEvents: { none: { type: "launch_email_sent" } } },
            freePeriodOpenWhere(now, ctx),
          ],
        },
        { orderBy: { createdAt: "asc" }, take: budget },
      );
      for (const user of launchCandidates) {
        const end = effectiveFreePeriodEnd(user, ctx);
        if (getBillingState(user, now, ctx) !== "free" || !end) {
          continue;
        }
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
