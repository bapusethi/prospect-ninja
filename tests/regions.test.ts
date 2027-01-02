/** Region targeting: region names map to LinkedIn location ids without a lookup. Offline. */
import { describe, expect, it, vi } from "vitest";
import { REGION_NAMES, regionLocationIds, regionName } from "@/modules/discovery/regions";
import { buildSearchBodies, resolveLocations } from "@/modules/discovery/unipileProvider";
import { TARGETING_SYSTEM_PROMPT, targetingFromOutput } from "@/modules/discovery/aiQuery";

const EUROPE = "100506914";
const AFRICA = "103537801";
const UAE = "104305776";
const GERMANY = "101282230";

function fakeResolver(ids: Record<string, string>) {
  return vi.fn(async (_type: string, text: string) => ids[text.toLowerCase()]);
}

describe("region table", () => {
  it("maps names and aliases, any case, to ids", () => {
    expect(regionLocationIds("Europe")).toEqual([EUROPE]);
    expect(regionLocationIds("  europe ")).toEqual([EUROPE]);
    expect(regionName("Latin America")).toBe("LATAM");
    expect(regionName("asia pacific")).toBe("APAC");
    expect(regionName("Oceania")).toBe("ANZ");
    expect(regionLocationIds("Germany")).toBeUndefined();
    expect(regionLocationIds("Scandinavia")).toHaveLength(3);
  });

  it("builds EMEA from Europe, the Middle East and Africa", () => {
    const emea = regionLocationIds("EMEA")!;
    expect(emea).toContain(EUROPE);
    expect(emea).toContain(AFRICA);
    expect(emea).toContain(UAE);
    expect(new Set(emea).size).toBe(emea.length);
  });

  it("gives every region ids that are LinkedIn numbers", () => {
    for (const name of REGION_NAMES) {
      const ids = regionLocationIds(name)!;
      expect(ids.length).toBeGreaterThan(0);
      ids.forEach((id) => expect(id).toMatch(/^\d{6,}$/));
    }
  });
});

describe("resolving locations", () => {
  it("sends region ids without a lookup and looks up other places", async () => {
    const resolve = fakeResolver({ "berlin, germany": "106967730" });
    const ids = await resolveLocations(resolve, ["Europe", "Berlin, Germany", "europe"]);
    expect(ids).toEqual([EUROPE, "106967730"]);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(resolve).toHaveBeenCalledWith("LOCATION", "Berlin, Germany");
  });

  it("warns when a place has no LinkedIn match", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const ids = await resolveLocations(fakeResolver({}), ["Atlantis"]);
    expect(ids).toEqual([]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"Atlantis"'));
    warn.mockRestore();
  });

  it("puts region ids in every search body", async () => {
    const bodies = await buildSearchBodies(
      { jobTitles: [], industries: [], locations: ["DACH"], keywords: ["startup", "B2B"], exclusions: [], limit: 10 },
      fakeResolver({}),
    );
    expect(bodies).toHaveLength(2);
    for (const body of bodies) {
      expect(body.location).toEqual([GERMANY, "103883259", "106693272"]);
    }
  });
});

describe("targeting from the AI answer", () => {
  it("stores regions first, by canonical name, then cities and countries", () => {
    const targeting = targetingFromOutput({
      keywords: ["startup"],
      exclusions: [],
      regions: ["Europe", "APAC"],
      locations: ["London, United Kingdom", "Latin America", "europe"],
      industries: [],
      company_size: ["1-20"],
    });
    expect(targeting.locations).toEqual(["Europe", "APAC", "London, United Kingdom", "LATAM"]);
    expect(targeting.companySizeMin).toBe(1);
    expect(targeting.companySizeMax).toBe(20);
  });

  it("accepts an answer without regions", () => {
    const targeting = targetingFromOutput({
      keywords: [],
      exclusions: [],
      locations: ["Germany"],
      industries: [],
      company_size: [],
    });
    expect(targeting.locations).toEqual(["Germany"]);
  });

  it("lists every region in the prompt", () => {
    for (const name of REGION_NAMES) {
      expect(TARGETING_SYSTEM_PROMPT).toContain(name);
    }
  });
});
