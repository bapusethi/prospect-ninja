/**
 * Gives inbox threads that have no campaign the campaign you name (spec 009, ICT-4).
 *
 * Run: npm run tag:inbox -- <user email> <campaign id> [--thread <threadId>]... [--apply]
 *
 * Without --apply it only lists the threads it would tag. Threads that already
 * have a campaign are never changed. --thread limits it to those threads (the
 * last part of the /inbox/<threadId> URL). The campaign id is the last part of
 * the /targeting/<id> URL.
 */
import { parseArgs } from "node:util";
import { prisma } from "../src/lib/db";
import { fillMissingCampaigns } from "../src/modules/inbox/service";

const USAGE =
  "Usage: npm run tag:inbox -- <user email> <campaign id> [--thread <threadId>]... [--apply]";

function readArgs() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        thread: { type: "string", multiple: true, default: [] },
        apply: { type: "boolean", default: false },
      },
    });
  } catch (error) {
    throw new Error(`${error instanceof Error ? error.message : error}\n${USAGE}`);
  }
}

async function main() {
  const { positionals, values } = readArgs();
  const [email, campaignId] = positionals;
  if (!email || !campaignId || positionals.length > 2) {
    throw new Error(USAGE);
  }
  const user = await prisma.user.findUnique({
    where: { email: email.toLowerCase() },
    select: { id: true },
  });
  if (!user) {
    throw new Error(`No app user with email ${email}.`);
  }

  const { campaignName, threads } = await fillMissingCampaigns(user.id, campaignId, {
    threadIds: values.thread,
    apply: values.apply,
  });
  for (const thread of threads) {
    console.log(`${thread.threadId}  ${thread.name}  ${thread.lastAt.toISOString().slice(0, 10)}`);
  }
  const count = `${threads.length} thread${threads.length === 1 ? "" : "s"}`;
  console.log(
    values.apply
      ? `Tagged ${count} with "${campaignName}".`
      : `Dry run: would tag ${count} with "${campaignName}". Add --apply to save.`,
  );
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
