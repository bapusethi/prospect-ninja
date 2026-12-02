import { prisma } from "../src/lib/db";
import { getRecentPostsForProspect } from "../src/modules/integrations/unipileActivity";
import { generateDraftForProspect } from "../src/modules/outreach/service";

/**
 * Fetches a prospect's recent LinkedIn posts through the user's linked Unipile
 * account, then regenerates their draft with the configured AI provider.
 * Usage: npx tsx scripts/try-unipile-posts.ts <userId> <prospectId> [--refresh]
 * --refresh clears the 7-day posts cache first. Regenerating replaces an
 * unedited draft; edited or approved drafts are left alone.
 */
async function main() {
  const [userId, prospectId] = process.argv.slice(2);
  if (!userId || !prospectId) {
    throw new Error("Usage: try-unipile-posts.ts <userId> <prospectId> [--refresh]");
  }
  if (process.argv.includes("--refresh")) {
    await prisma.prospect.updateMany({
      where: { id: prospectId, userId },
      data: { recentPostsFetchedAt: null },
    });
  }
  const prospect = await prisma.prospect.findFirstOrThrow({
    where: { id: prospectId, userId },
  });

  const activity = await getRecentPostsForProspect(userId, prospect);
  console.log(`Posts (${activity.fetchedLive ? "fetched from LinkedIn" : "cached or skipped"}):`);
  console.log(JSON.stringify(activity.posts, null, 2));

  const message = await generateDraftForProspect(userId, prospectId, {
    replaceExisting: true,
  });
  console.log("\nDraft:\n" + message.body);
  console.log("\nReason: " + message.personalizationReason);
  console.log("Evidence: " + JSON.stringify(message.personalizationEvidence, null, 2));
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
