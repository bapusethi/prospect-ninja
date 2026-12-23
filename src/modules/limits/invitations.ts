import type { Prisma } from "@prisma/client";
import type { PlanLimits } from "@/config/plans";
import { nextUtcMidnight, utcDateOnly } from "@/lib/dates";
import { prisma, runInteractiveTransaction } from "@/lib/db";
import { getUserPlanLimits } from "@/modules/billing/plans";
import { WAIT_REASON, WAITING_REASONS } from "@/modules/limits/invitationText";

/**
 * Spec 010, PLN-8: connection requests per LinkedIn account (Unipile
 * account_id), at most the plan's daily and weekly limits. The week is the
 * current UTC day and the 6 before it.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_DAYS = 7;
/** How long to stop when LinkedIn refuses without saying for how long. */
const DEFAULT_BLOCK_MS = DAY_MS;
const MIN_BLOCK_MS = 60 * 1000;
/** Refusals over this long: stop trying and tell the user. */
const GIVE_UP_AFTER_MS = 7 * DAY_MS;
/** After a refusal, one request at a time until LinkedIn accepts one. */
const PROBE_MS = 2 * 60 * 1000;
/** Gap between background sends from one account (PLN-9): random, because Unipile asks for irregular spacing. */
const MIN_GAP_MS = 20 * 1000;
const MAX_GAP_MS = 60 * 1000;

type RequestLimits = Pick<PlanLimits, "connectionRequestsPerUserPerDay" | "connectionRequestsPerUserPerWeek">;

/** Why a message can't go out now and when to try again. `until` is null once the app has given up. */
export type SendWait = { reason: string; until: Date | null };

export type AccountState = {
  /** Requests per UTC day, oldest first; the last of the 7 is today. */
  counts: number[];
  blockedUntil: Date | null;
  refusedSince: Date | null;
  nextTurnAt: Date | null;
};

/** The columns that take a message out of the queue and the waiting list. */
export const NOT_SENDING = {
  sendQueuedAt: null,
  sendStartedAt: null,
  sendAfter: null,
  sendWaitReason: null,
} as const;

/**
 * Null when a request can go out now, else why not and from when. `ahead` is
 * the number of waiting messages that go first: they use up each day's
 * requests before this one gets any. Pure.
 */
export function projectSend(
  state: Pick<AccountState, "counts" | "blockedUntil">,
  limits: RequestLimits,
  ahead: number,
  now: Date,
): (SendWait & { until: Date }) | null {
  if (state.blockedUntil && state.blockedUntil > now) {
    return { reason: WAIT_REASON.linkedin, until: state.blockedUntil };
  }
  const days = [...state.counts];
  const today = utcDateOnly(now).getTime();
  let before = ahead;
  let reason: string = WAIT_REASON.daily;
  for (let offset = 0; ; offset += 1) {
    const week = days.slice(-WEEK_DAYS);
    const dayLeft = limits.connectionRequestsPerUserPerDay - week[WEEK_DAYS - 1];
    const weekLeft = limits.connectionRequestsPerUserPerWeek - week.reduce((sum, count) => sum + count, 0);
    const left = Math.max(Math.min(dayLeft, weekLeft), 0);
    if (left > before) {
      return offset === 0 ? null : { reason, until: new Date(today + offset * DAY_MS) };
    }
    before -= left;
    days[days.length - 1] += left;
    days.push(0);
    reason = weekLeft < dayLeft ? WAIT_REASON.weekly : WAIT_REASON.daily;
  }
}

async function loadState(
  db: Pick<Prisma.TransactionClient, "invitationUsage">,
  accountId: string,
  now: Date,
): Promise<AccountState> {
  const today = utcDateOnly(now);
  const rows = await db.invitationUsage.findMany({
    where: { accountId, day: { gt: new Date(today.getTime() - WEEK_DAYS * DAY_MS), lte: today } },
    orderBy: { day: "desc" },
  });
  const counts = Array<number>(WEEK_DAYS).fill(0);
  for (const row of rows) {
    counts[WEEK_DAYS - 1 - Math.round((today.getTime() - row.day.getTime()) / DAY_MS)] = row.count;
  }
  return {
    counts,
    blockedUntil: rows[0]?.blockedUntil ?? null,
    refusedSince: rows[0]?.refusedSince ?? null,
    nextTurnAt: rows[0]?.nextTurnAt ?? null,
  };
}

/** Runs `work` with the account's state, one caller per account at a time. */
async function withAccount<T>(
  accountId: string,
  now: Date,
  work: (
    state: AccountState,
    save: (change: Partial<Omit<AccountState, "counts">>, sent?: number) => Promise<unknown>,
    tx: Prisma.TransactionClient,
  ) => Promise<T>,
): Promise<T> {
  return runInteractiveTransaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`invitations:${accountId}`}))`;
    const state = await loadState(tx, accountId, now);
    const day = utcDateOnly(now);
    return work(
      state,
      (change, sent = 0) =>
        tx.invitationUsage.upsert({
          where: { accountId_day: { accountId, day } },
          update: { ...change, count: { increment: sent } },
          create: {
            accountId,
            day,
            blockedUntil: state.blockedUntil,
            refusedSince: state.refusedSince,
            nextTurnAt: state.nextTurnAt,
            ...change,
            count: sent,
          },
        }),
      tx,
    );
  });
}

/** Messages on the waiting list, whether or not they are queued to go out. */
export function waitingWhere(userId: string): Prisma.OutreachMessageWhereInput {
  return { campaign: { userId }, status: "approved", sendWaitReason: { in: WAITING_REASONS } };
}

/** Waiting messages approved before `approvedAt`; all of them when it is null. */
function countAhead(
  db: Pick<Prisma.TransactionClient, "outreachMessage">,
  userId: string,
  approvedAt: Date | null,
) {
  return db.outreachMessage.count({
    where: { ...waitingWhere(userId), ...(approvedAt ? { approvedAt: { lt: approvedAt } } : {}) },
  });
}

/** Whether a message approved at `approvedAt` could go out as a connection request now. Takes nothing. */
export async function checkInvitation(
  accountId: string,
  userId: string,
  approvedAt: Date | null,
  now = new Date(),
): Promise<SendWait | null> {
  const [state, limits, ahead] = await Promise.all([
    loadState(prisma, accountId, now),
    getUserPlanLimits(userId, now),
    countAhead(prisma, userId, approvedAt),
  ]);
  return projectSend(state, limits, ahead, now);
}

/**
 * For `count` messages queued now, in order: which would have to wait as
 * connection requests, after those already waiting.
 */
export async function planWaits(
  userId: string,
  accountId: string,
  count: number,
  now = new Date(),
): Promise<Array<SendWait | null>> {
  const [state, limits, ahead] = await Promise.all([
    loadState(prisma, accountId, now),
    getUserPlanLimits(userId, now),
    countAhead(prisma, userId, null),
  ]);
  return Array.from({ length: count }, (_, index) => projectSend(state, limits, ahead + index, now));
}

/**
 * Takes one of the account's connection requests just before it is sent, or
 * says why it has to wait. Atomic, so concurrent sends can't pass a limit.
 */
export async function reserveInvitation(
  accountId: string,
  userId: string,
  approvedAt: Date | null,
  now = new Date(),
): Promise<{ day: Date } | { wait: SendWait }> {
  const limits = await getUserPlanLimits(userId, now);
  return withAccount(accountId, now, async (state, save, tx) => {
    const wait = projectSend(state, limits, await countAhead(tx, userId, approvedAt), now);
    if (wait) {
      return { wait };
    }
    const nextTurn = new Date(now.getTime() + MIN_GAP_MS);
    await save(
      {
        nextTurnAt: state.nextTurnAt && state.nextTurnAt > nextTurn ? state.nextTurnAt : nextTurn,
        // LinkedIn refused the last one: hold the others back until this one is answered.
        ...(state.refusedSince ? { blockedUntil: new Date(now.getTime() + PROBE_MS) } : {}),
      },
      1,
    );
    return { day: utcDateOnly(now) };
  });
}

/** LinkedIn accepted a request: any earlier refusal is over. */
export async function invitationAccepted(accountId: string, now = new Date()) {
  await withAccount(accountId, now, async (state, save) => {
    if (state.refusedSince || state.blockedUntil) {
      await save({ blockedUntil: null, refusedSince: null });
    }
  });
}

/** Gives back a request that was clearly refused for a reason other than a limit. */
export async function releaseInvitation(accountId: string, day: Date, now = new Date()) {
  await withAccount(accountId, now, async (state, save, tx) => {
    await tx.invitationUsage.updateMany({
      where: { accountId, day, count: { gt: 0 } },
      data: { count: { decrement: 1 } },
    });
    if (state.refusedSince) {
      // It says nothing about the limit, so the next one may try.
      await save({ blockedUntil: null });
    }
  });
}

/**
 * LinkedIn or Unipile refused because a limit is reached: stop sending from the
 * account for a while. After 7 days of refusals the app gives up, and the
 * user's waiting messages go back to them.
 */
export async function invitationRefused(
  accountId: string,
  userId: string,
  input: { retryAfterMs?: number; day?: Date },
  now = new Date(),
): Promise<SendWait> {
  return withAccount(accountId, now, async (state, save, tx) => {
    if (input.day) {
      await tx.invitationUsage.updateMany({
        where: { accountId, day: input.day, count: { gt: 0 } },
        data: { count: { decrement: 1 } },
      });
    }
    const until = new Date(now.getTime() + Math.max(input.retryAfterMs ?? DEFAULT_BLOCK_MS, MIN_BLOCK_MS));
    const since = state.refusedSince ?? now;
    if (now.getTime() - since.getTime() < GIVE_UP_AFTER_MS) {
      await save({ blockedUntil: until, refusedSince: since });
      return { reason: WAIT_REASON.linkedin, until };
    }
    await save({ blockedUntil: until, refusedSince: null });
    await tx.outreachMessage.updateMany({
      where: waitingWhere(userId),
      data: { sendQueuedAt: null, sendAfter: null, sendWaitReason: WAIT_REASON.gaveUp },
    });
    return { reason: WAIT_REASON.gaveUp, until: null };
  });
}

/** Reserves the account's next background send and returns when it may start (PLN-9). */
export async function takeSendTurn(accountId: string, now = new Date()): Promise<Date> {
  return withAccount(accountId, now, async (state, save) => {
    const at = state.nextTurnAt && state.nextTurnAt > now ? state.nextTurnAt : now;
    const gap = MIN_GAP_MS + Math.random() * (MAX_GAP_MS - MIN_GAP_MS);
    await save({ nextTurnAt: new Date(at.getTime() + gap) });
    return at;
  });
}

/**
 * Takes a user's messages out of the queue and off the waiting list. They stay
 * approved, for the user to send: on hold, or LinkedIn disconnected.
 */
export async function clearPendingSends(userId: string): Promise<number> {
  const { count } = await prisma.outreachMessage.updateMany({
    where: {
      campaign: { userId },
      OR: [{ sendQueuedAt: { not: null } }, { sendWaitReason: { in: WAITING_REASONS } }],
    },
    data: { sendQueuedAt: null, sendAfter: null, sendWaitReason: null },
  });
  return count;
}

type Usage = { limit: number; used: number; remaining: number };

export type InvitationUsage = {
  day: Usage;
  week: Usage;
  /** Next 00:00 UTC. */
  resetsAt: string;
  /** When a newly approved request could go out, after those waiting. Null: now. */
  nextSendAt: string | null;
};

function usageOf(used: number, limit: number): Usage {
  return { limit, used, remaining: Math.max(limit - used, 0) };
}

/** Connection requests used today and in the last 7 UTC days by the user's linked account. */
export async function getInvitationUsage(userId: string, now = new Date()): Promise<InvitationUsage> {
  const [connection, limits, ahead] = await Promise.all([
    prisma.integrationConnection.findUnique({
      where: { userId_provider: { userId, provider: "unipile" } },
      select: { externalAccountId: true },
    }),
    getUserPlanLimits(userId, now),
    countAhead(prisma, userId, null),
  ]);
  const state = connection?.externalAccountId
    ? await loadState(prisma, connection.externalAccountId, now)
    : { counts: Array<number>(WEEK_DAYS).fill(0), blockedUntil: null };
  return {
    day: usageOf(state.counts[WEEK_DAYS - 1], limits.connectionRequestsPerUserPerDay),
    week: usageOf(
      state.counts.reduce((sum, count) => sum + count, 0),
      limits.connectionRequestsPerUserPerWeek,
    ),
    resetsAt: nextUtcMidnight(now).toISOString(),
    nextSendAt: projectSend(state, limits, ahead, now)?.until.toISOString() ?? null,
  };
}
