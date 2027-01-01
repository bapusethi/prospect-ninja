/**
 * Tags a user's existing inbox conversations with AI: Interested and Needs
 * your reply (spec 012, CLS-7).
 *
 * Run: npm run classify:inbox -- <user email> [--thread <threadId>]... [--apply]
 *
 * Without --apply it only lists the threads it would tag and makes no AI call.
 * Only threads with a campaign are read, and threads that are up to date are
 * skipped, so running it again retries just the ones that failed. --thread
 * limits it to those threads (the last part of the /inbox/<threadId> URL).
 */
import { parseArgs } from "node:util";
import { prisma } from "../src/lib/db";
import { classifyPending } from "../src/modules/inbox/classification";

const USAGE = "Usage: npm run classify:inbox -- <user email> [--thread <threadId>]... [--apply]";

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
  const [email] = positionals;
  if (!email || positionals.length > 1) {
    throw new Error(USAGE);
  }
  const user = await prisma.user.findUnique({
    where: { email: email.toLowerCase() },
    select: { id: true },
  });
  if (!user) {
    throw new Error(`No app user with email ${email}.`);
  }

  const results = await classifyPending(user.id, { threadIds: values.thread, apply: values.apply });
  for (const { thread, error } of results) {
    const date = thread.lastAt.toISOString().slice(0, 10);
    console.log(`${thread.threadId}  ${thread.name}  ${date}${error ? `  FAILED: ${error}` : ""}`);
  }
  const failed = results.filter((result) => result.error).length;
  const count = (n: number) => `${n} thread${n === 1 ? "" : "s"}`;
  console.log(
    values.apply
      ? `Tagged ${count(results.length - failed)}${failed ? `, ${failed} failed. Run it again to retry.` : "."}`
      : `Dry run: would tag ${count(results.length)}, one AI call each. Add --apply to run.`,
  );
  if (failed) {
    process.exitCode = 1;
  }
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
