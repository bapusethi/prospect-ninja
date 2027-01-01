/** Spec 012: AI tags for inbox threads. The LLM call is a stub. */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { StructuredCompletion } from "@/modules/ai/judge";

const mocks = vi.hoisted(() => ({
  complete: null as unknown,
  hold: false,
  admin: true,
  after: [] as Array<() => unknown>,
}));
vi.mock("@/modules/ai/classifyCompletion", () => ({ classifyCompletion: () => mocks.complete }));
vi.mock("@/modules/billing/state", async (original) => ({
  ...(await original<object>()),
  isOnHold: async () => mocks.hold,
}));
vi.mock("@/lib/admin", async () => {
  const { NextResponse } = await import("next/server");
  return {
    requireAdminApi: async () =>
      mocks.admin
        ? { user: { id: "admin" }, response: null }
        : { user: null, response: NextResponse.json({ error: "Not found." }, { status: 404 }) },
  };
});
vi.mock("next/server", async (original) => ({
  ...(await original<object>()),
  after: (work: () => unknown) => mocks.after.push(work),
}));

const { prisma } = await import("@/lib/db");
const { env } = await import("@/lib/env");
const { inngest } = await import("@/inngest/client");
const { classifyPending, classifyThread, getInboxTagStatus, pendingMembers, recordOurReply } = await import(
  "@/modules/inbox/classification"
);
const { getInboxThread, listInbox, setInboxStatus, threadIdFor } = await import("@/modules/inbox/service");
const { createUser, deleteCreatedUsers, hasDatabase } = await import("./support/db");
const webhook = await import("@/app/api/webhooks/unipile/route");
const admin = await import("@/app/api/admin/users/[userId]/classify-inbox/route");

const accounts: string[] = [];
let seq = 0;
const unique = (label: string) => `${label}-${Date.now()}-${++seq}`;
let clock = Date.now() - 86_400_000;

type Answer = { interested?: boolean; needsReply?: boolean; reason?: string };
/** An LLM stub that always gives this answer, and records its prompts. */
function ai(answer: Answer | Error = {}) {
  const prompts: string[] = [];
  const complete: StructuredCompletion = async (request) => {
    prompts.push(request.prompt);
    if (answer instanceof Error) {
      throw answer;
    }
    return { output: { interested: false, needsReply: false, reason: "Because.", ...answer }, provider: "stub", model: "stub-1" };
  };
  return { complete, prompts };
}

async function setup() {
  const user = await createUser("inbox-ai");
  const accountId = unique("acc");
  accounts.push(accountId);
  await prisma.integrationConnection.create({
    data: { userId: user.id, provider: "unipile", status: "connected", externalAccountId: accountId },
  });
  const campaign = await prisma.campaign.create({
    data: { userId: user.id, name: "A", icp: { productService: "Invoice automation for dentists." } },
  });
  return { userId: user.id, accountId, campaignId: campaign.id };
}

describe.skipIf(!hasDatabase)("inbox classification", () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  const inCampaign = (linkedinProviderId: string) =>
    prisma.inboxThreadCampaign.create({ data: { userId: ctx.userId, linkedinProviderId, campaignId: ctx.campaignId } });

  function event(memberId: string, text: string, from: "us" | "them", receivedAt: Date, id = unique("msg")) {
    return {
      provider: "unipile",
      event: "message.new",
      externalAccountId: ctx.accountId,
      verified: true,
      rawBody: "",
      headers: {},
      receivedAt,
      payload: {
        payload: {
          id,
          text,
          chat_id: `chat-${memberId}`,
          is_sender: from === "us",
          timestamp: receivedAt.toISOString(),
          sender: { id: from === "us" ? "me" : memberId, display_name: `Member ${memberId}` },
        },
      },
    };
  }
  /** Stores a message a minute after the last one. */
  async function say(memberId: string, text: string, from: "us" | "them" = "them", id?: string) {
    clock += 60_000;
    return prisma.webhookEvent.create({ data: event(memberId, text, from, new Date(clock), id) });
  }
  const row = (memberId: string) =>
    prisma.inboxThreadClassification.findUnique({
      where: { userId_linkedinProviderId: { userId: ctx.userId, linkedinProviderId: memberId } },
    });
  const thread = async (memberId: string) =>
    (await listInbox(ctx.userId)).threads.find((t) => t.threadId === threadIdFor(memberId))!;

  beforeEach(async () => {
    mocks.hold = false;
    mocks.admin = true;
    mocks.complete = null;
    mocks.after.length = 0;
    vi.restoreAllMocks();
    ctx = await setup();
  });
  afterAll(async () => {
    await prisma.webhookEvent.deleteMany({ where: { externalAccountId: { in: accounts } } });
    await deleteCreatedUsers();
  });

  describe("CLS-1: which threads", () => {
    it("reads a campaign thread in both directions, with what the campaign offers", async () => {
      await inCampaign("m1");
      await say("m1", "Hi");
      await say("m1", "We automate invoices", "us");
      await say("m1", "What does it cost?");
      const { complete, prompts } = ai({ interested: true, needsReply: true });

      expect(await classifyThread(ctx.userId, "m1", complete)).toBe("classified");

      expect(JSON.parse(prompts[0])).toEqual({
        campaign: { name: "A", offer: "Invoice automation for dentists." },
        messages: [
          { from: "prospect", text: "Hi" },
          { from: "us", text: "We automate invoices" },
          { from: "prospect", text: "What does it cost?" },
        ],
      });
      expect(await thread("m1")).toMatchObject({
        status: "interested",
        statusSource: "ai",
        needsReply: true,
        aiReason: "Because.",
      });
    });

    it("never sends a thread without a campaign, or a bare connection, to the AI", async () => {
      await say("m1", "Hey, dinner on Friday?");
      await inCampaign("m2");
      await prisma.webhookEvent.create({
        data: {
          ...event("m2", "", "them", new Date()),
          event: "relation.new",
          payload: { payload: { user: { id: "m2", display_name: "New" } } },
        },
      });
      const { complete, prompts } = ai();

      expect(await classifyThread(ctx.userId, "m1", complete)).toBe("no_campaign");
      expect(await classifyThread(ctx.userId, "m2", complete)).toBe("no_messages");
      expect(prompts).toEqual([]);
    });

    it("drops the AI's tags with the campaign, and keeps the user's status", async () => {
      for (const member of ["m1", "m2"]) {
        await inCampaign(member);
        await say(member, "Price?");
        await classifyThread(ctx.userId, member, ai({ interested: true, needsReply: true }).complete);
      }
      await setInboxStatus(ctx.userId, (await thread("m2")).eventId, "meeting_booked");

      await prisma.campaign.delete({ where: { id: ctx.campaignId } });

      expect(await thread("m1")).toMatchObject({ status: null, statusSource: null, needsReply: false, aiReason: null });
      expect(await thread("m2")).toMatchObject({ status: "meeting_booked", statusSource: "user", needsReply: false });
    });

    it("doesn't read another user's thread", async () => {
      const other = ctx;
      await inCampaign("m1");
      await say("m1", "Price?");
      ctx = await setup();

      expect(await classifyThread(ctx.userId, "m1", ai().complete)).toBe("no_messages");
      expect(await classifyThread(other.userId, "m1", ai().complete)).toBe("classified");
    });
  });

  it("CLS-2: a later message can take the interest away", async () => {
    await inCampaign("m1");
    await say("m1", "Tell me more");
    await classifyThread(ctx.userId, "m1", ai({ interested: true }).complete);
    expect((await thread("m1")).status).toBe("interested");

    await say("m1", "We went with someone else");
    await classifyThread(ctx.userId, "m1", ai({ interested: false }).complete);
    expect((await thread("m1")).status).toBeNull();
  });

  describe("CLS-3: needs your reply", () => {
    beforeEach(async () => {
      await inCampaign("m1");
      await say("m1", "How much is it?");
      await classifyThread(ctx.userId, "m1", ai({ needsReply: true }).complete);
    });

    it("goes as soon as our reply is recorded, without an AI call, and keeps the interest", async () => {
      expect((await thread("m1")).needsReply).toBe(true);
      await say("m1", "$10", "us");

      expect((await thread("m1")).needsReply).toBe(false);
      expect((await getInboxThread(ctx.userId, threadIdFor("m1")))?.needsReply).toBe(false);
      expect(await recordOurReply(ctx.userId, "chat-m1")).toBe(1);
      expect((await row("m1"))?.needsReply).toBe(false);
    });

    it("stays gone when our reply is older than the events the list loads", async () => {
      await say("m1", "$10", "us");
      await recordOurReply(ctx.userId, "chat-m1");
      await prisma.webhookEvent.createMany({
        data: Array.from({ length: 200 }, (_, n) => event(`x${n}`, "Hi", "us", new Date(clock + 1000 + n))),
      });

      expect(await thread("m1")).toMatchObject({ lastFromMe: false, needsReply: false });
    });

    it("isn't removed by a late job when they have written again since", async () => {
      await say("m1", "$10", "us");
      await say("m1", "Per month?");
      expect(await recordOurReply(ctx.userId, "chat-m1")).toBe(0);
      expect((await thread("m1")).needsReply).toBe(true);
    });

    it("is not set when we reply while the AI is reading", async () => {
      await say("m1", "Per month?");
      const complete: StructuredCompletion = async () => {
        await say("m1", "Yes", "us");
        return { output: { interested: true, needsReply: true, reason: "" }, provider: "stub", model: "stub" };
      };
      await classifyThread(ctx.userId, "m1", complete);
      expect(await row("m1")).toMatchObject({ interested: true, needsReply: false });
    });

    it("goes when the next message needs no answer", async () => {
      await say("m1", "Never mind, found it");
      await classifyThread(ctx.userId, "m1", ai({ needsReply: false }).complete);
      expect((await thread("m1")).needsReply).toBe(false);
    });
  });

  describe("CLS-4: the user's choice wins", () => {
    beforeEach(async () => {
      await inCampaign("m1");
      await say("m1", "Price?");
    });
    const classify = () => classifyThread(ctx.userId, "m1", ai({ interested: true, needsReply: true }).complete);

    it("keeps the user's status, which the AI never writes", async () => {
      await setInboxStatus(ctx.userId, (await thread("m1")).eventId, "not_now");
      await classify();

      expect(await thread("m1")).toMatchObject({ status: "not_now", statusSource: "user", needsReply: true });
      expect(await prisma.leadReplyStatus.findMany({ where: { userId: ctx.userId } })).toMatchObject([{ status: "not_now" }]);
    });

    it("keeps a cleared Interested off when they write again", async () => {
      await classify();
      await setInboxStatus(ctx.userId, (await thread("m1")).eventId, null);
      expect(await thread("m1")).toMatchObject({ status: null, statusSource: null });

      await say("m1", "So, the price?");
      await classify();
      expect(await thread("m1")).toMatchObject({ status: null, needsReply: true });
    });

    it("lets the user replace the AI's status", async () => {
      await classify();
      await setInboxStatus(ctx.userId, (await thread("m1")).eventId, "meeting_booked");
      expect(await thread("m1")).toMatchObject({ status: "meeting_booked", statusSource: "user" });
    });
  });

  it("CLS-5: tabs and counts cover both sources, and combine with the campaign filter", async () => {
    for (const member of ["m1", "m2"]) {
      await inCampaign(member);
    }
    for (const member of ["m1", "m2", "m3"]) {
      await say(member, "Price?");
    }
    await classifyThread(ctx.userId, "m1", ai({ interested: true, needsReply: true }).complete);
    await setInboxStatus(ctx.userId, (await thread("m2")).eventId, "interested");
    const ids = async (...args: Parameters<typeof listInbox> extends [string, ...infer R] ? R : never) =>
      (await listInbox(ctx.userId, ...args)).threads.map((t) => t.threadId).sort();

    expect(await ids("interested")).toEqual([threadIdFor("m1"), threadIdFor("m2")]);
    expect(await ids("needs_reply")).toEqual([threadIdFor("m1")]);
    expect(await ids("needs_reply", [ctx.campaignId])).toEqual([threadIdFor("m1")]);
    expect(await ids("needs_reply", ["none"])).toEqual([]);
    expect((await listInbox(ctx.userId)).counts).toMatchObject({ all: 3, interested: 2, needs_reply: 1 });
    expect((await thread("m2")).statusSource).toBe("user");
  });

  describe("CLS-6: when it runs", () => {
    const post = (payload: object) =>
      webhook.POST(
        new Request("http://localhost/api/webhooks/unipile", {
          method: "POST",
          body: JSON.stringify({ type: "message.new", account_id: ctx.accountId, payload }),
        }),
      );
    beforeEach(() => {
      vi.spyOn(env, "unipileWebhookVerify", "get" as never).mockReturnValue(false as never);
    });

    it("queues a job per message, after the response", async () => {
      const send = vi.spyOn(inngest, "send").mockResolvedValue({ ids: [] });
      await post({ id: "1", is_sender: false, sender: { id: "m1" }, chat_id: "c1", text: "Hi" });
      await post({ id: "2", is_sender: true, sender: { id: "me" }, chat_id: "c1", text: "Hello" });
      expect(send).not.toHaveBeenCalled();

      await Promise.all(mocks.after.map((work) => work()));
      expect(send.mock.calls.map(([sent]) => sent)).toMatchObject([
        { name: "inbox/classify.requested", data: { userId: ctx.userId, memberId: "m1" } },
        { name: "inbox/reply.recorded", data: { userId: ctx.userId, chatId: "c1" } },
      ]);
    });

    it("stores the message and answers 200 when the queue is down", async () => {
      vi.spyOn(inngest, "send").mockRejectedValue(new Error("no connection"));
      vi.spyOn(console, "error").mockImplementation(() => {});
      const response = await post({ id: "1", is_sender: false, sender: { id: "m1" }, chat_id: "c1", text: "Hi" });
      await Promise.all(mocks.after.map((work) => work()));

      expect(response.status).toBe(200);
      expect((await listInbox(ctx.userId)).threads).toHaveLength(1);
    });

    it("reads a message once, even when its webhook came twice", async () => {
      await inCampaign("m1");
      const { complete, prompts } = ai();
      await say("m1", "Price?", "them", "same");
      await classifyThread(ctx.userId, "m1", complete);
      await say("m1", "Price?", "them", "same");

      expect(await classifyThread(ctx.userId, "m1", complete)).toBe("up_to_date");
      expect(prompts).toHaveLength(1);
    });

    it("makes no call on hold or in demo mode, and keeps the tags when the AI fails", async () => {
      await inCampaign("m1");
      await say("m1", "Price?");
      await classifyThread(ctx.userId, "m1", ai({ interested: true }).complete);
      await say("m1", "Hello?");

      await expect(classifyThread(ctx.userId, "m1", ai(new Error("down")).complete)).rejects.toThrow("down");
      await expect(
        classifyThread(ctx.userId, "m1", async () => ({ output: { interested: "yes" }, provider: "x", model: "x" })),
      ).rejects.toThrow("schema");
      expect((await thread("m1")).status).toBe("interested");

      const { complete, prompts } = ai();
      mocks.hold = true;
      expect(await classifyThread(ctx.userId, "m1", complete)).toBe("billing_hold");
      mocks.hold = false;
      expect(await classifyThread(ctx.userId, "m1", null)).toBe("demo");
      expect(prompts).toEqual([]);
    });
  });

  describe("CLS-7 and CLS-8: existing conversations", () => {
    beforeEach(async () => {
      await inCampaign("m1");
      await inCampaign("m2");
      for (const member of ["m1", "m2", "m3"]) {
        await say(member, `Price? ${member}`);
      }
    });
    const members = (results: Awaited<ReturnType<typeof classifyPending>>) => results.map((r) => r.thread.memberId).sort();

    it("lists without calling the AI, then tags, then finds nothing", async () => {
      const { complete, prompts } = ai();
      expect(members(await classifyPending(ctx.userId, {}, complete))).toEqual(["m1", "m2"]);
      expect(prompts).toEqual([]);

      expect(members(await classifyPending(ctx.userId, { apply: true }, complete))).toEqual(["m1", "m2"]);
      expect(prompts).toHaveLength(2);
      expect(await classifyPending(ctx.userId, { apply: true }, complete)).toEqual([]);
    });

    it("can be limited to a thread, and refuses unknown ones, holds and demo mode", async () => {
      const { complete } = ai();
      expect(members(await classifyPending(ctx.userId, { threadIds: [threadIdFor("m2")] }, complete))).toEqual(["m2"]);
      await expect(classifyPending(ctx.userId, { threadIds: ["nope"] }, complete)).rejects.toThrow("Not a thread");
      await expect(classifyPending(ctx.userId, { apply: true }, null)).rejects.toThrow("demo");
      mocks.hold = true;
      await expect(classifyPending(ctx.userId, {}, complete)).rejects.toThrow("hold");
    });

    it("covers threads older than the latest 200 events, and carries on after a failure", async () => {
      await prisma.webhookEvent.createMany({
        data: Array.from({ length: 510 }, (_, n) => event("x", "Hi", "them", new Date(clock + 1000 + n))),
      });
      const failing: StructuredCompletion = async (request) => {
        if (request.prompt.includes("Price? m1")) {
          throw new Error("down");
        }
        return ai().complete(request);
      };
      const results = await classifyPending(ctx.userId, { apply: true }, failing);

      expect(results.filter((r) => r.error).map((r) => r.thread.memberId)).toEqual(["m1"]);
      expect(await pendingMembers(ctx.userId)).toEqual(["m1"]);
    });

    it("agrees on the newest message when two have the same time", async () => {
      const at = new Date(clock + 5000);
      await prisma.webhookEvent.createMany({
        data: [event("m1", "b", "them", at, "id-b"), event("m1", "a", "them", at, "id-a")],
      });
      await classifyPending(ctx.userId, { apply: true }, ai().complete);
      expect(await pendingMembers(ctx.userId)).toEqual([]);
    });

    const params = () => ({ params: Promise.resolve({ userId: ctx.userId }) });
    const request = () => new Request("http://localhost");

    it("admin button: counts, then queues the whole user", async () => {
      mocks.complete = ai().complete;
      const send = vi.spyOn(inngest, "send").mockResolvedValue({ ids: [] });

      expect(await (await admin.GET(request(), params())).json()).toEqual({ total: 2, remaining: 2, disabledReason: null });
      const response = await admin.POST(request(), params());
      expect(response.status).toBe(202);
      expect(await response.json()).toEqual({ queued: 2 });
      expect(send.mock.calls[0][0]).toMatchObject({ name: "inbox/classify-all.requested", data: { userId: ctx.userId } });
      expect((await pendingMembers(ctx.userId)).sort()).toEqual(["m1", "m2"]);

      await classifyPending(ctx.userId, { apply: true }, ai().complete);
      expect(await getInboxTagStatus(ctx.userId)).toMatchObject({ remaining: 0, disabledReason: expect.any(String) });
    });

    it("admin button: refuses non-admins, unknown users, holds and demo mode, and reports a dead queue", async () => {
      const send = vi.spyOn(inngest, "send").mockRejectedValue(new Error("no connection"));
      vi.spyOn(console, "error").mockImplementation(() => {});
      expect((await admin.POST(request(), params())).status).toBe(409); // demo

      mocks.complete = ai().complete;
      mocks.hold = true;
      expect((await admin.POST(request(), params())).status).toBe(409);
      expect(await pendingMembers(ctx.userId)).toEqual([]);
      mocks.hold = false;
      expect((await admin.POST(request(), { params: Promise.resolve({ userId: "nobody" }) })).status).toBe(404);
      mocks.admin = false;
      expect((await admin.GET(request(), params())).status).toBe(404);
      expect((await admin.POST(request(), params())).status).toBe(404);
      expect(send).not.toHaveBeenCalled();

      mocks.admin = true;
      expect((await admin.POST(request(), params())).status).toBe(503);
    });
  });
});
