import {
  UnipileError,
  unipileClient,
  type UnipilePeopleSearchBody,
  type UnipileSearchParameterType,
  type UnipileSearchPerson,
} from "@/modules/integrations/unipileClient";
import type {
  ProspectProvider,
  ProspectSearchCriteria,
  ProviderProspectRecord,
} from "@/modules/discovery/types";
import { regionLocationIds } from "@/modules/discovery/regions";

/**
 * Prospect discovery through LinkedIn Classic people search, run on the
 * user's own linked LinkedIn account via Unipile.
 * Docs: https://developer.unipile.com/v2.0/docs/linkedin-search-users
 */

export const UNIPILE_DISCOVERY_PROVIDER = "unipile";

/** Each page is a LinkedIn search on the user's account, so keep runs small. */
export const MAX_PAGES_PER_RUN = 5;

/** Titles kept from the ICP; the AI prompt also caps at this many. */
const MAX_TITLE_TERMS = 12;

/**
 * Titles per LinkedIn search. Each title works on its own, but LinkedIn's OR
 * is unreliable: in live probes some pairs and every set of three or more
 * returned nobody. So each title is its own search, and runs rotate through
 * them.
 */
export const TITLE_GROUP_SIZE = 1;

function clean(values: string[]) {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

function quote(term: string) {
  return `"${term.replace(/"/g, "")}"`;
}

/** `"CEO" OR "Founder" NOT "Intern" NOT "Assistant"` */
export function titleExpression(titles: string[], exclusions: string[]): string | undefined {
  const include = clean(titles).slice(0, MAX_TITLE_TERMS).map(quote);
  const exclude = clean(exclusions).slice(0, MAX_TITLE_TERMS).map(quote);
  if (include.length === 0 && exclude.length === 0) {
    return undefined;
  }
  const parts: string[] = [];
  if (include.length > 0) {
    parts.push(include.length > 1 ? `(${include.join(" OR ")})` : include[0]);
  }
  for (const term of exclude) {
    parts.push(`NOT ${term}`);
  }
  return parts.join(" ");
}

/**
 * Drops titles another title already matches: a phrase is matched anywhere in
 * a job title, so "Talent Acquisition" covers "Talent Acquisition Partner".
 */
export function distinctTitles(titles: string[]): string[] {
  const list = clean(titles);
  const lower = list.map((title) => title.toLowerCase());
  const covers = (phrase: string, title: string) =>
    new RegExp(`(^|[^a-z0-9])${phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^a-z0-9])`).test(title);
  return list.filter((_, i) =>
    !lower.some((other, j) => j !== i && (other === lower[i] ? j < i : covers(other, lower[i]))),
  );
}

/** Title expressions for each search group, exclusions in every one. */
export function titleExpressions(titles: string[], exclusions: string[]): Array<string | undefined> {
  const list = distinctTitles(titles).slice(0, MAX_TITLE_TERMS);
  if (list.length === 0) {
    return [titleExpression([], exclusions)];
  }
  const groups: Array<string | undefined> = [];
  for (let i = 0; i < list.length; i += TITLE_GROUP_SIZE) {
    groups.push(titleExpression(list.slice(i, i + TITLE_GROUP_SIZE), exclusions));
  }
  return groups;
}

/**
 * Where discovery stands for each title search: the next one to page, and
 * each one's Unipile cursor, or done once it has no more pages.
 */
export type DiscoveryPosition = { next: number; cursors: Array<string | null | undefined> };

/** undefined = not started, string = next page, null = done. */
export function encodeCursor(position: DiscoveryPosition): string {
  return JSON.stringify({ v: 2, n: position.next, c: position.cursors.map((c) => (c === undefined ? 0 : c)) });
}

/** A cursor saved by another version, or for other titles, starts over. */
export function decodeCursor(value: string | undefined, searchCount: number): DiscoveryPosition {
  const fresh = (): DiscoveryPosition => ({ next: 0, cursors: Array.from({ length: searchCount }, () => undefined) });
  if (!value) {
    return fresh();
  }
  try {
    const parsed = JSON.parse(value) as { v?: unknown; n?: unknown; c?: unknown };
    if (parsed.v !== 2 || !Array.isArray(parsed.c) || parsed.c.length !== searchCount) {
      return fresh();
    }
    const next = typeof parsed.n === "number" && Number.isInteger(parsed.n) && parsed.n >= 0 && parsed.n < searchCount ? parsed.n : 0;
    const cursors = parsed.c.map((c) => (typeof c === "string" && c ? c : c === null ? null : undefined));
    return { next, cursors };
  } catch {
    return fresh();
  }
}

export type ParameterResolver = (
  type: UnipileSearchParameterType,
  text: string,
) => Promise<string | undefined>;

/** Resolves each name to its best-matching LinkedIn id, caching lookups. */
export function createParameterResolver(accountId: string): ParameterResolver {
  const cache = new Map<string, Promise<string | undefined>>();
  return (type, text) => {
    const key = `${type}:${text.toLowerCase()}`;
    let pending = cache.get(key);
    if (!pending) {
      pending = unipileClient
        .searchParameters(accountId, type, text, 1)
        .then((items) => items[0]?.id)
        .catch((error) => {
          // A missing filter widens the search; it should not fail the run.
          console.warn(`[discovery] could not resolve ${type} "${text}":`, error);
          return undefined;
        });
      cache.set(key, pending);
    }
    return pending;
  };
}

async function resolveAll(
  resolve: ParameterResolver,
  type: UnipileSearchParameterType,
  values: string[],
): Promise<string[]> {
  const ids = await Promise.all(
    clean(values).map(async (value) => {
      const id = await resolve(type, value);
      if (!id) {
        console.warn(`[discovery] no LinkedIn ${type} matches "${value}"; searching without it`);
      }
      return id;
    }),
  );
  return [...new Set(ids.filter((id): id is string => Boolean(id)))];
}

/**
 * Location ids: a known region ("Europe", "EMEA") maps straight to its ids,
 * since LinkedIn's lookup never finds regions; any other place is looked up.
 */
export async function resolveLocations(
  resolve: ParameterResolver,
  locations: string[],
): Promise<string[]> {
  const regionIds: string[] = [];
  const places: string[] = [];
  for (const location of clean(locations)) {
    const ids = regionLocationIds(location);
    if (ids) {
      regionIds.push(...ids);
    } else {
      places.push(location);
    }
  }
  const placeIds = await resolveAll(resolve, "LOCATION", places);
  return [...new Set([...regionIds, ...placeIds])];
}

/** Most LinkedIn searches one campaign rotates through. */
export const MAX_SEARCHES = 12;

/**
 * Builds the Classic people search bodies: one per keyword (and per title,
 * when an ICP still has titles), each with the location and industry
 * filters. Searches stay broad; the AI fit score picks the people. LinkedIn's
 * OR is unreliable, so keywords and titles are never ORed together.
 * Company size has no Classic filter; the AI fit score judges it.
 */
export async function buildSearchBodies(
  criteria: ProspectSearchCriteria,
  resolve: ParameterResolver,
): Promise<UnipilePeopleSearchBody[]> {
  const [location, industry] = await Promise.all([
    resolveLocations(resolve, criteria.locations),
    resolveAll(resolve, "INDUSTRY", criteria.industries),
  ]);
  const keywords: Array<string | undefined> = clean(criteria.keywords);
  if (keywords.length === 0) {
    keywords.push(undefined);
  }
  const titles = titleExpressions(criteria.jobTitles, criteria.exclusions);
  return keywords
    .flatMap((keyword) => titles.map((title) => ({ keyword, title })))
    .slice(0, MAX_SEARCHES)
    .map(({ keyword, title }) => ({
      ...(keyword ? { keywords: keyword } : {}),
      ...(title ? { advanced_keywords: { title } } : {}),
      ...(location.length > 0 ? { location } : {}),
      ...(industry.length > 0 ? { industry } : {}),
    }));
}

/** "https://www.linkedin.com/in/<slug>" from a public identifier or profile URL. */
export function canonicalProfileUrl(person: Pick<UnipileSearchPerson, "public_identifier" | "profile_url">): string | null {
  let slug = person.public_identifier?.trim();
  if (!slug && person.profile_url) {
    slug = person.profile_url.match(/linkedin\.com\/in\/([^/?#]+)/i)?.[1];
  }
  if (!slug) {
    return null;
  }
  try {
    slug = decodeURIComponent(slug);
  } catch {
    // keep as-is
  }
  // Vanity slugs are case-insensitive, so lowercase them for deduping. People
  // outside the user's network come back as a member id ("ACoAA..."), which is
  // case-sensitive and must keep its case to open.
  const path = /^ACo/.test(slug) ? slug : slug.toLowerCase();
  return `https://www.linkedin.com/in/${encodeURIComponent(path)}`;
}

/** "VP Sales at Acme | ex-Foo" → { title: "VP Sales", company: "Acme" }. */
export function splitHeadline(headline: string | undefined): { title: string; company: string } {
  const text = (headline ?? "").split(/\s[|•·]\s/)[0]?.trim() ?? "";
  const match = text.match(/^(.*?)\s+(?:at|@)\s+(.+)$/i);
  if (match) {
    return { title: match[1].trim(), company: match[2].trim() };
  }
  return { title: text, company: "" };
}

export function personToRecord(person: UnipileSearchPerson): ProviderProspectRecord | null {
  const profileUrl = canonicalProfileUrl(person);
  if (!person.id || !profileUrl) {
    return null;
  }
  const [firstName = "", ...rest] = (person.display_name ?? "").trim().split(/\s+/);
  const { title, company } = splitHeadline(person.headline);
  return {
    provider: UNIPILE_DISCOVERY_PROVIDER,
    providerProspectId: person.id,
    linkedinProviderId: person.id,
    firstName,
    lastName: rest.join(" "),
    headline: person.headline?.trim() ?? "",
    jobTitle: title,
    company,
    industry: person.industry?.trim() ?? "",
    location: person.location?.trim() ?? "",
    professionalSummary: "",
    profileUrl,
    isDemo: false,
    raw: person,
  };
}

export function createUnipileProspectProvider(
  accountId: string,
  resolverFactory: (accountId: string) => ParameterResolver = createParameterResolver,
): ProspectProvider {
  return {
    id: UNIPILE_DISCOVERY_PROVIDER,
    label: "LinkedIn search via Unipile",
    searchAccountId: accountId,

    async validateConnection() {
      try {
        const account = await unipileClient.getAccount(accountId);
        if (account.status && !/running|ok/i.test(account.status)) {
          return {
            ok: false,
            message: `Your LinkedIn connection is ${account.status}. Reconnect LinkedIn in Settings.`,
          };
        }
        return { ok: true, message: "LinkedIn account is connected." };
      } catch (error) {
        if (error instanceof UnipileError && (error.needsReconnect || error.status === 401 || error.status === 404)) {
          return {
            ok: false,
            message: "Your LinkedIn session expired. Reconnect LinkedIn in Settings, then discover again.",
          };
        }
        return {
          ok: false,
          message: `Could not reach Unipile: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
    },

    async searchProspects(criteria) {
      const limit = Math.max(criteria.limit, 0);
      if (limit === 0) {
        return { records: [], nextCursor: criteria.cursor };
      }
      const bodies = await buildSearchBodies(criteria, resolverFactory(accountId));
      const seen = new Set(criteria.excludeIds ?? []);
      const records: ProviderProspectRecord[] = [];

      // One page per title search in turn, so every title gets its share.
      const position = decodeCursor(criteria.cursor, bodies.length);
      const isDone = (i: number) => position.cursors[i] === null;
      const startedAt = Date.now();
      const maxPages = Math.min(criteria.maxPages ?? MAX_PAGES_PER_RUN, MAX_PAGES_PER_RUN);
      let pageRequests = 0;
      for (let page = 0; page < maxPages && records.length < limit; page++) {
        if (position.cursors.every((_, i) => isDone(i))) {
          break;
        }
        // Out of time: return what we have; the cursor resumes from here.
        if (page > 0 && criteria.deadline && Date.now() >= criteria.deadline) {
          console.warn(`[discovery] search stopped after ${page} pages at the time budget`);
          break;
        }
        let index = position.next;
        while (isDone(index)) {
          index = (index + 1) % bodies.length;
        }
        const body = bodies[index];
        const cursor = position.cursors[index] ?? undefined;
        let result;
        try {
          pageRequests += 1;
          result = await unipileClient.searchPeople(accountId, body, cursor);
        } catch (error) {
          // A stale saved cursor: start this title's search over once.
          if (cursor && error instanceof UnipileError && error.status === 400) {
            console.warn("[discovery] saved cursor rejected; restarting search", error.message);
            pageRequests += 1;
            result = await unipileClient.searchPeople(accountId, body);
          } else {
            throw error;
          }
        }
        for (const person of result.data) {
          const record = personToRecord(person);
          if (!record || seen.has(record.providerProspectId)) {
            continue;
          }
          seen.add(record.providerProspectId);
          records.push(record);
        }
        position.cursors[index] = result.next_cursor && result.data.length > 0 ? result.next_cursor : null;
        position.next = (index + 1) % bodies.length;
        console.info(
          `[discovery] search page ${page + 1}: ${result.data.length} people, ${records.length}/${limit} kept, ${Date.now() - startedAt}ms`,
        );
      }

      const exhausted = position.cursors.every((_, i) => isDone(i));
      return { records, nextCursor: exhausted ? undefined : encodeCursor(position), pageRequests };
    },

    async getProspectDetails() {
      return null;
    },
  };
}
