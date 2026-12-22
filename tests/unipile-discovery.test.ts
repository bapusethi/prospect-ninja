/** Unipile LinkedIn discovery. Offline: fetch is stubbed, no API key or database. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "@/lib/env";
import {
  canonicalProfileUrl,
  createUnipileProspectProvider,
  decodeCursor,
  encodeCursor,
  personToRecord,
  titleExpression,
} from "@/modules/discovery/unipileProvider";

function person(n: number, overrides: Record<string, unknown> = {}) {
  return {
    object: "PeopleSearchResult",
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

describe("search building", () => {
  it("builds the title filter with exclusions, deduplicated", () => {
    expect(titleExpression(["Head of Sales", " VP Sales ", "Head of Sales"], ["Recruiter"])).toBe(
      '("Head of Sales" OR "VP Sales") NOT "Recruiter"',
    );
    expect(titleExpression(["CEO"], [])).toBe('"CEO"');
    expect(titleExpression([], [])).toBeUndefined();
  });

  it("round-trips the paging cursor", () => {
    const position = { next: 1, cursors: ["x", null, undefined] };
    expect(decodeCursor(encodeCursor(position), 3)).toEqual(position);
  });
});

describe("mapping a search result", () => {
  it("maps a person to a prospect record", () => {
    const record = personToRecord(person(7) as never);

    expect(record).toMatchObject({
      provider: "unipile",
      providerProspectId: "ACoAA7",
      firstName: "Person7",
      lastName: "Middle Last7",
      jobTitle: "Head of Sales",
      company: "Company 7",
      profileUrl: "https://www.linkedin.com/in/person-7",
    });
  });

  it("skips a person without a profile URL", () => {
    expect(personToRecord(person(8, { public_identifier: undefined, profile_url: undefined }) as never)).toBeNull();
  });

  it("normalises profile URLs", () => {
    expect(canonicalProfileUrl({ profile_url: "https://www.linkedin.com/in/J%C3%B6rg-X/?trk=1" })).toBe(
      "https://www.linkedin.com/in/j%C3%B6rg-x",
    );
  });
});

describe("searching through the Unipile API", () => {
  const savedKey = env.unipileApiKey;
  beforeEach(() => {
    env.unipileApiKey = "test-key";
  });
  afterEach(() => {
    env.unipileApiKey = savedKey;
    vi.unstubAllGlobals();
  });

  it("looks up the location, then pages through results", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL) => {
        const url = String(input);
        calls.push(url);
        if (url.includes("/linkedin/search/parameters")) {
          return Response.json({ data: url.includes("type=LOCATION") ? [{ id: "104769905", name: "Sydney" }] : [] });
        }
        const pageNumber = calls.filter((c) => c.includes("/linkedin/search/people")).length;
        const from = (pageNumber - 1) * 6;
        return Response.json({
          data: Array.from({ length: 6 }, (_, i) => person(from + i)),
          next_cursor: `c${pageNumber}`,
        });
      }),
    );

    const provider = createUnipileProspectProvider("acc_123");
    const result = await provider.searchProspects({
      jobTitles: ["Head of Sales"],
      industries: [],
      locations: ["Sydney, Australia"],
      companySize: "11-50",
      keywords: [],
      exclusions: [],
      limit: 10,
    });

    expect(calls[0]).toContain("https://api.unipile.com/v2/acc_123/linkedin/search/parameters");
    expect(calls.filter((c) => c.includes("/linkedin/search/people")).length).toBeGreaterThanOrEqual(2);
    expect(result.records.length).toBeGreaterThanOrEqual(10);
    expect(result.records[0].provider).toBe("unipile");
  });
});
