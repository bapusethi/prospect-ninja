import { prisma, runInteractiveTransaction } from "@/lib/db";
import { utcDateOnly } from "@/lib/dates";
import { env } from "@/lib/env";
import { unipileClient } from "@/modules/integrations/unipileClient";
import type { ParameterResolver } from "@/modules/discovery/unipileProvider";

/**
 * Reserves up to `wanted` LinkedIn search requests from the account's daily
 * budget and returns how many were granted (0 when it is used up). Serialised
 * per account, so concurrent passes never grant more than the budget.
 */
export async function reserveSearchRequests(accountId: string, wanted: number): Promise<number> {
  const budget = env.unipileDailySearchBudget;
  const day = utcDateOnly();
  return runInteractiveTransaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`unipile-search:${accountId}`}))`;
    const usage = await tx.unipileSearchUsage.upsert({
      where: { accountId_day: { accountId, day } },
      update: {},
      create: { accountId, day },
    });
    const granted = Math.max(Math.min(wanted, budget - usage.requests), 0);
    if (granted > 0) {
      await tx.unipileSearchUsage.update({
        where: { accountId_day: { accountId, day } },
        data: { requests: { increment: granted } },
      });
    }
    return granted;
  });
}

/** Gives back reserved requests a search didn't make. */
export async function releaseSearchRequests(accountId: string, unused: number) {
  if (unused <= 0) {
    return;
  }
  await prisma.unipileSearchUsage.updateMany({
    where: { accountId, day: utcDateOnly(), requests: { gte: unused } },
    data: { requests: { decrement: unused } },
  });
}

/** Counts requests made outside a reservation (filter lookups). */
export async function recordSearchRequests(accountId: string, count: number) {
  const day = utcDateOnly();
  await prisma.unipileSearchUsage.upsert({
    where: { accountId_day: { accountId, day } },
    update: { requests: { increment: count } },
    create: { accountId, day, requests: count },
  });
}

/** Search requests left in the account's budget today. */
export async function searchRequestsLeft(accountId: string): Promise<number> {
  const usage = await prisma.unipileSearchUsage.findUnique({
    where: { accountId_day: { accountId, day: utcDateOnly() } },
  });
  return Math.max(env.unipileDailySearchBudget - (usage?.requests ?? 0), 0);
}

/**
 * Resolves LOCATION / INDUSTRY filter text to LinkedIn ids from the shared
 * cache; only a value never seen before costs a Unipile request (counted in
 * the account's budget). A failed lookup is not cached, so it is tried again
 * next time; a lookup with no match is cached as null.
 */
export function createCachedParameterResolver(accountId: string): ParameterResolver {
  const pending = new Map<string, Promise<string | undefined>>();
  return (type, text) => {
    const key = text.trim().toLowerCase();
    const memo = `${type}:${key}`;
    let result = pending.get(memo);
    if (!result) {
      result = (async () => {
        const cached = await prisma.linkedinSearchParameter.findUnique({
          where: { type_text: { type, text: key } },
        });
        if (cached) {
          return cached.value ?? undefined;
        }
        try {
          await recordSearchRequests(accountId, 1);
          const items = await unipileClient.searchParameters(accountId, type, text, 1);
          const value = items[0]?.id;
          await prisma.linkedinSearchParameter.upsert({
            where: { type_text: { type, text: key } },
            update: { value: value ?? null },
            create: { type, text: key, value: value ?? null },
          });
          return value;
        } catch (error) {
          // A missing filter widens the search; it should not fail the run.
          console.warn(`[discovery] could not resolve ${type} "${text}":`, error);
          return undefined;
        }
      })();
      pending.set(memo, result);
    }
    return result;
  };
}
