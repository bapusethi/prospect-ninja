/**
 * Live check of one campaign's discovery search: what Discover sends to
 * Unipile and what comes back. Runs the first page of each title-group search
 * on the campaign owner's linked account; no AI calls, nothing is saved.
 * Run: npm run check:campaign-search -- <campaignId>
 *      npm run check:campaign-search -- <campaignId> --probe
 *      npm run check:campaign-search -- <campaignId> --title '"A" OR "B"' ['"C" OR "D"' ...]
 *
 * --probe also searches each title on its own, plus a few combinations (about
 * 10 more searches), and prints how many people each returns, to find which
 * titles LinkedIn rejects. --title instead searches each given title
 * expression with the campaign's locations, skipping the campaign's own searches.
 */
import { prisma } from "../src/lib/db";
import { utcDateOnly } from "../src/lib/dates";
import { parseIcp } from "../src/modules/campaigns/schema";
import { criteriaFromIcp } from "../src/modules/discovery/types";
import { buildSearchBodies, distinctTitles, personToRecord, titleExpression } from "../src/modules/discovery/unipileProvider";
import type { UnipilePeopleSearchBody } from "../src/modules/integrations/unipileClient";
import { unipileClient } from "../src/modules/integrations/unipileClient";
import { getLiveUnipileAccountId } from "../src/modules/integrations/service";

async function main() {
  const campaignId = process.argv[2];
  if (!campaignId) {
    throw new Error("Usage: npm run check:campaign-search -- <campaignId>");
  }
  const campaign = await prisma.campaign.findUnique({ where: { id: campaignId } });
  if (!campaign) {
    throw new Error(`No campaign ${campaignId} in this database. Is .env.local pointing at the right DATABASE_URL?`);
  }
  const icp = parseIcp(campaign.icp);
  console.log(`Campaign: ${campaign.name} (active: ${campaign.isActive}, min score: ${campaign.minMatchScore}, daily limit: ${campaign.dailyDiscoverLimit})`);
  console.log("Keywords:", icp.keywords, "| Titles:", icp.jobTitles, "| Exclusions:", icp.exclusions);
  console.log("Locations:", icp.locations, "| Industries:", icp.industries);
  console.log("Saved cursor:", campaign.discoveryCursor ?? "none");

  // What happened on earlier runs.
  const runs = await prisma.discoveryRun.findMany({
    where: { campaignId },
    orderBy: { createdAt: "desc" },
    take: 5,
  });
  console.log(`\nDiscovery runs (latest ${runs.length}; today is ${utcDateOnly().toISOString().slice(0, 10)} UTC):`);
  for (const run of runs) {
    console.log(`- ${run.runDate.toISOString().slice(0, 10)} ${run.status} added=${run.discoveredCount}${run.errorMessage ? ` error="${run.errorMessage}"` : ""}`);
  }
  const batches = await prisma.aiScoringBatch.findMany({
    where: { campaignId },
    orderBy: { createdAt: "desc" },
    take: 5,
  });
  console.log(`AI scoring batches (latest ${batches.length}):`);
  for (const batch of batches) {
    console.log(`- ${batch.createdAt.toISOString()} ${batch.aiProvider}/${batch.aiModel} ${batch.status} candidates=${batch.candidateCount}${batch.error ? ` error="${batch.error}"` : ""}`);
  }
  const evaluations = await prisma.prospectEvaluation.groupBy({
    by: ["decision"],
    where: { campaignId },
    _count: true,
  });
  console.log("Evaluations by decision:", Object.fromEntries(evaluations.map((e) => [e.decision, e._count])));

  // The search Discover would run now.
  const accountId = await getLiveUnipileAccountId(campaign.userId);
  if (!accountId) {
    console.log("\nNo live Unipile LinkedIn connection for this campaign's owner: Discover uses demo data.");
    return;
  }
  console.log(`\nLinkedIn account: ${accountId}`);
  const resolve = async (type: "LOCATION" | "INDUSTRY" | "COMPANY" | "JOB_TITLE", text: string) => {
    const items = await unipileClient.searchParameters(accountId, type, text, 3);
    console.log(`${type} "${text}" →`, items.length ? items.map((i) => `${i.name} (${i.id})`).join("; ") : "no match (filter dropped)");
    return items[0]?.id;
  };
  const bodies = await buildSearchBodies(criteriaFromIcp(icp, 10), resolve);

  const at = process.argv.indexOf("--title");
  if (at !== -1) {
    const expressions = process.argv.slice(at + 1).filter((arg) => !arg.startsWith("--"));
    console.log("\nCustom title expressions (people on the first page; whether there is a next page):");
    for (const title of expressions) {
      const body: UnipilePeopleSearchBody = { advanced_keywords: { title }, ...(bodies[0]?.location ? { location: bodies[0].location } : {}) };
      try {
        const page = await unipileClient.searchPeople(accountId, body);
        console.log(`\n${title}\n→ ${page.data.length}${page.total_count !== undefined ? ` (total ${page.total_count})` : ""}, next page: ${page.next_cursor ? "yes" : "no"}`);
        for (const person of page.data.slice(0, 3)) {
          const record = personToRecord(person);
          console.log(record ? `  - ${record.firstName} ${record.lastName} | ${record.headline}` : `  - skipped: ${person.display_name ?? person.id}`);
        }
      } catch (error) {
        console.log(`\n${title}\n→ error ${error instanceof Error ? error.message : String(error)}`);
      }
      // Space out LinkedIn calls, as Unipile advises.
      await new Promise((resolve) => setTimeout(resolve, 1500 + Math.random() * 1500));
    }
    return;
  }
  console.log(`\n${bodies.length} search(es), one per keyword or title:`);
  for (const [i, body] of bodies.entries()) {
    const page = await unipileClient.searchPeople(accountId, body);
    console.log(`\nSearch ${i + 1}: ${JSON.stringify(body)}`);
    console.log(`First page: ${page.data.length}${page.total_count !== undefined ? ` (total ${page.total_count})` : ""}; next cursor: ${page.next_cursor ? "yes" : "none"}`);
    for (const person of page.data.slice(0, 5)) {
      const record = personToRecord(person);
      console.log(record ? `- ${record.firstName} ${record.lastName} | ${record.headline} | ${record.location}` : `- skipped (no profile URL): ${person.display_name ?? person.id}`);
    }
    // Space out LinkedIn calls, as Unipile advises.
    await new Promise((resolve) => setTimeout(resolve, 1500 + Math.random() * 1500));
  }

  if (process.argv.includes("--probe")) {
    await probe(accountId, icp.jobTitles, bodies[0]?.location);
  }
}

async function probe(accountId: string, titles: string[], location: string[] | undefined) {
  const withLocation = (title: string | undefined): UnipilePeopleSearchBody => ({
    ...(title ? { advanced_keywords: { title } } : {}),
    ...(location?.length ? { location } : {}),
  });
  const distinct = distinctTitles(titles);
  const variants: Array<[string, UnipilePeopleSearchBody]> = [
    ...distinct.map((title): [string, UnipilePeopleSearchBody] => [`"${title}" alone`, withLocation(`"${title}"`)]),
    ...distinct
      .filter((title) => /^[A-Z]{2,4}$/.test(title))
      .map((title): [string, UnipilePeopleSearchBody] => [`${title} unquoted`, withLocation(title)]),
    ["Three titles (first three)", withLocation(titleExpression(distinct.slice(0, 3), []))],
    ["All titles except CTO", withLocation(titleExpression(distinct.filter((title) => title.toUpperCase() !== "CTO"), []))],
  ];
  console.log("\nProbe (people on the first page; whether there is a next page):");
  for (const [label, body] of variants) {
    try {
      const page = await unipileClient.searchPeople(accountId, body);
      console.log(`- ${label}: ${page.data.length}${page.total_count !== undefined ? ` (total ${page.total_count})` : ""}, next page: ${page.next_cursor ? "yes" : "no"}`);
    } catch (error) {
      console.log(`- ${label}: error ${error instanceof Error ? error.message : String(error)}`);
    }
    // Space out LinkedIn calls, as Unipile advises.
    await new Promise((resolve) => setTimeout(resolve, 1500 + Math.random() * 1500));
  }
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
