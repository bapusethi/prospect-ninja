/** Prospect discovery with demo data: daily quota, deleting and ownership. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { createCampaign } from "@/modules/campaigns/service";
import { demoProspectProvider } from "@/modules/discovery/demoProvider";
import {
  deleteProspect,
  deleteProspects,
  discoverForCampaign,
  getDiscoveryQuota,
  getProspect,
  listProspects,
} from "@/modules/prospects/service";
import { campaignInput, createUser, deleteCreatedUsers, hasDatabase } from "./support/db";

describe.skipIf(!hasDatabase)("discovery", () => {
  let ownerId: string;
  let campaignId: string;

  beforeAll(async () => {
    const owner = await createUser("discovery-owner");
    ownerId = owner.id;
    campaignId = (await createCampaign(ownerId, campaignInput("Discovery"))).id;
  });
  afterAll(deleteCreatedUsers);

  it("adds up to the daily limit of prospects", async () => {
    const result = await discoverForCampaign(ownerId, campaignId, demoProspectProvider);
    const quota = await getDiscoveryQuota(ownerId, campaignId);

    expect(result.added).toBeGreaterThan(0);
    expect(result.added).toBeLessThanOrEqual(15);
    expect(quota.used).toBe(result.added);
    expect((await listProspects(ownerId, { campaignId })).total).toBe(result.added);
  });

  it("adds nobody once today's quota is used", async () => {
    const quota = await getDiscoveryQuota(ownerId, campaignId);
    expect(quota.remaining).toBe(0);

    const again = await discoverForCampaign(ownerId, campaignId, demoProspectProvider);

    expect(again.added).toBe(0);
  });

  it("gives today's slot back when a prospect is deleted", async () => {
    const [prospect] = await prisma.prospect.findMany({ where: { campaignId }, take: 1 });

    const result = await deleteProspect(ownerId, prospect.id);

    expect(result.refunded).toBe(true);
    expect(result.quota.remaining).toBe(1);
    expect(await getProspect(ownerId, prospect.id)).toBeNull();
  });

  it("bulk deletes, skipping prospects it can't find", async () => {
    const prospects = await prisma.prospect.findMany({ where: { campaignId }, take: 2 });

    const result = await deleteProspects(ownerId, [...prospects.map((p) => p.id), "missing-id"]);

    expect(result.deleted).toBe(2);
    expect(result.skipped).toEqual([{ id: "missing-id", reason: "Prospect not found." }]);
  });

  it("hides prospects from other users", async () => {
    const other = await createUser("discovery-other");
    const [prospect] = await prisma.prospect.findMany({ where: { campaignId }, take: 1 });

    expect(await getProspect(other.id, prospect.id)).toBeNull();
    await expect(deleteProspect(other.id, prospect.id)).rejects.toThrow("Prospect not found.");
  });
});
