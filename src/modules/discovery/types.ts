import { companySizeRange, type Icp } from "@/modules/campaigns/schema";

export type ProspectSearchCriteria = {
  jobTitles: string[];
  industries: string[];
  locations: string[];
  companySize?: string;
  /** Exact employee range ("1-50", "501+"), used when companySize is not set. */
  companySizeRange?: string;
  keywords: string[];
  exclusions: string[];
  limit: number;
  cursor?: string;
  /** Provider ids this user already has; paid providers skip them. */
  excludeIds?: string[];
  /**
   * Epoch ms after which no new result page is requested; the search returns
   * what it has, with a cursor to resume. Keeps one discovery step inside the
   * request timeout when the provider is slow.
   */
  deadline?: number;
  /** Most result pages this search may request (the account's search budget). */
  maxPages?: number;
};

export type ProviderProspectRecord = {
  provider: string;
  providerProspectId: string;
  firstName: string;
  lastName: string;
  jobTitle: string;
  company: string;
  industry: string;
  location: string;
  companySize?: string;
  professionalSummary: string;
  profileUrl: string;
  isDemo: boolean;
  /** The LinkedIn headline, when the provider returns one. */
  headline?: string;
  /** LinkedIn provider user id (Unipile), saved so sending can skip a profile lookup. */
  linkedinProviderId?: string;
  /** The provider's raw result, kept on the prospect and its evaluation. */
  raw?: unknown;
  /**
   * LinkedIn posts from the last 90 days, read before AI scoring. Set (even
   * to []) only when the check succeeded; undefined means not checked.
   */
  recentPosts?: Array<{ date: string; text: string; isRepost: boolean; url?: string }>;
  /** ISO time `recentPosts` was read. */
  recentPostsFetchedAt?: string;
};

export type ProspectMatch = {
  score: number;
  reasons: string[];
};

export interface ProspectProvider {
  id: string;
  label: string;
  /**
   * The LinkedIn account searches spend from. When set, discovery keeps this
   * provider's searches under the account's daily search budget.
   */
  searchAccountId?: string;
  validateConnection(): Promise<{ ok: boolean; message: string }>;
  searchProspects(criteria: ProspectSearchCriteria): Promise<{
    records: ProviderProspectRecord[];
    nextCursor?: string;
    /** Result-page requests made (budgeted providers). */
    pageRequests?: number;
  }>;
  getProspectDetails(id: string): Promise<ProviderProspectRecord | null>;
}

export function criteriaFromIcp(
  icp: Icp,
  limit: number,
  cursor?: string,
): ProspectSearchCriteria {
  return {
    jobTitles: icp.jobTitles,
    industries: icp.industries,
    locations: icp.locations,
    companySize: icp.companySize,
    companySizeRange: companySizeRange(icp),
    keywords: icp.keywords,
    exclusions: icp.exclusions,
    limit,
    cursor,
  };
}
