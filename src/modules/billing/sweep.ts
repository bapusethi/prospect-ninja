import type { Prisma } from "@prisma/client";
import { isAdminEmail } from "@/lib/adminEmails";
import { prisma } from "@/lib/db";
import { DAY_MS, GRACE_WARNING_DAYS, REMINDER_DAYS } from "./config";
import { sendBillingEmail } from "./emails";
import {
  contextFromEnv,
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

const sweepSelect = { id: true, email: true, name: true, createdAt: true, billing: true } as const;

export type SweepResult = {
  /** False when billing is not active (no Stripe): nothing was sent. */
  active: boolean;
  reminders: number;
  holds: number;
  graceEnding: number;
  failed: number;
};

/** `userWhere` narrows the sweep to some users (scripts/test-billing.ts); omit it in production. */
export async function runBillingSweep(
  now = new Date(),
  options: { userWhere?: Prisma.UserWhereInput } = {},
): Promise<SweepResult> {
  const scope = options.userWhere ?? {};
  const result: SweepResult = { active: false, reminders: 0, holds: 0, graceEnding: 0, failed: 0 };
  const ctx = contextFromEnv();
  if (!ctx.active) {
    return result;
  }
  result.active = true;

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

  async function send(run: () => Promise<boolean>, counter: keyof Omit<SweepResult, "active" | "failed">) {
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
    AND: [unpaidUserWhere(now, ctx.graceDays), freePeriodOpenWhere(now), freePeriodOverWhere(soon)],
  });
  for (const user of reminderCandidates) {
    const end = user.freePeriodEndsAt;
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
  const holdCandidates = await find({ AND: [unpaidUserWhere(now, ctx.graceDays), freePeriodOverWhere(now)] });
  for (const user of holdCandidates) {
    if (getBillingState(user, now, ctx) !== "on_hold") {
      continue;
    }
    const end = user.freePeriodEndsAt;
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

  return result;
}
