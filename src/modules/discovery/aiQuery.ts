import OpenAI from "openai";
import { z } from "zod";
import { env } from "@/lib/env";

/** One employee-count range: "1-50" or "501+". */
const SIZE_RANGE = /^(\d+)(?:-(\d+)|\+)$/;

/** LinkedIn's title filter takes at most this many titles (see unipileProvider). */
export const MAX_DERIVED_TITLES = 12;

const TARGETING_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["job_titles", "excluded_titles", "locations", "industries", "company_size"],
  properties: {
    job_titles: {
      type: "array",
      items: { type: "string" },
      description:
        "Current job titles as people write them on LinkedIn, most likely first. At most 12.",
    },
    excluded_titles: {
      type: "array",
      items: { type: "string" },
      description: "Title words or phrases to exclude, only when the description asks for it.",
    },
    locations: {
      type: "array",
      items: { type: "string" },
      description: 'Locations as "City, Country" or "Country" (e.g. "Sydney, Australia").',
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

export const TARGETING_SYSTEM_PROMPT = `You turn a campaign description into LinkedIn people-search targeting.
The job titles become a LinkedIn title filter: each one is matched as an exact phrase inside a person's current job title. A title nobody writes on their profile finds nobody.

job_titles:
- Work out who the people to contact are, then list the titles those people actually hold on LinkedIn.
- When the description names a role by what it does rather than a real title, translate it. "Hiring managers for software engineers" are the people who run engineering teams and the people who recruit for them: e.g. "Engineering Manager", "Head of Engineering", "CTO", "VP Engineering", "Technical Recruiter", "Talent Acquisition". "Decision makers for marketing tools" → "CMO", "Head of Marketing", "Marketing Director", "VP Marketing".
- Prefer short core phrases that match many variants: "Recruiter" also matches "Senior Technical Recruiter"; "Talent Acquisition" matches "Talent Acquisition Partner" and "Talent Acquisition Lead".
- Include common abbreviations and spellings when people use them ("CTO" and "Chief Technology Officer").
- Never use generic words that are not job titles, such as "Hiring Manager", "Decision Maker" or "Stakeholder", unless the description asks for that exact title.
- At most 12 titles, most relevant first.

excluded_titles: only titles the description says to avoid. Otherwise empty.

locations: make ambiguous cities unambiguous by adding the country when it is clear from context.

industries: the industry of the companies these people work at, as LinkedIn industry names. Empty when the description does not say or imply one. Industries are used to judge fit, not to filter the search.

company_size: a single range in employees, "min-max" or "min+". "less than 50" → ["1-50"], "50 to 200" → ["50-200"], "over 1000" → ["1001+"]. Empty when not given.

Leave a field empty when the description says nothing about it. Do not invent locations, industries or sizes.`;

const outputSchema = z.object({
  job_titles: z.array(z.string()),
  excluded_titles: z.array(z.string()),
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
  jobTitles: string[];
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

export type TargetingOutput = z.infer<typeof outputSchema>;

/** Cleans the model's answer into ICP targeting fields. */
export function targetingFromOutput(output: TargetingOutput): DerivedTargeting {
  const size = output.company_size
    .map((value) => value.replace(/\s+/g, ""))
    .find((value) => SIZE_RANGE.test(value));
  return {
    jobTitles: cleanList(output.job_titles, MAX_DERIVED_TITLES),
    exclusions: cleanList(output.excluded_titles, MAX_DERIVED_TITLES),
    industries: cleanList(output.industries),
    locations: cleanList(output.locations),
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
