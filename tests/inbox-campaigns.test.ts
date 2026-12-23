/** Spec 009: which campaign an inbox thread belongs to, the filter and the backfill. */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { NO_CAMPAIGN } from "@/modules/inbox/constants";
import {
  fillMissingCampaigns,
  getInboxThread,
  listInbox,
  setInboxStatus,
  threadIdFor,
} from "@/modules/inbox/service";
import { createUser, deleteCreatedUsers, hasDatabase } from "./support/db";

const accounts: string[] = [];
let seq = 0;
const unique = (label: string) => `${label}-${Date.now()}-${++seq}`;

async function setup() {
  const user = await createUser("inbox");
  const accountId = unique("acc");
  accounts.push(accountId);
  await prisma.integrationConnection.create({
    data: { userId: user.id, provider: "unipile", status: "connected", externalAccountId: accountId },
  });
  const [a, b] = await Promise.all(["A", "B"].map((name) => createCampaignRow(user.id, name)));
  return { userId: user.id, accountId, a, b };
}

async function createCampaignRow(userId: string, name: string) {
  return (await prisma.campaign.create({ data: { userId, name, icp: {} } })).id;
}

async function addProspect(
  userId: string,
  campaignId: string,
  data: { memberId?: string; url?: string; sentAt?: Date; isDemo?: boolean },
) {
  const externalId = unique("ext");
  return prisma.prospect.create({
    data: {
      userId,
      campaignId,
      provider: "test",
      externalId,
      linkedinUrl: data.url ?? `https://www.linkedin.com/in/${externalId}`,
      linkedinProviderId: data.memberId ?? null,
      fullName: "Pat Prospect",
      matchReasons: [],
      rawProfile: {},
      isDemo: data.isDemo ?? false,
      ...(data.sentAt
        ? { messages: { create: { campaignId, status: "sent", body: "Our campaign note", sentAt: data.sentAt } } }
        : {}),
    },
  });
}

function messageEvent(accountId: string, memberId: string, receivedAt = new Date(), profileUrl?: string) {
  return {
    provider: "unipile",
    event: "message.new",
    externalAccountId: accountId,
    verified: true,
    rawBody: "",
    headers: {},
    receivedAt,
    payload: {
      payload: {
        id: unique("msg"),
        text: "Hello",
        chat_id: `chat-${memberId}`,
        is_sender: false,
        timestamp: receivedAt.toISOString(),
        sender: { id: memberId, display_name: `Member ${memberId}`, ...(profileUrl ? { profile_url: profileUrl } : {}) },
      },
    },
  };
}

async function receive(accountId: string, memberId: string, profileUrl?: string) {
  return prisma.webhookEvent.create({ data: messageEvent(accountId, memberId, new Date(), profileUrl) });
}

async function connect(accountId: string, memberId: string) {
  await prisma.webhookEvent.create({
    data: {
      ...messageEvent(accountId, memberId),
      event: "relation.new",
      payload: { payload: { id: unique("rel"), user: { id: memberId, display_name: "New connection" } } },
    },
  });
}

const tag = (userId: string, linkedinProviderId: string, campaignId: string) =>
  prisma.inboxThreadCampaign.create({ data: { userId, linkedinProviderId, campaignId } });

const campaignsByMember = async (userId: string) =>
  Object.fromEntries((await listInbox(userId)).threads.map((thread) => [thread.threadId, thread.campaignId]));

describe.skipIf(!hasDatabase)("inbox campaigns", () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => {
    ctx = await setup();
  });
  afterAll(async () => {
    await prisma.webhookEvent.deleteMany({ where: { externalAccountId: { in: accounts } } });
    await deleteCreatedUsers();
  });

  describe("ICT-1: which campaign", () => {
    it("matches a prospect by provider id, on the list and the open thread", async () => {
      await addProspect(ctx.userId, ctx.a, { memberId: "m1" });
      await receive(ctx.accountId, "m1");

      expect((await listInbox(ctx.userId)).threads[0]).toMatchObject({ campaignId: ctx.a, campaignName: "A" });
      expect(await getInboxThread(ctx.userId, threadIdFor("m1"))).toMatchObject({ campaignId: ctx.a });
    });

    it("matches a prospect without a provider id by profile URL and shows its message", async () => {
      await addProspect(ctx.userId, ctx.a, { url: "https://linkedin.com/in/Jane-Doe/", sentAt: new Date(1_000) });
      await receive(ctx.accountId, "m1", "https://www.linkedin.com/in/jane-doe?trk=x");
      await receive(ctx.accountId, "m1"); // The newest message has no profile URL.

      const thread = await getInboxThread(ctx.userId, threadIdFor("m1"));

      expect(await campaignsByMember(ctx.userId)).toEqual({ [threadIdFor("m1")]: ctx.a });
      expect(thread?.campaignId).toBe(ctx.a);
      expect(thread?.messages[0]).toMatchObject({ text: "Our campaign note", label: "Campaign message · A" });
    });

    it("does not match demo prospects by URL", async () => {
      await addProspect(ctx.userId, ctx.a, { url: "https://linkedin.com/in/demo-person", isDemo: true });
      await receive(ctx.accountId, "m1", "https://linkedin.com/in/demo-person");

      expect(await campaignsByMember(ctx.userId)).toEqual({ [threadIdFor("m1")]: null });
    });

    it("prefers the most recently messaged prospect", async () => {
      const day = 86_400_000;
      await addProspect(ctx.userId, ctx.b, { memberId: "m1", sentAt: new Date(Date.now() - day) });
      await addProspect(ctx.userId, ctx.a, { memberId: "m1", sentAt: new Date(Date.now() - 7 * day) });
      await addProspect(ctx.userId, ctx.a, { memberId: "m1" });
      await receive(ctx.accountId, "m1");

      expect(await campaignsByMember(ctx.userId)).toEqual({ [threadIdFor("m1")]: ctx.b });
    });

    it("uses a stored tag only when no prospect matches", async () => {
      await tag(ctx.userId, "m1", ctx.b);
      await receive(ctx.accountId, "m1");
      expect(await campaignsByMember(ctx.userId)).toEqual({ [threadIdFor("m1")]: ctx.b });

      await addProspect(ctx.userId, ctx.a, { memberId: "m1" });
      expect(await campaignsByMember(ctx.userId)).toEqual({ [threadIdFor("m1")]: ctx.a });
    });

    it("ignores other users' prospects and tags", async () => {
      const other = await setup();
      await addProspect(other.userId, other.a, { memberId: "m1" });
      await addProspect(other.userId, other.a, { url: "https://linkedin.com/in/shared" });
      await tag(other.userId, "m1", other.a);
      await receive(ctx.accountId, "m1", "https://linkedin.com/in/shared");

      expect(await campaignsByMember(ctx.userId)).toEqual({ [threadIdFor("m1")]: null });
    });
  });

  describe("ICT-3: filter", () => {
    beforeEach(async () => {
      await tag(ctx.userId, "a1", ctx.a);
      await tag(ctx.userId, "a2", ctx.a);
      await tag(ctx.userId, "b1", ctx.b);
      for (const member of ["a1", "a2", "b1", "n1"]) {
        await receive(ctx.accountId, member);
      }
      await connect(ctx.accountId, "a1");
      await connect(ctx.accountId, "n2");
    });
    const ids = (result: Awaited<ReturnType<typeof listInbox>>) => result.threads.map((t) => t.threadId).sort();

    it("lists and counts only the selected campaign", async () => {
      const result = await listInbox(ctx.userId, undefined, [ctx.a]);

      expect(ids(result)).toEqual([threadIdFor("a1"), threadIdFor("a2")]);
      expect(result.counts).toMatchObject({ all: 2, connected: 1 });
      expect(result.connections).toHaveLength(1);
      expect(result.selected).toEqual([ctx.a]);
    });

    it("combines with status", async () => {
      const event = (await listInbox(ctx.userId)).threads.find((t) => t.threadId === threadIdFor("a1"))!;
      await setInboxStatus(ctx.userId, event.eventId, "interested");

      expect(ids(await listInbox(ctx.userId, "interested", [ctx.a]))).toEqual([threadIdFor("a1")]);
      expect(ids(await listInbox(ctx.userId, "interested", [ctx.b]))).toEqual([]);
    });

    it("lists threads with no campaign", async () => {
      const result = await listInbox(ctx.userId, undefined, [NO_CAMPAIGN]);

      expect(ids(result)).toEqual([threadIdFor("n1")]);
      expect(result.counts).toMatchObject({ all: 1, connected: 1 });
    });

    it("combines several campaigns and no campaign", async () => {
      const both = await listInbox(ctx.userId, undefined, [ctx.a, ctx.b]);
      expect(ids(both)).toEqual(["a1", "a2", "b1"].map(threadIdFor).sort());
      expect(both.counts).toMatchObject({ all: 3, connected: 1 });

      const withNone = await listInbox(ctx.userId, undefined, [ctx.b, NO_CAMPAIGN]);
      expect(ids(withNone)).toEqual(["b1", "n1"].map(threadIdFor).sort());
    });

    it("shows every thread, with or without a campaign, when nothing is selected", async () => {
      const result = await listInbox(ctx.userId);

      expect(ids(result)).toEqual(["a1", "a2", "b1", "n1"].map(threadIdFor).sort());
      expect(result.counts).toMatchObject({ all: 4, connected: 2 });
    });

    it("drops foreign ids but keeps the valid ones", async () => {
      const other = await setup();

      expect((await listInbox(ctx.userId, undefined, [other.a, ctx.b])).selected).toEqual([ctx.b]);
    });

    it("ignores another user's campaign", async () => {
      const other = await setup();
      const result = await listInbox(ctx.userId, undefined, [other.a]);

      expect(result.threads).toHaveLength(4);
      expect(result.selected).toEqual([]);
      expect(result.campaigns.map((c) => c.id).sort()).toEqual([ctx.a, ctx.b].sort());
    });
  });

  describe("ICT-4: filling in missing campaigns", () => {
    const tags = () =>
      prisma.inboxThreadCampaign.findMany({
        where: { userId: ctx.userId },
        select: { linkedinProviderId: true, campaignId: true },
        orderBy: { linkedinProviderId: "asc" },
      });

    beforeEach(async () => {
      await addProspect(ctx.userId, ctx.a, { memberId: "m1" });
      for (const member of ["m1", "m2", "m3"]) {
        await receive(ctx.accountId, member);
      }
      await connect(ctx.accountId, "only-connected");
    });

    it("writes nothing in a dry run", async () => {
      const result = await fillMissingCampaigns(ctx.userId, ctx.b);

      expect(result.threads.map((t) => t.threadId).sort()).toEqual([threadIdFor("m2"), threadIdFor("m3")]);
      expect(await tags()).toEqual([]);
    });

    it("tags only threads without a campaign, once", async () => {
      expect((await fillMissingCampaigns(ctx.userId, ctx.b, { apply: true })).threads).toHaveLength(2);

      expect(await tags()).toEqual([
        { linkedinProviderId: "m2", campaignId: ctx.b },
        { linkedinProviderId: "m3", campaignId: ctx.b },
      ]);
      expect((await fillMissingCampaigns(ctx.userId, ctx.a, { apply: true })).threads).toEqual([]);
      expect(await campaignsByMember(ctx.userId)).toMatchObject({ [threadIdFor("m1")]: ctx.a, [threadIdFor("m2")]: ctx.b });
    });

    it("can be limited to named threads", async () => {
      await fillMissingCampaigns(ctx.userId, ctx.b, { threadIds: [threadIdFor("m2")], apply: true });

      expect(await tags()).toEqual([{ linkedinProviderId: "m2", campaignId: ctx.b }]);
    });

    it("refuses a foreign campaign, an unknown thread and an unlinked account", async () => {
      const other = await setup();
      const unlinked = await createUser("inbox-unlinked");
      const campaign = await createCampaignRow(unlinked.id, "C");

      await expect(fillMissingCampaigns(ctx.userId, other.a, { apply: true })).rejects.toThrow("Campaign not found");
      await expect(
        fillMissingCampaigns(ctx.userId, ctx.b, { threadIds: [threadIdFor("m2"), "nope"], apply: true }),
      ).rejects.toThrow("Not a thread");
      await expect(fillMissingCampaigns(unlinked.id, campaign, { apply: true })).rejects.toThrow("no linked LinkedIn");
      expect(await tags()).toEqual([]);
    });

    it("reaches threads older than the events the inbox loads", async () => {
      const start = Date.now() - 10_000_000;
      await prisma.webhookEvent.createMany({
        data: [
          messageEvent(ctx.accountId, "old", new Date(start - 1)),
          // More than two batches, all with one timestamp, so paging can't rely on time alone.
          ...Array.from({ length: 1100 }, () => messageEvent(ctx.accountId, "m2", new Date(start))),
        ],
      });

      const { threads } = await fillMissingCampaigns(ctx.userId, ctx.b, { apply: true });

      expect(threads.map((t) => t.threadId)).toContain(threadIdFor("old"));
    });
  });

  it("ICT-5: keeps the thread without a campaign when the campaign is deleted", async () => {
    await receive(ctx.accountId, "m1");
    await fillMissingCampaigns(ctx.userId, ctx.a, { apply: true });
    await prisma.campaign.delete({ where: { id: ctx.a } });

    expect(await campaignsByMember(ctx.userId)).toEqual({ [threadIdFor("m1")]: null });
  });
});
