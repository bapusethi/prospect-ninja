/**
 * Regions a campaign can target by name. LinkedIn's location lookup never
 * returns a region ("Europe", "EMEA", "Nordics"): it finds nothing, or a town
 * ("Scandinavia" → Scandinavia, Wisconsin). So each region maps here to
 * LinkedIn location ids, and discovery sends those ids without a lookup.
 *
 * Every id was checked live on 2027-01-02: each continent id with a people
 * search whose results were all in that continent, each country id as the
 * exact-name top match of LinkedIn's location lookup. Check a new id the same
 * way before adding it; never take one from an AI model (they make ids up).
 */

const CONTINENT = {
  europe: "100506914",
  asia: "102393603",
  africa: "103537801",
  northAmerica: "102221843",
  southAmerica: "104514572",
} as const;

const COUNTRY = {
  australia: "101452733",
  newZealand: "105490917",
  germany: "101282230",
  austria: "103883259",
  switzerland: "106693272",
  sweden: "105117694",
  norway: "103819153",
  denmark: "104514075",
  finland: "100456013",
  iceland: "105238872",
  belgium: "100565514",
  netherlands: "102890719",
  luxembourg: "104042105",
  unitedArabEmirates: "104305776",
  saudiArabia: "100459316",
  qatar: "104170880",
  kuwait: "103239229",
  bahrain: "100425729",
  oman: "103619019",
  israel: "101620260",
  jordan: "103710677",
  lebanon: "101834488",
  iraq: "106725625",
  mexico: "103323778",
  guatemala: "100877388",
  belize: "105912732",
  honduras: "101937718",
  elSalvador: "106522560",
  nicaragua: "105517145",
  costaRica: "101739942",
  panama: "100808673",
} as const;

/** LinkedIn has no Middle East region, so it is its countries. */
const MIDDLE_EAST = [
  COUNTRY.unitedArabEmirates,
  COUNTRY.saudiArabia,
  COUNTRY.qatar,
  COUNTRY.kuwait,
  COUNTRY.bahrain,
  COUNTRY.oman,
  COUNTRY.israel,
  COUNTRY.jordan,
  COUNTRY.lebanon,
  COUNTRY.iraq,
];

const ANZ = [COUNTRY.australia, COUNTRY.newZealand];

const CENTRAL_AMERICA = [
  COUNTRY.mexico,
  COUNTRY.guatemala,
  COUNTRY.belize,
  COUNTRY.honduras,
  COUNTRY.elSalvador,
  COUNTRY.nicaragua,
  COUNTRY.costaRica,
  COUNTRY.panama,
];

type Region = { name: string; aliases: string[]; ids: string[] };

const REGION_LIST: Region[] = [
  { name: "Europe", aliases: [], ids: [CONTINENT.europe] },
  { name: "Asia", aliases: [], ids: [CONTINENT.asia] },
  { name: "Africa", aliases: [], ids: [CONTINENT.africa] },
  { name: "North America", aliases: [], ids: [CONTINENT.northAmerica] },
  { name: "South America", aliases: [], ids: [CONTINENT.southAmerica] },
  { name: "Middle East", aliases: [], ids: MIDDLE_EAST },
  {
    name: "EMEA",
    aliases: ["Europe, Middle East and Africa", "Europe, the Middle East and Africa"],
    ids: [CONTINENT.europe, ...MIDDLE_EAST, CONTINENT.africa],
  },
  {
    name: "APAC",
    aliases: ["Asia Pacific", "Asia-Pacific", "Asia and Pacific"],
    ids: [CONTINENT.asia, ...ANZ],
  },
  { name: "ANZ", aliases: ["Oceania", "Australia and New Zealand"], ids: ANZ },
  {
    name: "LATAM",
    aliases: ["Latin America", "LatAm"],
    ids: [CONTINENT.southAmerica, ...CENTRAL_AMERICA],
  },
  {
    name: "DACH",
    aliases: [],
    ids: [COUNTRY.germany, COUNTRY.austria, COUNTRY.switzerland],
  },
  {
    name: "Nordics",
    aliases: ["Nordic countries", "Nordic region", "the Nordics"],
    ids: [COUNTRY.sweden, COUNTRY.norway, COUNTRY.denmark, COUNTRY.finland, COUNTRY.iceland],
  },
  {
    name: "Scandinavia",
    aliases: [],
    ids: [COUNTRY.sweden, COUNTRY.norway, COUNTRY.denmark],
  },
  {
    name: "Benelux",
    aliases: [],
    ids: [COUNTRY.belgium, COUNTRY.netherlands, COUNTRY.luxembourg],
  },
];

/** The region names the targeting AI may pick from. */
export const REGION_NAMES = REGION_LIST.map((region) => region.name);

function key(text: string) {
  return text.trim().toLowerCase().replace(/\s+/g, " ");
}

const BY_KEY = new Map<string, Region>();
for (const region of REGION_LIST) {
  for (const label of [region.name, ...region.aliases]) {
    BY_KEY.set(key(label), region);
  }
}

/** LinkedIn location ids for a region name or alias, or undefined for any other place. */
export function regionLocationIds(text: string): string[] | undefined {
  return BY_KEY.get(key(text))?.ids;
}

/** The canonical region name ("Latin America" → "LATAM"), or undefined. */
export function regionName(text: string): string | undefined {
  return BY_KEY.get(key(text))?.name;
}
