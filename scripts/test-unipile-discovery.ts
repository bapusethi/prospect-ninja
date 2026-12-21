/**
 * Offline tests for Unipile LinkedIn discovery and AI fit-output handling.
 * Stubs globalThis.fetch: no API key, database or LinkedIn searches needed.
 * Run: npm run test:unipile-discovery
 */
export {};

process.env.UNIPILE_API_KEY = "test-key";

type Call = { url: string; method: string; body?: unknown };
type Reply = { status: number; body: unknown };

const calls: Call[] = [];
let replies: Array<Reply | ((call: Call) => Reply)> = [];

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const call: Call = {
    url: String(input),
    method: init?.method ?? "GET",
    body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
  };
  calls.push(call);
  const next = replies.shift();
  if (!next) {
    throw new Error(`Unexpected fetch: ${call.method} ${call.url}`);
  }
  const reply = typeof next === "function" ? next(call) : next;
  return new Response(JSON.stringify(reply.body), { status: reply.status });
}) as typeof fetch;

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`FAIL: ${message}`);
  }
}

function person(n: number, overrides: Record<string, unknown> = {}) {
  return {
    object: "PeopleSearchResult" as const,
    id: `ACoAA${n}`,
    display_name: `Person${n} Middle Last${n}`,
    public_identifier: `Person-${n}`,
    profile_url: `https://www.linkedin.com/in/Person-${n}`,
    headline: `Head of Sales at Company ${n} | Speaker`,
    location: "Sydney, New South Wales, Australia",
    industry: "Software Development",
    network_distance: "SECOND_DEGREE",
    product: "classic",
    ...overrides,
  };
}

function page(from: number, count: number, nextCursor?: string): Reply {
  return {
    status: 200,
    body: {
      data: Array.from({ length: count }, (_, i) => person(from + i)),
      ...(nextCursor ? { next_cursor: nextCursor } : {}),
    },
  };
}

const criteria = {
  jobTitles: ["Head of Sales", " VP Sales ", "Head of Sales"],
  industries: ["SaaS", "Unknown industry"],
  locations: ["Sydney, Australia"],
  companySize: "11-50",
  keywords: ["software"],
  exclusions: ["Recruiter"],
  limit: 10,
};

async function main() {
  const {
    buildSearchBodies,
    decodeCursor,
    distinctTitles,
    encodeCursor,
    titleExpressions,
    canonicalProfileUrl,
    createUnipileProspectProvider,
    personToRecord,
    splitHeadline,
    titleExpression,
    MAX_PAGES_PER_RUN,
  } = await import("../src/modules/discovery/unipileProvider");
  const { normalizeFitOutput, chunk, mapWithConcurrency } = await import("../src/modules/ai/fit");

  // Title expression.
  assert(
    titleExpression(criteria.jobTitles, criteria.exclusions) ===
      '("Head of Sales" OR "VP Sales") NOT "Recruiter"',
    `title expression, got ${titleExpression(criteria.jobTitles, criteria.exclusions)}`,
  );
  assert(titleExpression(["CEO"], []) === '"CEO"', "single title is not wrapped");
  assert(titleExpression([], []) === undefined, "no titles → no filter");

  // Title searches: covered titles dropped, one title per search.
  assert(
    JSON.stringify(distinctTitles(["Talent Acquisition Partner", "Talent Acquisition", "CTO", "Director", "cto", "VP Engineering"])) ===
      '["Talent Acquisition","CTO","Director","VP Engineering"]',
    `covered titles dropped, got ${JSON.stringify(distinctTitles(["Talent Acquisition Partner", "Talent Acquisition", "CTO", "Director", "cto", "VP Engineering"]))}`,
  );
  assert(
    JSON.stringify(titleExpressions(["A", "B"], ["Intern"])) === JSON.stringify(['"A" NOT "Intern"', '"B" NOT "Intern"']),
    "one title per search, exclusions in each",
  );
  assert(JSON.stringify(titleExpressions([], [])) === "[null]", "no titles → one search without a title filter");
  const position = { next: 1, cursors: ["x", null, undefined] };
  assert(JSON.stringify(decodeCursor(encodeCursor(position), 3)) === JSON.stringify(position), "cursor round trip");
  assert(decodeCursor("WyJvbGQiXQ", 3).cursors.every((c) => c === undefined), "cursor from an older version starts over");
  assert(decodeCursor(encodeCursor(position), 2).next === 0, "cursor for other titles starts over");

  // Bodies: one per keyword (and title), each with location and industry ids.
  const resolved: Record<string, string> = {
    "LOCATION:sydney, australia": "104769905",
    "INDUSTRY:saas": "4",
  };
  const resolver = async (type: string, text: string) => resolved[`${type}:${text.toLowerCase()}`];
  const [body] = await buildSearchBodies(criteria, resolver);
  assert(JSON.stringify(body.location) === '["104769905"]', "location id");
  assert(JSON.stringify(body.industry) === '["4"]', "industry id, unresolved dropped");
  assert(body.keywords === "software", "keyword sent");
  assert(body.advanced_keywords?.title?.includes('NOT "Recruiter"'), "title filter set");
  const byKeyword = await buildSearchBodies(
    { ...criteria, jobTitles: [], exclusions: [], keywords: ["hiring", "React", "hiring"] },
    resolver,
  );
  assert(
    JSON.stringify(byKeyword) ===
      JSON.stringify([
        { keywords: "hiring", location: ["104769905"], industry: ["4"] },
        { keywords: "React", location: ["104769905"], industry: ["4"] },
      ]),
    `one search per keyword, no title filter, got ${JSON.stringify(byKeyword)}`,
  );
  const plain = await buildSearchBodies({ ...criteria, jobTitles: [], exclusions: [], keywords: [], industries: [] }, resolver);
  assert(JSON.stringify(plain) === '[{"location":["104769905"]}]', "no keywords or titles → one location search");

  // Targeting from the AI answer: no titles, keywords deduped and capped, size parsed.
  const { targetingFromOutput, TARGETING_SYSTEM_PROMPT, MAX_DERIVED_KEYWORDS } = await import("../src/modules/discovery/aiQuery");
  const targeting = targetingFromOutput({
    keywords: ["hiring", "Hiring ", "software engineering", "React", "TypeScript", "Node"],
    exclusions: [" Intern "],
    locations: ["Sydney, Australia"],
    industries: ["Software Development"],
    company_size: ["bad", "51 - 200"],
  });
  assert(targeting.jobTitles.length === 0, "no job titles derived");
  assert(
    JSON.stringify(targeting.keywords) === JSON.stringify(["hiring", "software engineering", "React", "TypeScript"]) &&
      targeting.keywords.length === MAX_DERIVED_KEYWORDS,
    `keywords deduped and capped, got ${JSON.stringify(targeting.keywords)}`,
  );
  assert(JSON.stringify(targeting.exclusions) === '["Intern"]', "exclusions trimmed");
  assert(targeting.companySizeMin === 51 && targeting.companySizeMax === 200, "size range parsed");
  assert(!/job_titles|Hiring Manager|Engineering Manager/.test(TARGETING_SYSTEM_PROMPT), "prompt derives no titles and has no role examples to copy");

  // Record mapping.
  const record = personToRecord(person(7));
  assert(record, "record mapped");
  assert(record.provider === "unipile" && record.providerProspectId === "ACoAA7", "ids");
  assert(record.linkedinProviderId === "ACoAA7", "provider id kept for sending");
  assert(record.firstName === "Person7" && record.lastName === "Middle Last7", "name split");
  assert(record.jobTitle === "Head of Sales" && record.company === "Company 7", "title/company from headline");
  assert(record.profileUrl === "https://www.linkedin.com/in/person-7", `canonical url, got ${record.profileUrl}`);
  assert(record.headline === "Head of Sales at Company 7 | Speaker", "headline kept");
  assert(personToRecord(person(8, { public_identifier: undefined, profile_url: undefined })) === null, "no url → skipped");
  assert(
    canonicalProfileUrl({ profile_url: "https://www.linkedin.com/in/J%C3%B6rg-X/?trk=1" }) ===
      "https://www.linkedin.com/in/j%C3%B6rg-x",
    "url from profile_url, decoded and re-encoded",
  );
  assert(
    canonicalProfileUrl({ public_identifier: "ACoAABl3ZAYB6lXk_h5PZK" }) === "https://www.linkedin.com/in/ACoAABl3ZAYB6lXk_h5PZK",
    "member id keeps its case",
  );
  assert(splitHeadline("Founder @ Acme").company === "Acme", "@ headline");
  assert(splitHeadline("Independent consultant").company === "", "headline without company");

  // Search: parameter lookups, then pages until the limit, cursor passed along.
  // Paging tests use one title search, without keyword or industry lookups.
  const base = { ...criteria, keywords: [], industries: [] };
  const single = { ...base, jobTitles: ["Head of Sales"] };
  const one = (cursor: string | null | undefined) => encodeCursor({ next: 0, cursors: [cursor] });
  const provider = createUnipileProspectProvider("acc_123");
  calls.length = 0;
  replies = [
    // One LOCATION lookup; industries are not looked up.
    (call) => ({
      status: 200,
      body: { data: call.url.includes("type=LOCATION&keywords=Sydney") ? [{ id: "104769905", name: "Sydney" }] : [] },
    }),
    page(0, 6, "c1"),
    page(6, 6, "c2"),
  ];
  const first = await provider.searchProspects({ ...single, excludeIds: ["ACoAA2"] });
  const lookups = calls.filter((c) => c.url.includes("/linkedin/search/parameters"));
  const searches = calls.filter((c) => c.url.includes("/linkedin/search/people"));
  assert(lookups.length === 1, `1 parameter lookup, got ${lookups.length}`);
  assert(JSON.stringify(searches[0].body) === '{"advanced_keywords":{"title":"\\"Head of Sales\\" NOT \\"Recruiter\\""},"location":["104769905"]}', `search body, got ${JSON.stringify(searches[0].body)}`);
  assert(lookups.every((c) => c.url.startsWith("https://api.unipile.com/v2/acc_123/linkedin/search/parameters?type=")), "lookup url");
  assert(searches.length === 2, `2 search pages, got ${searches.length}`);
  assert(searches[0].method === "POST" && !searches[0].url.includes("cursor="), "first page has no cursor");
  assert(searches[1].url.endsWith("/linkedin/search/people?cursor=c1"), "second page uses next_cursor");
  assert(JSON.stringify(searches[0].body) === JSON.stringify(searches[1].body), "same body on every page");
  assert(first.records.length === 11, `12 people minus 1 excluded, got ${first.records.length}`);
  assert(first.nextCursor === one("c2"), `returns the cursor for the next run, got ${first.nextCursor}`);

  // Resume from a saved cursor; the last page ends the search.
  calls.length = 0;
  replies = [
    { status: 200, body: { data: [{ id: "1", name: "Sydney" }] } },
    page(12, 3),
  ];
  const resumed = await provider.searchProspects({ ...single, cursor: first.nextCursor });
  assert(calls.at(-1)?.url.endsWith("?cursor=c2"), "resumes from saved cursor");
  assert(resumed.records.length === 3 && resumed.nextCursor === undefined, "exhausted search has no cursor");

  // Page cap protects the LinkedIn account.
  calls.length = 0;
  replies = [
    { status: 200, body: { data: [] } },
    ...Array.from({ length: MAX_PAGES_PER_RUN }, (_, i) => page(100 + i * 2, 2, `x${i + 1}`)),
  ];
  const capped = await provider.searchProspects({ ...single, limit: 1000 });
  assert(calls.filter((c) => c.url.includes("/search/people")).length === MAX_PAGES_PER_RUN, "page cap");
  assert(capped.nextCursor === one(`x${MAX_PAGES_PER_RUN}`), "capped run keeps the cursor");

  // A passed deadline stops after the first page and keeps the cursor to resume.
  calls.length = 0;
  replies = [
    { status: 200, body: { data: [] } },
    page(200, 2, "d1"),
    page(202, 2, "d2"),
  ];
  const late = await provider.searchProspects({ ...single, limit: 1000, deadline: Date.now() - 1 });
  assert(calls.filter((c) => c.url.includes("/search/people")).length === 1, "deadline: one page only");
  assert(late.records.length === 2 && late.nextCursor === one("d1"), "deadline keeps results and cursor");

  // An account limit ("Retry in 4 hours") fails at once, without spending more requests.
  const { UnipileError, retryAfterMs } = await import("../src/modules/integrations/unipileClient");
  calls.length = 0;
  replies = [
    { status: 200, body: { data: [] } },
    { status: 429, body: { status: 429, type: "api/too_many_requests", title: "We only allow 100 requests. Retry in 4 hours." } },
  ];
  let limited: unknown;
  try {
    await provider.searchProspects({ ...single, limit: 1000 });
  } catch (error) {
    limited = error;
  }
  assert(limited instanceof UnipileError && limited.isRateLimited, "account limit surfaces as a 429 UnipileError");
  assert(limited.retryAfterMs === 4 * 3_600_000, `retry after 4 hours, got ${limited.retryAfterMs}`);
  assert(calls.filter((c) => c.url.includes("/search/people")).length === 1, "no retries on an account limit");
  assert(retryAfterMs("30", "") === 30_000, "Retry-After header in seconds");
  assert(retryAfterMs(null, "Retry in 15 minutes.") === 900_000, "minutes from the title");
  assert(retryAfterMs(null, "slow down") === undefined, "no hint → undefined");

  // A rejected saved cursor restarts that search once.
  calls.length = 0;
  replies = [
    { status: 200, body: { data: [] } },
    { status: 400, body: { title: "Invalid cursor" } },
    page(0, 2),
  ];
  const restarted = await provider.searchProspects({ ...single, cursor: one("stale") });
  const restartSearches = calls.filter((c) => c.url.includes("/search/people"));
  assert(restartSearches.length === 2 && !restartSearches[1].url.includes("cursor="), "restart without cursor");
  assert(restarted.records.length === 2, "restart returns results");

  // Several titles: one page each in turn; a finished title is skipped.
  calls.length = 0;
  replies = [
    { status: 200, body: { data: [{ id: "104769905", name: "Sydney" }] } },
    page(200, 2, "a1"),
    page(202, 2),
    page(204, 2, "c1"),
    page(206, 2, "a2"),
  ];
  const rotated = await provider.searchProspects({ ...base, jobTitles: ["A", "B", "C"], exclusions: [], limit: 8 });
  const rotation = calls.filter((c) => c.url.includes("/search/people"));
  const titleOf = (c: Call) => (c.body as { advanced_keywords?: { title?: string } }).advanced_keywords?.title;
  assert(
    JSON.stringify(rotation.map(titleOf)) === JSON.stringify(['"A"', '"B"', '"C"', '"A"']),
    `titles searched in turn, got ${JSON.stringify(rotation.map(titleOf))}`,
  );
  assert(rotation[3].url.endsWith("?cursor=a1"), "each title keeps its own cursor");
  assert(rotated.records.length === 8, `records from every title, got ${rotated.records.length}`);
  assert(
    rotated.nextCursor === encodeCursor({ next: 1, cursors: ["a2", null, "c1"] }),
    `cursor remembers each title, got ${rotated.nextCursor}`,
  );
  calls.length = 0;
  replies = [{ status: 200, body: { data: [] } }, page(300, 2)];
  const next = await provider.searchProspects({ ...base, jobTitles: ["A", "B", "C"], exclusions: [], limit: 2, cursor: rotated.nextCursor });
  const nextSearch = calls.filter((c) => c.url.includes("/search/people"));
  assert(titleOf(nextSearch[0]) === '"C"' && nextSearch[0].url.endsWith("?cursor=c1"), "next run continues the rotation");
  assert(next.nextCursor === encodeCursor({ next: 0, cursors: ["a2", null, null] }), "finished titles stay done");

  // Connection checks.
  replies = [{ status: 200, body: { id: "acc_123", status: "running" } }];
  assert((await provider.validateConnection()).ok, "running account is ok");
  replies = [{ status: 401, body: { detail: "disconnected" } }];
  const expired = await provider.validateConnection();
  assert(!expired.ok && expired.message.includes("Reconnect LinkedIn"), "expired session message");

  // AI output normalisation.
  const candidates = [{ key: "a", name: "A" }, { key: "b", name: "B" }, { key: "c", name: "C" }];
  const normalized = normalizeFitOutput(
    {
      results: [
        { key: "a", score: 150, reasons: ["  strong  ", "", "x", "y", "z"] },
        { key: "a", score: 1, reasons: [] },
        { key: "zzz", score: 90, reasons: [] },
        { key: "b", score: -3, reasons: [] },
      ],
    },
    candidates,
  );
  assert(normalized.results.length === 2, "unknown and duplicate keys ignored");
  assert(normalized.results[0].score === 100 && normalized.results[1].score === 1, "scores clamped to 1-100");
  assert(normalized.results[0].reasons.join("|") === "strong|x|y", "reasons trimmed and capped at 3");
  assert(JSON.stringify(normalized.missingKeys) === '["c"]', "missing key reported");
  assert(chunk([1, 2, 3, 4, 5], 2).length === 3, "chunk");

  let inFlight = 0;
  let maxInFlight = 0;
  const order = await mapWithConcurrency([30, 10, 20, 5], 2, async (ms, i) => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, ms));
    inFlight -= 1;
    return i;
  });
  assert(order.join(",") === "0,1,2,3" && maxInFlight === 2, "concurrency limit and order");

  console.log("Unipile discovery tests passed.");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
