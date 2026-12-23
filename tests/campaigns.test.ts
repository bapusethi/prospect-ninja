/** Campaigns: create, list, edit and pause, scoped to the owner. */
import { afterAll, describe, expect, it } from "vitest";
import { createCampaign, getCampaign, listCampaigns, setCampaignActive, updateCampaign } from "@/modules/campaigns/service";
import { campaignInput, createUser, deleteCreatedUsers, hasDatabase } from "./support/db";

describe.skipIf(!hasDatabase)("campaigns", () => {
  afterAll(deleteCreatedUsers);

  it("creates a campaign for its owner and ignores a daily cap above every plan", async () => {
    const owner = await createUser("campaign-owner");

    const campaign = await createCampaign(owner.id, { ...campaignInput("APAC founders"), dailyDiscoverLimit: 99 });

    expect(campaign.userId).toBe(owner.id);
    expect(campaign.dailyDiscoverLimit).toBeNull();
    expect((await listCampaigns(owner.id)).map((c) => c.id)).toContain(campaign.id);
  });

  it("saves edits and pausing", async () => {
    const owner = await createUser("campaign-editor");
    const campaign = await createCampaign(owner.id, campaignInput("Before"));

    const updated = await updateCampaign(owner.id, campaign.id, campaignInput("After", { tone: "friendly" }));
    const paused = await setCampaignActive(owner.id, campaign.id, false);

    expect(updated.name).toBe("After");
    expect(paused.isActive).toBe(false);
  });

  it("hides a campaign from other users", async () => {
    const owner = await createUser("campaign-private");
    const other = await createUser("campaign-other");
    const campaign = await createCampaign(owner.id, campaignInput("Private"));

    expect(await getCampaign(other.id, campaign.id)).toBeNull();
    expect((await listCampaigns(other.id)).map((c) => c.id)).not.toContain(campaign.id);
    await expect(updateCampaign(other.id, campaign.id, campaignInput("Hijack"))).rejects.toThrow("Campaign not found.");
  });
});
