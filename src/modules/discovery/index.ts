import { demoProspectProvider } from "@/modules/discovery/demoProvider";
// RocketReach is kept in the codebase but no longer selected; discovery runs on Unipile.
import { rocketReachProspectProvider } from "@/modules/discovery/rocketreachProvider";
import { createUnipileProspectProvider } from "@/modules/discovery/unipileProvider";
import type { ProspectProvider } from "@/modules/discovery/types";
import { createCachedParameterResolver } from "@/modules/discovery/unipileUsage";
import { getLiveUnipileAccountId } from "@/modules/integrations/service";

/** LinkedIn search on the user's own linked account, or demo data when none is linked. */
export async function getProspectProvider(
  userId: string,
): Promise<ProspectProvider> {
  const accountId = await getLiveUnipileAccountId(userId);
  if (accountId) {
    return createUnipileProspectProvider(accountId, createCachedParameterResolver);
  }
  return demoProspectProvider;
}

export { createUnipileProspectProvider, demoProspectProvider, rocketReachProspectProvider };
export type { ProspectProvider } from "@/modules/discovery/types";
