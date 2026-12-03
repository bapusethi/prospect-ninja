import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";
import { formatTimeUntil, nextUtcMidnight, utcDateOnly } from "@/lib/dates";

/** Campaign messages a user may approve per UTC day, from any page (spec 001, DAL-1). */
export const DAILY_APPROVAL_LIMIT = 15;

export type ApprovalUsage = {
  limit: number;
  used: number;
  remaining: number;
  /** Next 00:00 UTC, when the count starts again (DAL-3). */
  resetsAt: string;
};

function usageFrom(used: number, now: Date): ApprovalUsage {
  const clamped = Math.min(Math.max(used, 0), DAILY_APPROVAL_LIMIT);
  return {
    limit: DAILY_APPROVAL_LIMIT,
    used: clamped,
    remaining: DAILY_APPROVAL_LIMIT - clamped,
    resetsAt: nextUtcMidnight(now).toISOString(),
  };
}

export class DailyApprovalLimitError extends Error {
  readonly code = "daily_approval_limit";
  readonly usage: ApprovalUsage;

  constructor(usage: ApprovalUsage, now = new Date()) {
    super(
      `Daily limit reached: you've approved ${usage.used} of ${usage.limit} messages today. You can approve more after 00:00 UTC (in ${formatTimeUntil(usage.resetsAt, now)}).`,
    );
    this.name = "DailyApprovalLimitError";
    this.usage = usage;
  }
}

export async function getApprovalUsage(
  userId: string,
  now = new Date(),
): Promise<ApprovalUsage> {
  const row = await prisma.approvalUsage.findUnique({
    where: { userId_day: { userId, day: utcDateOnly(now) } },
    select: { count: true },
  });
  return usageFrom(row?.count ?? 0, now);
}

/**
 * Takes one of today's approvals, if any are left. The check and the increment
 * are one statement, so concurrent approvals can't pass the limit (DAL-4).
 * Returns the day the slot belongs to, or null when the limit is reached.
 */
export async function takeApprovalSlot(
  userId: string,
  now = new Date(),
): Promise<{ day: Date } | null> {
  const day = utcDateOnly(now);
  const rows = await prisma.$queryRaw<Array<{ count: number }>>`
    INSERT INTO "ApprovalUsage" ("id", "userId", "day", "count", "updatedAt")
    VALUES (${randomUUID()}, ${userId}, ${day}::date, 1, now())
    ON CONFLICT ("userId", "day") DO UPDATE
      SET "count" = "ApprovalUsage"."count" + 1, "updatedAt" = now()
      WHERE "ApprovalUsage"."count" < ${DAILY_APPROVAL_LIMIT}
    RETURNING "count"
  `;
  return rows.length > 0 ? { day } : null;
}

/** Returns a slot taken for an approval that then failed. Never goes below 0. */
export async function giveBackApprovalSlot(userId: string, day: Date) {
  await prisma.$executeRaw`
    UPDATE "ApprovalUsage"
    SET "count" = "count" - 1, "updatedAt" = now()
    WHERE "userId" = ${userId} AND "day" = ${day}::date AND "count" > 0
  `;
}
