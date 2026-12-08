import { prisma } from "@/lib/db";
import {
  isUnipileConfigured,
  unipileClient,
  UnipileError,
} from "@/modules/integrations/unipileClient";
import { UNIPILE_PROVIDER } from "@/modules/integrations/unipileAuth";

export type UnipileTestStep = { name: string; ok: boolean; detail: string };

export type UnipileTestResult = {
  ok: boolean;
  steps: UnipileTestStep[];
};

function describe(error: unknown): string {
  if (error instanceof UnipileError) {
    const reconnect = error.needsReconnect ? " (LinkedIn session needs reconnecting)" : "";
    return `${error.status ?? "no status"}: ${error.message}${reconnect}`;
  }
  return error instanceof Error ? error.message : String(error);
}

/**
 * Admin check of one IntegrationConnection row against Unipile. Read-only:
 * nothing is sent from the account and the row is not changed.
 *  1. The row is a Unipile row with an account id.
 *  2. Unipile knows the account and reports it as running (GET /accounts/{id}).
 *  3. The LinkedIn session answers a live request (a one-result search-parameter
 *     lookup), which goes through the account's proxy and LinkedIn login.
 */
export async function testUnipileConnection(connectionId: string): Promise<UnipileTestResult> {
  const steps: UnipileTestStep[] = [];
  const done = () => ({ ok: steps.every((step) => step.ok), steps });

  const row = await prisma.integrationConnection.findUnique({ where: { id: connectionId } });
  if (!row || row.provider !== UNIPILE_PROVIDER) {
    steps.push({ name: "Connection row", ok: false, detail: "Not a Unipile connection." });
    return done();
  }
  if (!isUnipileConfigured()) {
    steps.push({ name: "Configuration", ok: false, detail: "UNIPILE_API_KEY is not set on the server." });
    return done();
  }
  const accountId = row.externalAccountId;
  steps.push({
    name: "Connection row",
    ok: Boolean(accountId) && row.status === "connected",
    detail: `status=${row.status}, account=${accountId ?? "none"}`,
  });
  if (!accountId) {
    return done();
  }

  try {
    const account = await unipileClient.getAccount(accountId);
    const running = !account.status || /running|ok/i.test(account.status);
    const isLinkedIn = !account.provider || account.provider.toLowerCase() === "linkedin";
    steps.push({
      name: "Unipile account",
      ok: running && isLinkedIn,
      detail: `status=${account.status ?? "unknown"}, provider=${account.provider ?? "unknown"}, name=${account.name ?? "unknown"}`,
    });
  } catch (error) {
    steps.push({ name: "Unipile account", ok: false, detail: describe(error) });
    return done();
  }

  try {
    const results = await unipileClient.searchParameters(accountId, "LOCATION", "London", 1);
    steps.push({
      name: "LinkedIn session",
      ok: true,
      detail: `Live LinkedIn request succeeded (${results.length} result).`,
    });
  } catch (error) {
    steps.push({ name: "LinkedIn session", ok: false, detail: describe(error) });
  }

  return done();
}
