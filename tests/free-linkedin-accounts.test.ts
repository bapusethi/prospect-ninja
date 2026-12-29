/** Spec 011, part 1: the LinkedIn type an admin sets, and drafts and notes that fit it. */
import { readFileSync } from "node:fs";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as setType } from "@/app/api/admin/users/[userId]/linkedin-type/route";
import { hashBody } from "@/lib/crypto";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import * as ai from "@/modules/ai";
import { resolveDraftPrompt } from "@/modules/ai/aiProviderImpl";
import { writeBestDraft } from "@/modules/ai/bestOf";
import { DEFAULT_DRAFT_SYSTEM_PROMPT, DEFAULT_FREE_DRAFT_SYSTEM_PROMPT } from "@/modules/ai/facts";
import { checkGate, judgeConnectionNotes, lengthDescription, lengthValue } from "@/modules/ai/judge";
import type { DraftContext, GeneratedDraft, GenerateOptions } from "@/modules/ai/types";
import { createCampaign } from "@/modules/campaigns/service";
import { generateLeadOutreach } from "@/modules/lead-outreach/service";
import { getLinkedinLimits } from "@/modules/limits/linkedinAccount";
import { generateDraftForProspect, sendMessage } from "@/modules/outreach/service";
import { activateVersion, createVersion, getActivePrompt, listVersions, PROMPT_KEYS } from "@/modules/prompts/service";
import { judgeMessagesForProspect, searchProspects, testDraftForProspect } from "@/modules/prompts/playground";
import { campaignInput, createdUserIds, createUser, deleteCreatedUsers, hasDatabase } from "./support/db";

const admin = vi.hoisted(() => ({ allowed: true }));
vi.mock("@/lib/admin", async () => {
  const { NextResponse } = await import("next/server");
  return {
    requireAdminApi: async () =>
      admin.allowed
        ? { user: { id: "admin" }, response: null }
        : { user: null, response: NextResponse.json({ error: "Not found." }, { status: 404 }) },
  };
});

const context: DraftContext = {
  prospectName: "Priya Rao",
  campaignName: "Founder pilots",
  icpTitles: [],
  icpIndustries: [],
  icpLocations: [],
};
const text = (length: number) => "Hello there. ".repeat(40).slice(0, length - 1) + "x";

/** Writes messages of these lengths in turn (the last one repeats) and records what it was asked. */
function writer(...lengths: number[]) {
  const calls: GenerateOptions[] = [];
  const generate = async (_: DraftContext, options: GenerateOptions = {}) => {
    const length = lengths[Math.min(calls.length, lengths.length - 1)];
    calls.push(options);
    return {
      message: text(length),
      personalizationReason: "",
      personalizationEvidence: [],
      confidence: 1,
      provider: "stub",
      model: "stub",
      demo: false,
      promptVersion: null,
      systemPrompt: null,
    } as GeneratedDraft;
  };
  return { calls, generate };
}

describe("the draft prompt (FLA-3)", () => {
  it("for a paid account, is the prompt from before the placeholder", async () => {
    // Migration 0013 stored that prompt as version 1.
    const sql = readFileSync("prisma/migrations/0013_system_prompts/migration.sql", "utf8");
    const before = sql.split("$prompt$")[1];
    for (const options of [{}, { noteLimit: 300 }, { noteLimit: 300, tooLong: [310] }]) {
      expect((await resolveDraftPrompt({ systemPrompt: DEFAULT_DRAFT_SYSTEM_PROMPT, ...options })).content).toBe(before);
      // A stored prompt without the placeholder isn't touched.
      expect((await resolveDraftPrompt({ systemPrompt: before, ...options })).content).toBe(before);
    }
  });

  it("has only the free limit for a free account, with no block", async () => {
    const { content } = await resolveDraftPrompt({ systemPrompt: DEFAULT_DRAFT_SYSTEM_PROMPT, noteLimit: 200 });
    expect(content).toContain("must be 200 characters or fewer in total");
    expect(content).toContain("within the 200-character limit");
    expect(content).not.toMatch(/300|NOTE_LIMIT|LENGTH LIMIT/);
  });

  it("keeps the block when a prompt with the placeholder still says 300 somewhere", async () => {
    const systemPrompt = "At most {{ NOTE_LIMIT }} characters. Aim for 280 to 300.";
    const { content } = await resolveDraftPrompt({ systemPrompt, noteLimit: 200 });
    expect(content.startsWith("At most 200 characters. Aim for 280 to 300.\n\nLENGTH LIMIT")).toBe(true);
  });

  it("ends with the length block for a free account when it has no placeholder", async () => {
    const { content } = await resolveDraftPrompt({ systemPrompt: "Any prompt. 300 characters.", noteLimit: 200 });
    expect(content.startsWith("Any prompt. 300 characters.\n\nLENGTH LIMIT FOR THIS SENDER.")).toBe(true);
    expect(content).toContain("must be 200 characters or fewer");
    expect(content).toContain("Aim for 180 to 199.");
  });

  it("says how long the earlier drafts were on the second attempt", async () => {
    const { content } = await resolveDraftPrompt({ systemPrompt: "P", noteLimit: 200, tooLong: [240, 251] });
    expect(content).toContain("Earlier drafts were 240, 251 characters long");
  });
});

describe("the judge's length checks (FLA-3)", () => {
  it("scores every length as before for a limit of 300", () => {
    const before = (length: number) => {
      if (length >= 288 && length <= 299) return 1;
      if ((length >= 270 && length <= 287) || length === 300) return 0.75;
      if (length >= 240 && length <= 269) return 0.5;
      return 0.25;
    };
    for (let length = 0; length <= 400; length += 1) {
      expect(lengthValue(length), `${length}`).toBe(before(length));
    }
    expect(lengthDescription(300)).toBe("288–299 → 1 · 270–287 or 300 → 0.75 · 240–269 → 0.5 · under 240 → 0.25.");
  });

  it("scales the bands to a limit of 200", () => {
    const expected: Array<[number, number]> = [
      [159, 0.25], [160, 0.5], [179, 0.5], [180, 0.75], [191, 0.75], [192, 1], [199, 1], [200, 0.75], [201, 0.25],
    ];
    for (const [length, value] of expected) {
      expect(lengthValue(length, 200), `${length}`).toBe(value);
    }
    expect(lengthValue(195)).toBe(0.25);
  });

  it("gates drafts over the sender's limit", async () => {
    expect(checkGate(text(201))).toBeNull();
    expect(checkGate(text(200), 200)).toBeNull();
    expect(checkGate(text(201), 200)).toMatchObject({ id: "G1", reason: expect.stringContaining("200-character") });
    const [result] = await judgeConnectionNotes({ context, messages: [text(201)], complete: null, noteLimit: 200 });
    expect(result.judgement?.gate?.id).toBe("G1");
  });
});

describe("the second attempt (FLA-3)", () => {
  it("is made once when no draft fits a free account", async () => {
    const { calls, generate } = writer(240, 230, 220, 190);
    const { draft, judge } = await writeBestDraft(context, { generate, complete: null, count: 3, noteLimit: 200 });
    expect(calls).toHaveLength(6);
    expect(calls[2].tooLong).toEqual([]);
    expect(calls[3].tooLong).toEqual([240, 230, 220]);
    expect(draft.message).toHaveLength(190);
    expect(judge).toMatchObject({ noteLimit: 200 });
    expect(judge?.candidates).toHaveLength(6);
    expect(judge?.candidates[judge.winnerIndex].body).toBe(draft.message);
  });

  it("isn't made when one fits, and that one wins", async () => {
    const { calls, generate } = writer(201, 170, 201);
    const { draft } = await writeBestDraft(context, { generate, complete: null, count: 3, noteLimit: 200 });
    expect(calls).toHaveLength(3);
    expect(draft.message).toHaveLength(170);
  });

  it("stops after one, and keeps a draft that is too long", async () => {
    const { calls, generate } = writer(250);
    const { draft } = await writeBestDraft(context, { generate, complete: null, count: 1, noteLimit: 200 });
    expect(calls).toHaveLength(2);
    expect(draft.message).toHaveLength(250);
  });

  it("keeps the first draft when the second attempt fails", async () => {
    const { calls, generate } = writer(250);
    const failing = async (facts: DraftContext, options: GenerateOptions) => {
      if (calls.length > 0) throw new Error("down");
      return generate(facts, options);
    };
    const { draft } = await writeBestDraft(context, { generate: failing, complete: null, count: 1, noteLimit: 200 });
    expect(draft.message).toHaveLength(250);
  });

  it("is never made for a paid account", async () => {
    for (const noteLimit of [undefined, 300]) {
      const { calls, generate } = writer(340);
      const { judge } = await writeBestDraft(context, { generate, complete: null, count: 3, noteLimit });
      expect(calls).toHaveLength(3);
      expect(judge).not.toHaveProperty("noteLimit");
    }
  });
});

const post = (userId: string, body: unknown) =>
  setType(new Request("http://test", { method: "POST", body: JSON.stringify(body) }), {
    params: Promise.resolve({ userId }),
  });

describe.skipIf(!hasDatabase)("with a user", () => {
  let sent: Array<{ message?: string }>;
  let connected: boolean;

  beforeEach(() => {
    admin.allowed = true;
    sent = [];
    connected = false;
    const json = (body: unknown) => new Response(JSON.stringify(body));
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      if (url.includes("/relation-requests") || url.includes("/chats/send")) {
        sent.push(JSON.parse(String(init.body)) as { message?: string });
        return json({ id: "x", chat_id: "x" });
      }
      return json({ id: "member", specifics: { network_distance: connected ? "FIRST_DEGREE" : "SECOND_DEGREE" } });
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    env.unipileApiKey = undefined;
  });

  afterAll(async () => {
    await prisma.invitationUsage.deleteMany({ where: { accountId: { startsWith: "acc_free_" } } });
    // Its events link to the user without a cascade.
    await prisma.leadOutreach.deleteMany({ where: { userId: { in: createdUserIds } } });
    await deleteCreatedUsers();
  });

  async function seed(options: { body?: string; premium?: boolean } = {}) {
    const user = await createUser("linkedin-type");
    if (options.premium === false) {
      expect((await post(user.id, { premium: false })).status).toBe(200);
    }
    const campaign = await createCampaign(user.id, campaignInput("Notes"));
    const { body } = options;
    const prospect = await prisma.prospect.create({
      data: {
        userId: user.id,
        campaignId: campaign.id,
        provider: "unipile",
        externalId: user.id,
        linkedinUrl: `https://www.linkedin.com/in/${user.id}`,
        fullName: `Person ${user.id}`,
        firstName: "Person",
        lastName: "One",
        discoveredAt: new Date(),
        matchReasons: [],
        isDemo: false,
        rawProfile: {},
        ...(body
          ? {
              messages: {
                create: {
                  campaignId: campaign.id,
                  body,
                  originalBody: body,
                  status: "approved",
                  approvedAt: new Date(),
                  approvedBodyHash: hashBody(body),
                },
              },
            }
          : {}),
      },
      include: { messages: true },
    });
    return { user, prospect, messageId: prospect.messages[0]?.id };
  }

  async function link(userId: string) {
    env.unipileApiKey = "test-key";
    await prisma.integrationConnection.create({
      data: { userId, provider: "unipile", status: "connected", externalAccountId: `acc_free_${userId}` },
    });
  }

  function stubProvider(...lengths: number[]) {
    const stub = writer(...lengths);
    vi.spyOn(ai, "getAiProvider").mockReturnValue({ id: "stub", ...stub } as unknown as ReturnType<typeof ai.getAiProvider>);
    return stub;
  }

  describe("the LinkedIn type (FLA-1)", () => {
    it("is Premium until an admin changes it, and changes back", async () => {
      const { id } = await createUser("type");
      expect(await getLinkedinLimits(id)).toMatchObject({ premium: true, noteMaxChars: 300 });
      expect(await (await post(id, { premium: false })).json()).toEqual({ premium: false });
      expect(await getLinkedinLimits(id)).toMatchObject({ premium: false, noteMaxChars: 200 });
      await post(id, { premium: true });
      expect(await getLinkedinLimits(id)).toMatchObject({ premium: true });
    });

    it("can't be changed by a non-admin, or with bad input", async () => {
      const { id } = await createUser("type");
      expect((await post(id, { premium: "no" })).status).toBe(400);
      expect((await post("nobody", { premium: false })).status).toBe(404);
      admin.allowed = false;
      expect((await post(id, { premium: false })).status).toBe(404);
      expect(await getLinkedinLimits(id)).toMatchObject({ premium: true });
    });
  });

  describe("the Non-premium prompt (FLA-3)", () => {
    it("starts as a copy of the Premium one with a limit of 200, and needs no block", async () => {
      const active = await getActivePrompt(PROMPT_KEYS.outreachDraftFree);
      expect(active).toMatchObject({ version: 1, content: DEFAULT_FREE_DRAFT_SYSTEM_PROMPT });
      expect(active.content).not.toMatch(/300|NOTE_LIMIT/);
      expect((await resolveDraftPrompt({ noteLimit: 200 })).content).toBe(active.content);
    });

    it("is used, and versioned, apart from the Premium one", async () => {
      const premium = await resolveDraftPrompt({ noteLimit: 300 });
      const key = PROMPT_KEYS.outreachDraftFree;
      const { activeVersionId } = await listVersions(key);
      const created = await createVersion({ key, content: "Short notes, 200 characters.", activate: true }, null);
      try {
        expect(await resolveDraftPrompt({ noteLimit: 200 })).toEqual({
          version: created.version,
          content: "Short notes, 200 characters.",
          promptKey: key,
        });
        expect(await resolveDraftPrompt({ noteLimit: 300 })).toEqual(premium);
        expect(await resolveDraftPrompt({})).toEqual(premium);
        expect(premium.promptKey).toBeUndefined();
      } finally {
        await activateVersion(activeVersionId!, null);
        await prisma.systemPromptVersion.delete({ where: { id: created.id } });
      }
    });
  });

  it("drafts for 200 characters for a Non-premium user, and 300 for a Premium one", async () => {
    for (const [premium, limit] of [[false, 200], [true, 300]] as const) {
      const { user, prospect } = await seed({ premium });
      const { calls } = stubProvider(150);
      await generateDraftForProspect(user.id, prospect.id);
      expect(new Set(calls.map((call) => call.noteLimit))).toEqual(new Set([limit]));
    }
  });

  it("limits a lead's connection request, not its other messages", async () => {
    const { user } = await seed({ premium: false });
    const lead = await prisma.lead.create({ data: { userId: user.id, firstName: "Lee", lastName: "Ng" } });
    const { calls } = stubProvider(150);
    const campaignContext = "Outreach software for B2B sales teams.";
    await generateLeadOutreach(user.id, lead.id, { messageType: "connection_request", campaignContext });
    await generateLeadOutreach(user.id, lead.id, { messageType: "follow_up", campaignContext });
    expect(calls.map((call) => call.noteLimit)).toEqual([200, 300]);
  });

  it("doesn't send a note over the user's limit, and keeps the approval", async () => {
    const free = await seed({ premium: false, body: text(201) });
    await link(free.user.id);
    await expect(sendMessage(free.user.id, free.messageId)).rejects.toThrow("200 characters or fewer");
    expect(sent).toHaveLength(0);
    expect(await prisma.outreachMessage.findUnique({ where: { id: free.messageId } })).toMatchObject({ status: "approved" });

    const paid = await seed({ body: text(300) });
    await link(paid.user.id);
    expect((await sendMessage(paid.user.id, paid.messageId)).status).toBe("invitation_sent");
    expect(sent[0].message).toHaveLength(300);
  });

  it("sends a long message to a connection of a Non-premium user", async () => {
    const { user, messageId } = await seed({ premium: false, body: text(280) });
    await link(user.id);
    connected = true;
    expect((await sendMessage(user.id, messageId)).status).toBe("sent");
  });

  describe("the playground", () => {
    const content = "Write a short LinkedIn note about the prospect.";

    it("uses the limit of the prospect's owner, or the one the admin picks", async () => {
      const free = await seed({ premium: false });
      const paid = await seed();
      const { calls } = stubProvider(201);
      const run = (prospectId: string, extra: object = {}) =>
        testDraftForProspect({ prospectId, content, messageType: "connection_request", judge: true, ...extra });

      const freeRun = await run(free.prospect.id);
      expect(freeRun.noteLimit).toBe(200);
      expect(freeRun.drafts[0].judgement?.gate?.id).toBe("G1");
      const paidRun = await run(paid.prospect.id);
      expect(paidRun.noteLimit).toBe(300);
      expect(paidRun.drafts[0].judgement?.gate).toBeNull();
      expect((await run(paid.prospect.id, { linkedinPremium: false })).noteLimit).toBe(200);
      // One draft each: no second attempt here.
      expect(calls.map((call) => call.noteLimit)).toEqual([200, 300, 200]);
      expect(await getLinkedinLimits(paid.user.id)).toMatchObject({ premium: true });

      const again = await judgeMessagesForProspect({ prospectId: free.prospect.id, messages: [text(201)] });
      expect(again.judgements[0].judgement?.gate?.id).toBe("G1");
    });

    it("lists each prospect with its owner's type", async () => {
      const { user } = await seed({ premium: false });
      expect((await searchProspects(user.id))[0]).toMatchObject({ ownerEmail: user.email, ownerPremium: false });
    });
  });
});
