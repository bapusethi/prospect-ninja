/** Spec 010, part 3: connection request limits, the waiting list and background sends. */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inngest } from "@/inngest/client";
import { prepareQueuedSend, type QueuedSend, runQueuedSend } from "@/inngest/functions/send";
import { hashBody } from "@/lib/crypto";
import { utcDateOnly } from "@/lib/dates";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { createCampaign } from "@/modules/campaigns/service";
import { attachAccount, disconnectUnipile } from "@/modules/integrations/unipileAuth";
import {
  checkInvitation,
  getInvitationUsage,
  projectSend,
  reserveInvitation,
  takeSendTurn,
} from "@/modules/limits/invitations";
import { sendState, waitText } from "@/modules/limits/invitationText";
import { queueSends, resumeWaitingMessages } from "@/modules/outreach/sendQueue";
import {
  approveAndSendDrafts,
  countDraftQueue,
  editMessage,
  listReadyToSend,
  rejectMessage,
  sendMessage,
  sendProblem,
} from "@/modules/outreach/service";
import { campaignInput, createdUserIds, createUser, deleteCreatedUsers, hasDatabase } from "./support/db";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const growth = { connectionRequestsPerUserPerDay: 30, connectionRequestsPerUserPerWeek: 200 };
const noon = new Date("2026-12-23T12:00:00Z");
const at = (value: string) => new Date(value);
const state = (counts: number[], blockedUntil: Date | null = null) => ({ counts, blockedUntil });

describe("when a request can go out", () => {
  it("is now while both limits have room", () => {
    expect(projectSend(state([0, 0, 0, 0, 0, 0, 29]), growth, 0, noon)).toBeNull();
  });

  it("is the next 00:00 UTC at the daily limit", () => {
    expect(projectSend(state([0, 0, 0, 0, 0, 0, 30]), growth, 0, noon)).toEqual({
      reason: "daily_limit",
      until: at("2026-12-24T00:00:00Z"),
    });
  });

  it("allows 20 on the seventh day after six days of 30, then waits for the week", () => {
    expect(projectSend(state([30, 30, 30, 30, 30, 30, 19]), growth, 0, noon)).toBeNull();
    expect(projectSend(state([30, 30, 30, 30, 30, 30, 20]), growth, 0, noon)).toEqual({
      reason: "weekly_limit",
      until: at("2026-12-24T00:00:00Z"),
    });
    // The 200 were sent on the oldest days but one: nothing frees up tomorrow.
    expect(projectSend(state([0, 100, 100, 0, 0, 0, 0]), growth, 0, noon)).toEqual({
      reason: "weekly_limit",
      until: at("2026-12-25T00:00:00Z"),
    });
  });

  it("comes after the waiting messages, over as many days as they need", () => {
    const full = state([0, 0, 0, 0, 0, 0, 30]);
    expect(projectSend(full, growth, 29, noon)?.until).toEqual(at("2026-12-24T00:00:00Z"));
    expect(projectSend(full, growth, 30, noon)?.until).toEqual(at("2026-12-25T00:00:00Z"));
    expect(projectSend(state([0, 0, 0, 0, 0, 0, 0]), growth, 30, noon)?.reason).toBe("daily_limit");
  });

  it("is the end of the block while LinkedIn refuses", () => {
    const until = at("2026-12-24T09:00:00Z");
    expect(projectSend(state([0, 0, 0, 0, 0, 0, 0], until), growth, 0, noon)).toEqual({
      reason: "linkedin_limit",
      until,
    });
    expect(projectSend(state([0, 0, 0, 0, 0, 0, 0], until), growth, 0, until)).toBeNull();
  });
});

describe("texts", () => {
  it("say what happened, that it isn't sent and what happens next", () => {
    const limits = { perDay: 30, perWeek: 200 };
    expect(waitText("daily_limit", "11:00 am", limits)).toBe(
      "You've reached today's limit of 30 connection requests. This one hasn't been sent yet. Your approval is saved, and we'll send it automatically after 11:00 am.",
    );
    expect(waitText("weekly_limit", "Thu 24 Dec", limits)).toContain("this week's limit of 200");
    // LinkedIn doesn't say which limit it was, so neither do we.
    expect(waitText("linkedin_limit", "11:00 am", limits)).not.toMatch(/day|week|limit/);
    expect(waitText("gave_up", "", limits)).toContain("we've stopped trying");
  });
});

describe("a background send that never ran", () => {
  const queued = (minutesAgo: number) => ({
    sendQueuedAt: new Date(noon.getTime() - minutesAgo * 60_000),
    sendStartedAt: null,
    sendAfter: null,
    sendWaitReason: null,
  });

  it("shows as sending for an hour, then goes back to the user", () => {
    expect(sendState(queued(59), noon)).toBe("sending");
    expect(sendState(queued(61), noon)).toBeNull();
  });

  it("is still sending if it has just been started", () => {
    expect(sendState({ ...queued(61), sendStartedAt: noon }, noon)).toBe("sending");
  });
});

/** What the stubbed Unipile answers to a connection request, and what it was asked to send. */
let answer: () => Response | Promise<Response>;
let distance: string;
let invited: string[];
let chats: string[];
let lookups: number;
let events: Array<{ data: Omit<QueuedSend, "messageId"> & { messageIds: string[] } }>;
let accounts = 0;

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });
const limitReached = () => json({ type: "provider/usage_limit_reached" }, 403);

beforeEach(() => {
  env.unipileApiKey = "test-key";
  answer = () => json({ id: "invite" });
  distance = "SECOND_DEGREE";
  invited = [];
  chats = [];
  lookups = 0;
  events = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    if (url.includes("/relation-requests")) {
      const response = await answer();
      if (response.ok) invited.push((JSON.parse(String(init.body)) as { message: string }).message);
      return response;
    }
    if (url.includes("/chats/send")) {
      chats.push((JSON.parse(String(init.body)) as { text: string }).text);
      return json({ chat_id: "chat" });
    }
    if (url.includes("/users/")) {
      lookups += 1;
      return json({ id: `id-${url.split("/").pop()}`, specifics: { network_distance: distance } });
    }
    if (url.includes("/accounts/")) {
      return json({ id: url.split("/").pop(), provider: "linkedin", status: "running" });
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.spyOn(inngest, "send").mockImplementation(async (payload) => {
    events.push(...(payload as unknown as typeof events));
    return { ids: [] };
  });
});

afterEach(async () => {
  if (hasDatabase) {
    // The hourly job covers every user: leave nothing waiting for the next test.
    await prisma.outreachMessage.updateMany({
      where: { campaign: { userId: { in: createdUserIds } } },
      data: { sendQueuedAt: null, sendAfter: null, sendWaitReason: null },
    });
  }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  env.unipileApiKey = undefined;
  delete process.env.STRIPE_SECRET_KEY;
  delete process.env.STRIPE_PRICE_ID;
  delete process.env.STRIPE_WEBHOOK_SECRET;
});

afterAll(async () => {
  if (hasDatabase) {
    await prisma.invitationUsage.deleteMany({ where: { accountId: { startsWith: "acc_test_" } } });
    await deleteCreatedUsers();
  }
});

/** A user with a linked account and `count` messages. */
async function seed(count: number, options: { plan?: string; approved?: boolean; billing?: object } = {}) {
  const { plan = "growth", approved = true, billing = {} } = options;
  const user = await createUser("sending", { billing: { plan, ...billing } });
  accounts += 1;
  const accountId = `acc_test_${Date.now()}_${accounts}`;
  await prisma.integrationConnection.create({
    data: { userId: user.id, provider: "unipile", status: "connected", externalAccountId: accountId },
  });
  const campaign = await createCampaign(user.id, campaignInput("Sending"));
  const ids: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const slug = `${accountId}-${index}`;
    const body = `Message number ${index} for a test prospect.`;
    const prospect = await prisma.prospect.create({
      data: {
        userId: user.id,
        campaignId: campaign.id,
        provider: "unipile",
        externalId: slug,
        linkedinUrl: `https://www.linkedin.com/in/${slug}`,
        fullName: `Person ${index}`,
        firstName: "Person",
        lastName: String(index),
        discoveredAt: new Date(),
        matchReasons: [],
        isDemo: false,
        rawProfile: {},
        messages: {
          create: {
            campaignId: campaign.id,
            body,
            originalBody: body,
            status: approved ? "approved" : "draft",
            ...(approved
              ? { approvedAt: new Date(Date.now() - HOUR + index * 1000), approvedBodyHash: hashBody(body) }
              : {}),
          },
        },
      },
      include: { messages: true },
    });
    ids.push(prospect.messages[0].id);
  }
  return { user, accountId, ids };
}

const get = (id: string) => prisma.outreachMessage.findUniqueOrThrow({ where: { id } });
const setUsed = (accountId: string, count: number, data: object = {}, daysAgo = 0) => {
  const day = new Date(utcDateOnly().getTime() - daysAgo * DAY);
  return prisma.invitationUsage.upsert({
    where: { accountId_day: { accountId, day } },
    update: { count, ...data },
    create: { accountId, day, count, ...data },
  });
};
const usage = (accountId: string) =>
  prisma.invitationUsage.findUnique({ where: { accountId_day: { accountId, day: utcDateOnly() } } });

/** Runs the queued events as the background job does, without its waits. Returns each send's turn. */
async function runJobs() {
  const turns: number[] = [];
  const outcomes: string[] = [];
  for (const { data } of events.splice(0)) {
    for (const messageId of data.messageIds) {
      const input = { ...data, messageId };
      const turn = await prepareQueuedSend(input);
      if (turn) {
        turns.push(new Date(turn).getTime());
        outcomes.push((await runQueuedSend(input)).outcome);
      } else {
        outcomes.push("skipped");
      }
    }
  }
  return { turns, outcomes };
}

describe.skipIf(!hasDatabase)("connection request limits (PLN-8)", () => {
  it("counts a request, and at the daily limit keeps the message approved and waiting", async () => {
    const { user, accountId, ids } = await seed(2);
    await setUsed(accountId, 29);

    expect((await sendMessage(user.id, ids[0])).status).toBe("invitation_sent");
    const second = await sendMessage(user.id, ids[1]);

    expect(second).toMatchObject({ status: "approved", sendWaitReason: "daily_limit", sendStartedAt: null });
    expect(second.sendAfter).toEqual(new Date(utcDateOnly().getTime() + DAY));
    expect(sendState(second)).toBe("waiting");
    expect(invited).toHaveLength(1);
    expect(await countDraftQueue(user.id)).toBe(0);
    expect(await getInvitationUsage(user.id)).toMatchObject({
      day: { limit: 30, used: 30, remaining: 0 },
      week: { limit: 200, used: 30, remaining: 170 },
    });
  });

  it("uses the user's plan", async () => {
    const { user, accountId, ids } = await seed(1, { plan: "starter" });
    await setUsed(accountId, 15);
    expect((await sendMessage(user.id, ids[0])).sendWaitReason).toBe("daily_limit");
  });

  it("counts the last 7 days, and no more", async () => {
    const { user, accountId, ids } = await seed(1);
    for (let daysAgo = 1; daysAgo <= 7; daysAgo += 1) await setUsed(accountId, 30, {}, daysAgo);
    await setUsed(accountId, 20);
    expect(await sendMessage(user.id, ids[0])).toMatchObject({ status: "approved", sendWaitReason: "weekly_limit" });
    expect((await getInvitationUsage(user.id)).week.used).toBe(200);
  });

  it("still messages a connection at the limit, without counting it", async () => {
    const { user, accountId, ids } = await seed(1);
    await setUsed(accountId, 30);
    distance = "FIRST_DEGREE";
    expect((await sendMessage(user.id, ids[0])).status).toBe("sent");
    expect(chats).toHaveLength(1);
    expect((await usage(accountId))?.count).toBe(30);
  });

  it("lets exactly the free requests through when 20 are sent at once", async () => {
    const { user, accountId } = await seed(0);
    await setUsed(accountId, 25);
    const results = await Promise.all(
      Array.from({ length: 20 }, () => reserveInvitation(accountId, user.id, new Date())),
    );
    expect(results.filter((result) => "day" in result)).toHaveLength(5);
    expect((await usage(accountId))?.count).toBe(30);
  });

  it("sends a message once when it is sent twice at the same time", async () => {
    const { user, ids } = await seed(1);
    const results = await Promise.allSettled([sendMessage(user.id, ids[0]), sendMessage(user.id, ids[0])]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(invited).toHaveLength(1);
  });

  it("stops the account for 24 hours when LinkedIn refuses", async () => {
    const { user, accountId, ids } = await seed(2);
    answer = limitReached;
    const before = Date.now();
    const first = await sendMessage(user.id, ids[0]);
    expect(first).toMatchObject({ status: "approved", sendWaitReason: "linkedin_limit" });
    expect(first.sendAfter!.getTime() - before).toBeGreaterThanOrEqual(DAY);
    expect((await usage(accountId))?.count).toBe(0);

    let asked = 0;
    answer = () => {
      asked += 1;
      return json({ id: "invite" });
    };
    expect((await sendMessage(user.id, ids[1])).sendWaitReason).toBe("linkedin_limit");
    expect(asked).toBe(0);
  });

  it("waits as long as Unipile asks when its own limit is reached", async () => {
    const { user, ids } = await seed(1);
    answer = () => json({ title: "Too many" }, 429, { "Retry-After": "7200" });
    const before = Date.now();
    const message = await sendMessage(user.id, ids[0]);
    expect(message.sendWaitReason).toBe("linkedin_limit");
    expect(Math.round((message.sendAfter!.getTime() - before) / HOUR)).toBe(2);
  });

  it("keeps a timed-out request counted, and gives back a clearly refused one", async () => {
    const { user, accountId, ids } = await seed(2);
    answer = () => Promise.reject(new Error("The operation timed out."));
    await expect(sendMessage(user.id, ids[0])).rejects.toThrow("timed out");
    expect((await usage(accountId))?.count).toBe(1);
    expect(await get(ids[0])).toMatchObject({ status: "failed", sendStartedAt: null });

    answer = () => json({ type: "invalid_recipient" }, 422);
    await expect(sendMessage(user.id, ids[1])).rejects.toThrow("422");
    expect((await usage(accountId))?.count).toBe(1);
  });
});

describe.skipIf(!hasDatabase)("the waiting list (PLN-8)", () => {
  const waiting = { sendAfter: new Date(Date.now() - 1000), sendWaitReason: "daily_limit" };
  const setWaiting = (ids: string[], data: object = {}) =>
    prisma.outreachMessage.updateMany({ where: { id: { in: ids } }, data: { ...waiting, ...data } });

  it("sends waiting messages by itself, oldest approval first, up to the limit", async () => {
    const { accountId, ids } = await seed(4);
    await setUsed(accountId, 27);
    await setWaiting(ids);

    await resumeWaitingMessages();
    expect(events).toHaveLength(1);
    expect(events[0].data.messageIds).toEqual(ids.slice(0, 3));
    expect((await runJobs()).outcomes).toEqual(Array(3).fill("invitation_sent"));

    expect(invited).toEqual([0, 1, 2].map((n) => `Message number ${n} for a test prospect.`));
    const last = await get(ids[3]);
    expect(last).toMatchObject({ status: "approved", sendWaitReason: "daily_limit" });
    expect(last.sendAfter!.getTime()).toBeGreaterThan(Date.now());
  });

  it("leaves messages alone until their time", async () => {
    const { ids } = await seed(1);
    await setWaiting(ids, { sendAfter: new Date(Date.now() + HOUR) });
    await resumeWaitingMessages();
    expect(events).toHaveLength(0);
  });

  it("holds back today's requests for messages that are already waiting", async () => {
    const { user, accountId, ids } = await seed(3);
    await setUsed(accountId, 28);
    await setWaiting(ids.slice(0, 2));
    expect((await sendMessage(user.id, ids[2])).sendWaitReason).toBe("daily_limit");
    expect(invited).toHaveLength(0);
  });

  it("tries one request after a block and puts the rest back if it is refused", async () => {
    const { accountId, ids } = await seed(3);
    await setUsed(accountId, 0, {
      blockedUntil: new Date(Date.now() - 1000),
      refusedSince: new Date(Date.now() - DAY),
    });
    await setWaiting(ids, { sendWaitReason: "linkedin_limit" });
    let asked = 0;
    answer = () => {
      asked += 1;
      return limitReached();
    };

    await resumeWaitingMessages();
    await runJobs();

    expect(asked).toBe(1);
    expect(lookups).toBe(1);
    for (const id of ids) {
      expect(await get(id)).toMatchObject({ status: "approved", sendWaitReason: "linkedin_limit", sendQueuedAt: null });
    }
  });

  it("sends them all once LinkedIn accepts again", async () => {
    const { accountId, ids } = await seed(3);
    await setUsed(accountId, 0, {
      blockedUntil: new Date(Date.now() - 1000),
      refusedSince: new Date(Date.now() - DAY),
    });
    await setWaiting(ids, { sendWaitReason: "linkedin_limit" });
    await resumeWaitingMessages();
    await runJobs();
    expect(invited).toHaveLength(3);
    expect(await usage(accountId)).toMatchObject({ count: 3, blockedUntil: null, refusedSince: null });
  });

  it("gives up after 7 days of refusals", async () => {
    const { user, accountId, ids } = await seed(2);
    await setUsed(accountId, 0, {
      blockedUntil: new Date(Date.now() - 1000),
      refusedSince: new Date(Date.now() - 7 * DAY - HOUR),
    });
    await setWaiting(ids, { sendWaitReason: "linkedin_limit" });
    answer = limitReached;
    await resumeWaitingMessages();
    await runJobs();
    for (const id of ids) {
      const message = await get(id);
      expect(message).toMatchObject({ status: "approved", sendWaitReason: "gave_up", sendAfter: null });
      expect(sendState(message)).toBe("gave_up");
    }
    events = [];
    await resumeWaitingMessages();
    expect(events).toHaveLength(0);
    expect(await listReadyToSend(user.id)).toHaveLength(2);
    expect(await countDraftQueue(user.id)).toBe(2);
  });

  it("drops a message that is edited or rejected", async () => {
    const { user, ids } = await seed(2);
    await setWaiting(ids);
    await editMessage(user.id, ids[0], "A new text that is long enough.");
    await rejectMessage(user.id, ids[1]);
    await resumeWaitingMessages();
    expect(events).toHaveLength(0);
    expect(await get(ids[0])).toMatchObject({ sendAfter: null, sendWaitReason: null });
  });

  it("gives messages back when the user goes on hold", async () => {
    Object.assign(process.env, { STRIPE_SECRET_KEY: "sk_test", STRIPE_PRICE_ID: "price_1", STRIPE_WEBHOOK_SECRET: "whsec" });
    const { user, ids } = await seed(1, { billing: { freePeriodEndsAt: new Date(Date.now() - HOUR) } });
    await setWaiting(ids);
    await resumeWaitingMessages();

    // They pay: nothing goes out by itself.
    await prisma.userBilling.update({ where: { userId: user.id }, data: { subscriptionStatus: "active" } });
    await resumeWaitingMessages();
    expect(events).toHaveLength(0);
    expect(await get(ids[0])).toMatchObject({ status: "approved", sendWaitReason: null });
  });

  it("gives messages back when LinkedIn is disconnected or replaced", async () => {
    const first = await seed(1);
    await setWaiting(first.ids);
    await disconnectUnipile(first.user.id);
    expect(await get(first.ids[0])).toMatchObject({ status: "approved", sendWaitReason: null });

    const second = await seed(1);
    await setWaiting(second.ids);
    await attachAccount(second.user.id, `${second.accountId}_new`);
    expect((await get(second.ids[0])).sendWaitReason).toBeNull();
  });
});

describe.skipIf(!hasDatabase)("background bulk sends (PLN-9)", () => {
  it("approves 30 at once, then sends them at least 20 s apart", async () => {
    const { user, ids } = await seed(30, { approved: false });
    const started = Date.now();
    const result = await approveAndSendDrafts(user.id);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(result).toMatchObject({ queued: 30, waiting: 0, limitSkipped: 0, failed: [] });
    expect(invited).toHaveLength(0);
    expect(sendState(await get(ids[0]))).toBe("sending");

    const { turns } = await runJobs();
    expect(invited).toHaveLength(30);
    const gaps = turns.slice(1).map((turn, index) => turn - turns[index]);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(20_000);
    expect(Math.max(...gaps)).toBeLessThanOrEqual(60_000);
    expect(new Set(gaps).size).toBeGreaterThan(1);
  });

  it("reports and shows those past the limit as waiting, but still messages connections", async () => {
    const { user, accountId, ids } = await seed(4, { approved: false });
    await setUsed(accountId, 28);
    expect(await approveAndSendDrafts(user.id)).toMatchObject({ queued: 2, waiting: 2 });
    expect(sendState(await get(ids[3]))).toBe("waiting");

    distance = "FIRST_DEGREE";
    await runJobs();
    expect(chats).toHaveLength(4);
  });

  it("leaves the rest waiting when the limit is reached part-way", async () => {
    const { user, accountId, ids } = await seed(4, { approved: false });
    await setUsed(accountId, 28);
    await approveAndSendDrafts(user.id);
    await runJobs();
    expect(invited).toHaveLength(2);
    expect(await get(ids[2])).toMatchObject({ status: "approved", sendWaitReason: "daily_limit", sendQueuedAt: null });
    // A second bulk send doesn't touch what is waiting already.
    expect(await approveAndSendDrafts(user.id)).toMatchObject({ queued: 0, waiting: 0 });
  });

  it("doesn't send a message twice when a step is retried", async () => {
    const { user, ids } = await seed(1, { approved: false });
    await approveAndSendDrafts(user.id);
    const input = { ...events[0].data, messageId: ids[0] };
    await runQueuedSend(input);
    expect((await runQueuedSend(input)).outcome).toBe("skipped");
    expect(invited).toHaveLength(1);

    // The first try was cut off after it started: it may have gone out.
    const second = await seed(1);
    await queueSends(second.user.id, second.accountId, second.ids);
    await prisma.outreachMessage.update({
      where: { id: second.ids[0] },
      data: { sendQueuedAt: null, sendStartedAt: new Date() },
    });
    await runJobs();
    expect(invited).toHaveLength(1);
  });

  it("doesn't send a message that is edited, or edited and approved again elsewhere", async () => {
    const { user, ids } = await seed(1, { approved: false });
    await approveAndSendDrafts(user.id);
    await editMessage(user.id, ids[0], "A new text that is long enough.");
    expect((await runJobs()).outcomes).toEqual(["skipped"]);
    expect(invited).toHaveLength(0);
  });

  it("refuses an edit while the message is being sent", async () => {
    const { user, ids } = await seed(1);
    await prisma.outreachMessage.update({ where: { id: ids[0] }, data: { sendStartedAt: new Date() } });
    await expect(editMessage(user.id, ids[0], "A new text that is long enough.")).rejects.toThrow("being sent");
  });

  it("sends nothing for a user who goes on hold or disconnects meanwhile", async () => {
    const { user } = await seed(2, { approved: false });
    await approveAndSendDrafts(user.id);
    await prisma.integrationConnection.updateMany({
      where: { userId: user.id, provider: "unipile" },
      data: { status: "needs_reconnect" },
    });
    await runJobs();
    expect(invited).toHaveLength(0);
    // Not recorded as a simulated send either.
    const left = await listReadyToSend(user.id);
    expect(left.map((message) => [message.status, message.sendQueuedAt])).toEqual([
      ["approved", null],
      ["approved", null],
    ]);
  });

  it("keeps messages approved and says so when the queue can't be reached", async () => {
    const { user, accountId, ids } = await seed(2, { approved: false });
    await setUsed(accountId, 29);
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(inngest.send).mockRejectedValue(new Error("no connection"));
    expect(await approveAndSendDrafts(user.id)).toMatchObject({ queued: 0, waiting: 0, notQueued: 2 });
    for (const id of ids) {
      expect(await get(id)).toMatchObject({ status: "approved", sendQueuedAt: null, sendWaitReason: null });
    }
  });

  it("shows why a background send didn't go through", async () => {
    const { user, ids } = await seed(1);
    const body = "x".repeat(301);
    await prisma.outreachMessage.update({ where: { id: ids[0] }, data: { body, approvedBodyHash: hashBody(body) } });
    await approveAndSendDrafts(user.id);
    expect((await runJobs()).outcomes).toEqual(["error"]);
    const [message] = await listReadyToSend(user.id);
    expect(sendState(message)).toBeNull();
    expect(sendProblem(message)).toContain("300 characters");
  });

  it("returns sends that were lost", async () => {
    const { ids } = await seed(1);
    await prisma.outreachMessage.update({ where: { id: ids[0] }, data: { sendQueuedAt: new Date(Date.now() - 13 * HOUR) } });
    await resumeWaitingMessages();
    expect((await get(ids[0])).sendQueuedAt).toBeNull();
  });

  it("gives a send back after an hour without the background system, and sends it once", async () => {
    const { user, ids } = await seed(2, { approved: false });
    await approveAndSendDrafts(user.id);
    expect(await countDraftQueue(user.id)).toBe(0);
    const [late] = events.splice(0);

    // Inngest took the event but never ran the job.
    const queuedAt = new Date(Date.now() - 2 * HOUR);
    await prisma.outreachMessage.updateMany({ where: { id: { in: ids } }, data: { sendQueuedAt: queuedAt } });
    const [message] = await listReadyToSend(user.id);
    expect(sendState(message)).toBeNull();
    expect(sendProblem(message)).toContain("hasn't been sent");
    expect(await countDraftQueue(user.id)).toBe(2);

    // The user sends one from its card and the other with "Approve all".
    await sendMessage(user.id, ids[0]);
    expect(await approveAndSendDrafts(user.id)).toMatchObject({ queued: 1 });
    await runJobs();
    expect(invited).toHaveLength(2);

    // The first job runs after all: nothing goes out twice.
    events.push({ data: { ...late.data, queuedAt: queuedAt.toISOString() } });
    expect((await runJobs()).outcomes).toEqual(["skipped", "skipped"]);
    expect(invited).toHaveLength(2);
  });

  it("gives two batches of one account separate turns", async () => {
    const { accountId } = await seed(0);
    const turns = await Promise.all(Array.from({ length: 5 }, () => takeSendTurn(accountId)));
    const sorted = turns.map((turn) => turn.getTime()).sort((a, b) => a - b);
    for (let index = 1; index < sorted.length; index += 1) {
      expect(sorted[index] - sorted[index - 1]).toBeGreaterThanOrEqual(19_900);
    }
    expect(await checkInvitation(accountId, "nobody", null)).toBeNull();
  });
});
