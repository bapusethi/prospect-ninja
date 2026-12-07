/**
 * Live check of the Unipile key and DSN.
 * Run: npm run check:unipile
 *      npm run check:unipile -- --search acc_xxx "Head of Sales" "Sydney"
 *
 * Lists the workspace's connected accounts (counts and types only, never the
 * key or account details) and prints the Hosted Auth callback URL.
 * With --search, runs one LinkedIn Classic people search (one page) on the
 * given linked account and prints the mapped prospect records.
 */
import { env } from "../src/lib/env";
import { unipileClient } from "../src/modules/integrations/unipileClient";
import { createUnipileProspectProvider } from "../src/modules/discovery/unipileProvider";

async function search(accountId: string, title: string, location?: string) {
  const provider = createUnipileProspectProvider(accountId);
  const connection = await provider.validateConnection();
  console.log("Connection:", connection.message);
  const result = await provider.searchProspects({
    jobTitles: [title],
    industries: [],
    locations: location ? [location] : [],
    keywords: [],
    exclusions: [],
    limit: 5,
  });
  console.log(`${result.records.length} result(s); next cursor: ${result.nextCursor ?? "none"}`);
  for (const record of result.records.slice(0, 5)) {
    console.log(`- ${record.firstName} ${record.lastName} | ${record.jobTitle} | ${record.company} | ${record.location} | ${record.profileUrl}`);
  }
}

async function main() {
  if (!env.unipileApiKey) {
    throw new Error("Set UNIPILE_API_KEY in .env.local.");
  }
  const result = await unipileClient.listAccounts();
  const items = result.items ?? [];
  const byType = items.reduce<Record<string, number>>((acc, item) => {
    const type = item.provider ?? "unknown";
    acc[type] = (acc[type] ?? 0) + 1;
    return acc;
  }, {});
  console.log(`Unipile v2 OK. ${items.length} connected account(s):`, byType);
  console.log(
    `Hosted Auth callback: ${env.authUrl}/api/v1/integrations/unipile/callback`,
  );

  const at = process.argv.indexOf("--search");
  if (at !== -1) {
    const [accountId, title = "Head of Sales", location] = process.argv.slice(at + 1);
    if (!accountId?.startsWith("acc_")) {
      throw new Error('Usage: --search acc_xxx "Job title" ["Location"]');
    }
    await search(accountId, title, location);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
