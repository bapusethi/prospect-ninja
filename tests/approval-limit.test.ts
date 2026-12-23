/** Spec 001: a daily approval limit per user, from their plan (spec 010). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { createCampaign } from "@/modules/campaigns/service";
import { DailyApprovalLimitError, getApprovalUsage, takeApprovalSlot } from "@/modules/limits/approvals";
import { MESSAGE_STATUS } from "@/modules/outreach/constants";
import { approveMessage, generateDraftsForCampaign } from "@/modules/outreach/service";
import { discoverForCampaign } from "@/modules/prospects/service";
import { PLANS } from "@/config/plans";
import { campaignInput, createUser, deleteCreatedUsers, hasDatabase } from "./support/db";

const DAILY_APPROVAL_LIMIT = PLANS.starter.connectionRequestsPerUserPerDay;

describe.skipIf(!hasDatabase)("daily approval limit", () => {
  let userId: string;
  let drafts: Array<{ id: string }>;

  beforeAll(async () => {
    userId = (await createUser("approvals")).id;
    const campaign = await createCampaign(userId, campaignInput("Approvals"));
    await discoverForCampaign(userId, campaign.id);
    await generateDraftsForCampaign(userId, campaign.id);
    drafts = await prisma.outreachMessage.findMany({
      where: { campaignId: campaign.id, status: MESSAGE_STATUS.draft },
      orderBy: { createdAt: "asc" },
    });
  });
  afterAll(deleteCreatedUsers);

  it("is 15 a day on Starter", async () => {
    expect((await getApprovalUsage(userId)).limit).toBe(15);
  });

  it("counts an approval", async () => {
    expect(drafts.length).toBeGreaterThanOrEqual(2);

    await approveMessage(userId, drafts[0].id);

    expect((await getApprovalUsage(userId)).used).toBe(1);
  });

  it("refuses the 16th approval and leaves the draft unchanged", async () => {
    for (let used = 1; used < DAILY_APPROVAL_LIMIT; used += 1) {
      await takeApprovalSlot(userId);
    }
    expect((await getApprovalUsage(userId)).remaining).toBe(0);

    await expect(approveMessage(userId, drafts[1].id)).rejects.toBeInstanceOf(DailyApprovalLimitError);

    const unchanged = await prisma.outreachMessage.findUniqueOrThrow({ where: { id: drafts[1].id } });
    expect(unchanged.status).toBe(MESSAGE_STATUS.draft);
    expect(unchanged.approvedAt).toBeNull();
    expect((await getApprovalUsage(userId)).used).toBe(DAILY_APPROVAL_LIMIT);
  });
});
