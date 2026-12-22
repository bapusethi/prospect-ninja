/** Draft generation with the demo AI provider: labelled, never sent, owner only. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { getAiProvider } from "@/modules/ai";
import { parseAiDraftOutput } from "@/modules/ai/output";
import { createCampaign } from "@/modules/campaigns/service";
import { MESSAGE_STATUS } from "@/modules/outreach/constants";
import { generateDraftForProspect } from "@/modules/outreach/service";
import { discoverForCampaign } from "@/modules/prospects/service";
import { campaignInput, createUser, deleteCreatedUsers, hasDatabase } from "./support/db";

describe("AI draft output", () => {
  it("uses the demo provider in tests", () => {
    expect(getAiProvider().id).toBe("demo");
  });

  it("rejects malformed AI output", () => {
    expect(() => parseAiDraftOutput({ message: "too short", extra: true })).toThrow();
    expect(() => parseAiDraftOutput("{not-json")).toThrow("not valid JSON");
  });
});

describe.skipIf(!hasDatabase)("generating drafts", () => {
  let ownerId: string;
  let prospectId: string;

  beforeAll(async () => {
    ownerId = (await createUser("messages-owner")).id;
    const campaign = await createCampaign(ownerId, campaignInput("Drafts"));
    await discoverForCampaign(ownerId, campaign.id);
    prospectId = (await prisma.prospect.findFirstOrThrow({ where: { campaignId: campaign.id } })).id;
  });
  afterAll(deleteCreatedUsers);

  it("writes a labelled demo draft that is not sent", async () => {
    const draft = await generateDraftForProspect(ownerId, prospectId);

    expect(draft.body).toContain("DEMO OUTPUT");
    expect(draft.body).toContain("Human-approved LinkedIn outreach for B2B teams.");
    expect(draft.aiProvider).toBe("demo");
    expect(draft.status).not.toBe(MESSAGE_STATUS.sent);
    expect(draft.sentAt).toBeNull();
  });

  it("asks before replacing an existing draft", async () => {
    await expect(generateDraftForProspect(ownerId, prospectId)).rejects.toThrow("Confirm replacement");

    const replaced = await generateDraftForProspect(ownerId, prospectId, { replaceExisting: true });

    expect(replaced.body).toContain("DEMO OUTPUT");
  });

  it("refuses another user's prospect", async () => {
    const other = await createUser("messages-other");

    await expect(generateDraftForProspect(other.id, prospectId)).rejects.toThrow("Prospect not found.");
  });

  it("refuses to draft for a placeholder product description", async () => {
    const campaign = await createCampaign(ownerId, campaignInput("Placeholder", { productService: "testing the system" }));
    await discoverForCampaign(ownerId, campaign.id);
    const prospect = await prisma.prospect.findFirstOrThrow({ where: { campaignId: campaign.id } });

    await expect(generateDraftForProspect(ownerId, prospect.id)).rejects.toThrow("Configure a real product");
  });
});
