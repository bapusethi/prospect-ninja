import OpenAI from "openai";
import { z } from "zod";
import { env } from "@/lib/env";
import { REGION_NAMES, regionName } from "@/modules/discovery/regions";

/** One employee-count range: "1-50" or "501+". */
const SIZE_RANGE = /^(\d+)(?:-(\d+)|\+)$/;

/** Each keyword is its own LinkedIn search (see unipileProvider), so keep few. */
export const MAX_DERIVED_KEYWORDS = 4;

const TARGETING_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["keywords", "exclusions", "regions", "locations", "industries", "company_size"],
  properties: {
    keywords: {
      type: "array",
      items: { type: "string" },
      description: "1 to 4 short keyword searches, one to three words each, most useful first.",
    },
    exclusions: {
      type: "array",
      items: { type: "string" },
      description: "Words or phrases that rule a person out, only when the description asks for it.",
    },
    regions: {
      type: "array",
      items: { type: "string", enum: REGION_NAMES },
      description: "Regions from this list that the description names.",
    },
    locations: {
      type: "array",
      items: { type: "string" },
      description: 'Cities and countries as "City, Country" or "Country" (e.g. "Sydney, Australia", "Germany").',
    },
    industries: {
      type: "array",
      items: { type: "string" },
      description: 'LinkedIn industry names of the companies the people work at (e.g. "Software Development").',
    },
    company_size: {
      type: "array",
      items: { type: "string" },
      description:
        'One employee-count range as "min-max" or "min+" (e.g. "1-50", "201-500", "1000+"). Empty if no size is given.',
    },
  },
};

export const TARGETING_SYSTEM_PROMPT = `You turn a campaign description into LinkedIn people-search filters.
The search is broad on purpose: an AI later reads every person found and scores how well they fit the campaign description. The filters only need to find the right pool of people; they do not need to pick them exactly.

keywords: 1 to 4 keyword searches. Each one is run as its own LinkedIn search and finds people whose profile (headline, current role, summary) contains those words. Use one to three plain words that the wanted people would have on their own profile: their field, specialty, technology or what they are doing. Do not use job titles or seniority words. Do not put the location or the industry in a keyword: those are separate filters.

exclusions: only words or phrases the description says to avoid. Otherwise empty.

regions: every region the description names that is on the list (${REGION_NAMES.join(", ")}). Match the meaning: "Latin America" → LATAM, "Asia Pacific" → APAC, "Oceania" → ANZ, "the Nordic countries" → Nordics. Never drop a region the description names.

locations: every city and country the description names. When it names a region that is not on the regions list (e.g. "the Baltics"), put that region's countries here instead. Make an ambiguous city unambiguous by adding the country when it is clear from context. Never add a place the description does not name.

industries: the LinkedIn industry names of the companies these people work at, only when the description states or clearly implies them. Use LinkedIn's own industry names.

company_size: a single range in employees, "min-max" or "min+". "less than 50" → ["1-50"], "50 to 200" → ["50-200"], "over 1000" → ["1001+"]. Empty when not given.

Leave a field empty when the description says nothing about it. Never invent criteria.`;

const outputSchema = z.object({
  keywords: z.array(z.string()),
  exclusions: z.array(z.string()),
  regions: z.array(z.string()).default([]),
  locations: z.array(z.string()),
  industries: z.array(z.string()),
  company_size: z.array(z.string()),
});

function cleanList(values: string[], max = 40): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    const key = trimmed.toLowerCase();
    if (trimmed && !seen.has(key)) {
      seen.add(key);
      result.push(trimmed);
    }
  }
  return result.slice(0, max);
}

export function isAiQueryAvailable(): boolean {
  return Boolean(env.openaiApiKey);
}

export type DerivedTargeting = {
  /** Always empty: discovery searches by keyword, and the AI fit score judges roles. */
  jobTitles: string[];
  keywords: string[];
  exclusions: string[];
  industries: string[];
  locations: string[];
  companySizeMin?: number;
  companySizeMax?: number;
};

/** "1-50" → { min: 1, max: 50 }; "501+" → { min: 501 }. */
export function parseSizeRange(range: string | undefined): {
  companySizeMin?: number;
  companySizeMax?: number;
} {
  const match = range ? SIZE_RANGE.exec(range) : null;
  if (!match) {
    return {};
  }
  const min = Number(match[1]);
  const max = match[2] === undefined ? undefined : Number(match[2]);
  if (min < 1 || (max !== undefined && max < min)) {
    return {};
  }
  return { companySizeMin: min, companySizeMax: max };
}

/** The model's answer; `regions` may be missing from an older answer shape. */
export type TargetingOutput = z.input<typeof outputSchema>;

/** Cleans the model's answer into ICP targeting fields. */
export function targetingFromOutput(output: TargetingOutput): DerivedTargeting {
  const size = output.company_size
    .map((value) => value.replace(/\s+/g, ""))
    .find((value) => SIZE_RANGE.test(value));
  return {
    jobTitles: [],
    keywords: cleanList(output.keywords, MAX_DERIVED_KEYWORDS),
    exclusions: cleanList(output.exclusions),
    industries: cleanList(output.industries),
    // Regions are stored by name ("Europe"); discovery maps them to LinkedIn ids.
    locations: cleanList([
      ...(output.regions ?? []).map((region) => regionName(region) ?? region),
      ...output.locations.map((place) => regionName(place) ?? place),
    ]),
    ...parseSizeRange(size),
  };
}

/**
 * Turns a campaign description into ICP targeting fields for LinkedIn
 * people search through Unipile, with OpenAI.
 */
export async function targetingFromDescription(
  description: string,
): Promise<DerivedTargeting> {
  if (!env.openaiApiKey) {
    throw new Error("OPENAI_API_KEY is not set.");
  }
  const client = new OpenAI({ apiKey: env.openaiApiKey });
  const completion = await client.chat.completions.create({
    model: env.openaiModel,
    temperature: 0,
    response_format: {
      type: "json_schema",
      json_schema: { name: "linkedin_targeting", strict: true, schema: TARGETING_JSON_SCHEMA },
    },
    messages: [
      { role: "system", content: TARGETING_SYSTEM_PROMPT },
      { role: "user", content: description },
    ],
  });
  const content = completion.choices[0]?.message?.content;
  if (!content) {
    throw new Error("OpenAI returned empty targeting.");
  }
  return targetingFromOutput(outputSchema.parse(JSON.parse(content)));
}
