/** Spec 009, ICT-6: inbox SQL query counts don't grow with the number of threads. */
import { PrismaClient } from "@prisma/client";
import { afterAll, expect, it, vi } from "vitest";
import { createUser, deleteCreatedUsers, hasDatabase } from "./support/db";

const sql = vi.hoisted(() => ({ queries: [] as string[] }));

// The app's client, but reporting every SQL statement it runs.
vi.mock("@/lib/db", async () => {
  const { PrismaClient: Client } = await vi.importActual<{ PrismaClient: typeof PrismaClient }>("@prisma/client");
  const prisma = new Client({ log: [{ emit: "event", level: "query" }] });
  prisma.$on("query", (event) => {
    sql.queries.push(event.query);
  });
  return { prisma };
});

const { prisma } = await import("@/lib/db");
const { fillMissingCampaigns, getInboxThread, listInbox, threadIdFor } = await import("@/modules/inbox/service");
const accountId = `acc-queries-${Date.now()}`;

afterAll(async () => {
  if (hasDatabase) {
    await prisma.webhookEvent.deleteMany({ where: { externalAccountId: accountId } });
  }
  await deleteCreatedUsers();
});

async function countQueries(run: () => Promise<unknown>) {
  sql.queries.length = 0;
  await run();
  return sql.queries.length;
}

/** Adds members n = from..to-1: matched by id, matched by URL, tagged or without a campaign. */
async function seed(userId: string, from: number, to: number) {
  for (let n = from; n < to; n++) {
    const campaign = await prisma.campaign.create({ data: { userId, name: `C${n}`, icp: {} } });
    const memberId = `m${n}`;
    const url = `https://www.linkedin.com/in/member-${n}`;
    if (n % 4 < 2) {
      await prisma.prospect.create({
        data: {
          userId,
          campaignId: campaign.id,
          provider: "test",
          externalId: memberId,
          linkedinUrl: url,
          linkedinProviderId: n % 4 === 0 ? memberId : null,
          fullName: memberId,
          isDemo: false,
          matchReasons: [],
          rawProfile: {},
          messages: { create: { campaignId: campaign.id, status: "sent", body: "Hi", sentAt: new Date() } },
        },
      });
    } else if (n % 4 === 2) {
      await prisma.inboxThreadCampaign.create({
        data: { userId, linkedinProviderId: memberId, campaignId: campaign.id },
      });
    }
    await prisma.inboxThreadClassification.create({
      data: { userId, linkedinProviderId: memberId, interested: true, needsReply: true, classifiedMessageId: `in-${n}` },
    });
    const event = { provider: "unipile", externalAccountId: accountId, verified: true, rawBody: "", headers: {} };
    const person = { id: memberId, display_name: memberId, profile_url: url };
    const message = { chat_id: `chat-${n}`, text: "Hello" };
    await prisma.webhookEvent.createMany({
      data: [
        { ...event, event: "message.new", payload: { payload: { ...message, id: `in-${n}`, is_sender: false, sender: person } } },
        { ...event, event: "message.new", payload: { payload: { ...message, id: `out-${n}`, is_sender: true } } },
        { ...event, event: "relation.new", payload: { payload: { user: person } } },
      ],
    });
  }
}

it.skipIf(!hasDatabase)("runs the same number of queries for 4 threads and 60", async () => {
  const user = await createUser("inbox-queries");
  await prisma.integrationConnection.create({
    data: { userId: user.id, provider: "unipile", status: "connected", externalAccountId: accountId },
  });
  await seed(user.id, 0, 4);
  const target = (await prisma.campaign.findFirstOrThrow({ where: { userId: user.id } })).id;
  const measure = async () => ({
    list: await countQueries(() => listInbox(user.id)),
    filtered: await countQueries(() => listInbox(user.id, undefined, [target, "none"])),
    thread: await countQueries(() => getInboxThread(user.id, threadIdFor("m0"))),
    dryRun: await countQueries(() => fillMissingCampaigns(user.id, target)),
  });

  const few = await measure();
  await seed(user.id, 4, 60);
  const many = await measure();

  expect((await listInbox(user.id)).threads).toHaveLength(60);
  expect(few.list).toBeGreaterThan(0);
  expect(many).toEqual(few);
  console.info("inbox SQL queries", many);
});
