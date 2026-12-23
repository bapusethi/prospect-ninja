/**
 * Spec 001 — daily approval limit (DAL-1 … DAL-8).
 * Offline: demo discovery, demo drafts, demo send provider.
 */
import { prisma } from "../src/lib/db";
import { env } from "../src/lib/env";
import { utcDateOnly } from "../src/lib/dates";
import { fromUnknownError } from "../src/lib/http";
import { createCampaign } from "../src/modules/campaigns/service";
import type { CampaignInput } from "../src/modules/campaigns/schema";
import { PLANS } from "../src/config/plans";
import {
  DailyApprovalLimitError,
  getApprovalUsage,
  giveBackApprovalSlot,
  takeApprovalSlot,
} from "../src/modules/limits/approvals";
import { MESSAGE_STATUS } from "../src/modules/outreach/constants";
import {
  approveAndSendDrafts,
  approveMessage,
  editMessage,
  generateDraftForProspect,
  generateDraftsForCampaign,
  markMessageSent,
  rejectMessage,
  sendMessage,
} from "../src/modules/outreach/service";
import { discoverForCampaign } from "../src/modules/prospects/service";

/** New users are on Starter (spec 010). */
const DAILY_APPROVAL_LIMIT = PLANS.starter.connectionRequestsPerUserPerDay;

const campaignInput = (name: string): CampaignInput => ({
  name,
  description: "Campaign used to verify the daily approval limit.",
  isActive: true,
  dailyDiscoverLimit: 15,
  icp: {
    jobTitles: ["CEO", "Founder", "CTO"],
    industries: ["SaaS", "FinTech"],
    locations: ["Australia", "United States", "United Kingdom"],
    companySize: "11-50",
    keywords: [],
    exclusions: [],
    productService: "Human-approved LinkedIn outreach for B2B teams.",
    tone: "professional",
  },
});

function check(condition: unknown, label: string): asserts condition {
  if (!condition) {
    throw new Error(`FAILED: ${label}`);
  }
  console.log(`  ok  ${label}`);
}

async function expectLimitError(run: () => Promise<unknown>, label: string) {
  try {
    await run();
  } catch (error) {
    check(error instanceof DailyApprovalLimitError, label);
    return error as DailyApprovalLimitError;
  }
  throw new Error(`FAILED: ${label} (no error thrown)`);
}

async function usedToday(userId: string) {
  return (await getApprovalUsage(userId)).used;
}

async function draftsFor(userId: string) {
  return prisma.outreachMessage.findMany({
    where: { campaign: { userId }, status: MESSAGE_STATUS.draft },
    orderBy: { createdAt: "asc" },
  });
}

/** A user with demo prospects and drafts across `campaigns` campaigns. */
async function seedUser(label: string, campaigns: number) {
  const user = await prisma.user.create({
    data: {
      email: `limit-${label}-${Date.now()}@example.com`,
      name: `Limit ${label}`,
      passwordHash: "test-hash",
    },
  });
  for (let i = 0; i < campaigns; i += 1) {
    const campaign = await createCampaign(user.id, campaignInput(`${label} ${i}`));
    await discoverForCampaign(user.id, campaign.id);
    await generateDraftsForCampaign(user.id, campaign.id);
  }
  return user;
}

async function main() {
  // Offline whatever .env.local says: demo drafts, demo discovery, demo sends.
  env.aiProvider = "demo";
  env.openaiApiKey = undefined;
  env.rocketreachApiKey = undefined;
  env.unipileApiKey = undefined;

  const userIds: string[] = [];
  try {
    console.log("Seeding demo users, prospects and drafts…");
    const owner = await seedUser("owner", 2);
    const other = await seedUser("other", 1);
    userIds.push(owner.id, other.id);
    const ownerDrafts = await draftsFor(owner.id);
    check(ownerDrafts.length >= 22, `owner has enough drafts (${ownerDrafts.length})`);

    console.log("DAL-1 / DAL-6: single approvals, then bulk past the limit");
    const singles = ownerDrafts.slice(0, 10);
    for (const draft of singles) {
      await approveMessage(owner.id, draft.id);
    }
    check((await usedToday(owner.id)) === 10, "10 single approvals count 10");

    const bulkIds = ownerDrafts.slice(10, 18).map((d) => d.id);
    const bulk = await approveAndSendDrafts(owner.id, { ids: bulkIds });
    check(bulk.simulated + bulk.sent === 5, `bulk sends 5 of 8 (got ${bulk.simulated + bulk.sent})`);
    check(bulk.limitSkipped === 3, `bulk reports limitSkipped 3 (got ${bulk.limitSkipped})`);
    check(bulk.usage.used === 15 && bulk.usage.remaining === 0, "bulk returns usage at 15/15");
    const skipped = await prisma.outreachMessage.findMany({
      where: { id: { in: bulkIds.slice(5) } },
    });
    check(
      skipped.every((m) => m.status === MESSAGE_STATUS.draft && !m.approvedAt && !m.sentAt),
      "skipped messages are untouched (still draft, not approved, not sent)",
    );

    const sixteenth = ownerDrafts[18];
    const limitError = await expectLimitError(
      () => approveMessage(owner.id, sixteenth.id),
      "16th approval is refused",
    );
    check(limitError.usage.used === 15 && limitError.usage.remaining === 0, "error carries usage");
    check(limitError.message.includes("00:00 UTC"), "error text names the reset time");
    const after16 = await prisma.outreachMessage.findUniqueOrThrow({ where: { id: sixteenth.id } });
    check(after16.status === MESSAGE_STATUS.draft && !after16.approvedAt, "refused message is unchanged");
    check((await usedToday(owner.id)) === 15, "count stays at 15");

    const bulkAtLimit = await approveAndSendDrafts(owner.id, { ids: [ownerDrafts[19].id] });
    check(bulkAtLimit.limitSkipped === 1 && bulkAtLimit.simulated === 0, "bulk at 15 approves nothing");

    console.log("DAL-5: HTTP mapping");
    const response = fromUnknownError(limitError);
    const payload = (await response.json()) as Record<string, unknown>;
    check(response.status === 429, "limit error maps to 429");
    check(
      payload.code === "daily_approval_limit" &&
        payload.limit === DAILY_APPROVAL_LIMIT &&
        payload.remaining === 0 &&
        typeof payload.resetsAt === "string" &&
        typeof payload.error === "string",
      "429 body has error, code, limit, used, remaining, resetsAt",
    );

    console.log("DAL-2: what doesn't count");
    const approvedUnsent = singles[0];
    const again = await approveMessage(owner.id, approvedUnsent.id);
    check(again.status === MESSAGE_STATUS.approved, "re-approving an approved message is a no-op");
    const sent = await sendMessage(owner.id, approvedUnsent.id);
    check(sent.status === MESSAGE_STATUS.demoRecorded, "Send on an approved message works at 15");
    await markMessageSent(owner.id, singles[1].id);
    const retry = await approveAndSendDrafts(owner.id, { ids: [singles[2].id] });
    check(retry.simulated === 1 && retry.limitSkipped === 0, "bulk retry of an approved message works at 15");
    await editMessage(owner.id, ownerDrafts[20].id, "A hand-edited draft that is long enough to save.");
    await rejectMessage(owner.id, ownerDrafts[21].id);
    await generateDraftForProspect(owner.id, ownerDrafts[19].prospectId, { replaceExisting: true });
    check((await usedToday(owner.id)) === 15, "send, mark-sent, retry, edit, reject, regenerate don't count");

    console.log("DAL-1: users are independent");
    const otherDrafts = await draftsFor(other.id);
    await approveMessage(other.id, otherDrafts[0].id);
    check((await usedToday(other.id)) === 1, "other user can approve while owner is at 15");

    console.log("DAL-4: atomic, slot given back on failure");
    await prisma.approvalUsage.update({
      where: { userId_day: { userId: other.id, day: utcDateOnly() } },
      data: { count: 14 },
    });
    const racing = await Promise.allSettled(
      otherDrafts.slice(1, 4).map((d) => approveMessage(other.id, d.id)),
    );
    const won = racing.filter((r) => r.status === "fulfilled").length;
    const refused = racing.filter(
      (r) => r.status === "rejected" && r.reason instanceof DailyApprovalLimitError,
    ).length;
    check(won === 1 && refused === 2, `3 concurrent approvals at 14: 1 approved, 2 refused (got ${won}/${refused})`);
    check((await usedToday(other.id)) === 15, "count is exactly 15 after the race");

    await prisma.approvalUsage.update({
      where: { userId_day: { userId: other.id, day: utcDateOnly() } },
      data: { count: 5 },
    });
    const slots = await Promise.all(
      Array.from({ length: 20 }, () => takeApprovalSlot(other.id)),
    );
    check(slots.filter(Boolean).length === 10, "20 concurrent slot takes at 5 used: exactly 10 succeed");
    const slot = slots.find(Boolean)!;
    await giveBackApprovalSlot(other.id, slot.day);
    check((await usedToday(other.id)) === 14, "giving a slot back decrements the count");

    const rejected = otherDrafts[4];
    await rejectMessage(other.id, rejected.id);
    await approveMessage(other.id, rejected.id).catch(() => undefined); // "Edit first"
    await approveMessage(other.id, approvedUnsent.id).catch(() => undefined); // owner's: not found
    const raceWinner = racing.find((r) => r.status === "fulfilled")!;
    await approveMessage(other.id, (raceWinner as PromiseFulfilledResult<{ id: string }>).value.id);
    check((await usedToday(other.id)) === 14, "rejected/processed/approved messages don't use a slot");

    console.log("DAL-3: per UTC day");
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const tomorrowSlot = await takeApprovalSlot(owner.id, tomorrow);
    check(tomorrowSlot !== null, "owner at 15 today can take a slot tomorrow");
    const tomorrowUsage = await getApprovalUsage(owner.id, tomorrow);
    check(tomorrowUsage.used === 1, "tomorrow's count starts at 0 (now 1)");
    const midnight = new Date(utcDateOnly(tomorrow));
    check(tomorrowUsage.resetsAt === new Date(midnight.getTime() + 86_400_000).toISOString(), "resetsAt is the next 00:00 UTC");
    check((await getApprovalUsage(owner.id)).resetsAt === midnight.toISOString(), "today resets at tomorrow 00:00 UTC");

    console.log("DAL-8: discovery and drafting unaffected at the limit");
    // A fresh user (the demo catalog skips profiles a user already has, INV-6), at 15 used.
    const full = await prisma.user.create({
      data: { email: `limit-full-${Date.now()}@example.com`, name: "Limit full", passwordHash: "test-hash" },
    });
    userIds.push(full.id);
    await prisma.approvalUsage.create({
      data: { userId: full.id, day: utcDateOnly(), count: DAILY_APPROVAL_LIMIT },
    });
    check((await getApprovalUsage(full.id)).remaining === 0, "fresh user is at the limit");
    const extra = await createCampaign(full.id, campaignInput("full"));
    const discovered = await discoverForCampaign(full.id, extra.id);
    check(discovered.added > 0, `discovery still adds prospects (${discovered.added})`);
    const generated = await generateDraftsForCampaign(full.id, extra.id);
    check(generated.succeeded > 0, `drafts still generate (${generated.succeeded})`);

    console.log("Daily approval limit tests passed.");
  } finally {
    if (userIds.length) {
      await prisma.messageAuditEvent.deleteMany({ where: { actorUserId: { in: userIds } } });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    }
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
