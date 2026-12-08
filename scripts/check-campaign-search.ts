/**
 * Live check of one campaign's discovery search: what Discover sends to
 * Unipile and what comes back. Runs one LinkedIn search page on the campaign
 * owner's linked account; no AI calls, nothing is saved.
 * Run: npm run check:campaign-search -- <campaignId>
 */
import { prisma } from "../src/lib/db";
import { utcDateOnly } from "../src/lib/dates";
import { parseIcp } from "../src/modules/campaigns/schema";
import { criteriaFromIcp } from "../src/modules/discovery/types";
import { buildSearchBody, personToRecord } from "../src/modules/discovery/unipileProvider";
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
  console.log("Titles:", icp.jobTitles, "| Exclusions:", icp.exclusions, "| Locations:", icp.locations);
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
  const body = await buildSearchBody(criteriaFromIcp(icp, 10), resolve);
  console.log("Search body:", JSON.stringify(body));

  const page = await unipileClient.searchPeople(accountId, body);
  console.log(`\nLinkedIn total: ${page.total_count ?? "not given"}; this page: ${page.data.length}; next cursor: ${page.next_cursor ? "yes" : "none"}`);
  for (const person of page.data) {
    const record = personToRecord(person);
    console.log(record ? `- ${record.firstName} ${record.lastName} | ${record.headline} | ${record.location}` : `- skipped (no profile URL): ${person.display_name ?? person.id}`);
  }
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
