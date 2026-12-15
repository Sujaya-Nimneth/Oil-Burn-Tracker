export type CasualtyTheater =
  | 'gaza'
  | 'west_bank'
  | 'lebanon'
  | 'israel'
  | 'iran'
  | 'yemen'
  | 'gulf'
  | 'other';

export const THEATER_LABELS: Record<CasualtyTheater, string> = {
  gaza: 'Gaza',
  west_bank: 'West Bank (incl. Jerusalem)',
  lebanon: 'Lebanon',
  israel: 'Israel',
  iran: 'Iran',
  yemen: 'Yemen',
  gulf: 'Gulf States',
  other: 'Other / Unattributed'
};

export const COUNTRY_THEATER: Record<string, CasualtyTheater> = {
  Iran: 'iran',
  Israel: 'israel',
  Iraq: 'gulf',
  Yemen: 'yemen',
  Lebanon: 'lebanon',
  'Saudi Arabia': 'gulf',
  UAE: 'gulf',
  Qatar: 'gulf',
  Kuwait: 'gulf',
  Bahrain: 'gulf',
  'International Waters': 'gulf'
};

const THEATER_TO_COUNTRY: Partial<Record<CasualtyTheater, string>> = {
  israel: 'Israel',
  iran: 'Iran',
  lebanon: 'Lebanon',
  yemen: 'Yemen'
};

export interface AttributableEventLike {
  id?: string;
  region?: CasualtyTheater;
  country?: string;
  facilityId?: string;
  lat?: number;
  lng?: number;
}

interface BBox {
  latMin: number;
  latMax: number;
  lngMin: number;
  lngMax: number;
}

function inBox(lat: number, lng: number, b: BBox): boolean {
  return lat >= b.latMin && lat < b.latMax && lng >= b.lngMin && lng < b.lngMax;
}

// Tight, non-overlapping coordinate boxes for events lacking explicit region/country.
// Gaza/Israel border communities and Jerusalem overlaps MUST carry explicit region/country;
// coordinates outside tight boxes remain 'other' / null rather than guessing.
const GAZA_BOX: BBox = {
  latMin: 31.15,
  latMax: 31.6,
  lngMin: 34.18,
  lngMax: 34.56
};
const WEST_BANK_BOX: BBox = {
  latMin: 31.35,
  latMax: 32.6,
  lngMin: 34.86,
  lngMax: 35.58
};
const LEBANON_BOX: BBox = {
  latMin: 33.05,
  latMax: 34.7,
  lngMin: 35.05,
  lngMax: 36.1
};
const ISRAEL_COAST_BOX: BBox = {
  latMin: 31.6,
  latMax: 33.1,
  lngMin: 34.56,
  lngMax: 34.86
};
const YEMEN_BOX: BBox = { latMin: 10, latMax: 20, lngMin: 42, lngMax: 46.5 };

const COUNTRY_BOXES: Array<{ country: string; box: BBox }> = [
  { country: 'Lebanon', box: LEBANON_BOX },
  { country: 'Yemen', box: YEMEN_BOX },
  {
    country: 'Kuwait',
    box: { latMin: 28.5, latMax: 30.1, lngMin: 46.5, lngMax: 48.5 }
  },
  {
    country: 'Bahrain',
    box: { latMin: 25.7, latMax: 26.4, lngMin: 50.3, lngMax: 50.9 }
  },
  {
    country: 'Qatar',
    box: { latMin: 24.4, latMax: 26.3, lngMin: 50.7, lngMax: 51.8 }
  },
  {
    country: 'UAE',
    box: { latMin: 22.5, latMax: 26.2, lngMin: 51.8, lngMax: 56.5 }
  },
  {
    country: 'Iraq',
    box: { latMin: 29.0, latMax: 37.5, lngMin: 38.8, lngMax: 48.5 }
  },
  // Saudi Arabia starts east of 36.5E so Israel/Sinai/Jordan locations never misclassify
  {
    country: 'Saudi Arabia',
    box: { latMin: 16.0, latMax: 32.2, lngMin: 36.5, lngMax: 55.6 }
  },
  {
    country: 'Iran',
    box: { latMin: 29.6, latMax: 40.0, lngMin: 44.0, lngMax: 63.5 }
  },
  {
    country: 'Israel',
    box: { latMin: 29.5, latMax: 33.3, lngMin: 34.56, lngMax: 35.9 }
  }
];

/**
 * Shared regional theater resolver:
 * 1. Explicit curated `region`
 * 2. Explicit `country`
 * 3. Curated `facilityId` country
 * 4. Non-overlapping coordinate fallback (ambiguous locations return 'other')
 */
export function resolveTheater(
  event: AttributableEventLike,
  facilityCountryMap: ReadonlyMap<string, string>
): CasualtyTheater {
  if (event.region) return event.region;
  if (event.country && COUNTRY_THEATER[event.country]) {
    return COUNTRY_THEATER[event.country];
  }
  if (event.facilityId) {
    const country = facilityCountryMap.get(event.facilityId);
    if (country && COUNTRY_THEATER[country]) return COUNTRY_THEATER[country];
  }

  const { lat, lng } = event;
  if (lat == null || lng == null) return 'other';

  if (inBox(lat, lng, GAZA_BOX)) return 'gaza';
  if (inBox(lat, lng, ISRAEL_COAST_BOX)) return 'israel';
  if (inBox(lat, lng, WEST_BANK_BOX)) return 'west_bank';
  if (inBox(lat, lng, LEBANON_BOX)) return 'lebanon';
  if (inBox(lat, lng, YEMEN_BOX)) return 'yemen';
  if (lng >= 44 && lng < 65 && lat >= 25 && lat < 40) {
    return lat >= 29.6 ? 'iran' : 'gulf';
  }
  return 'other';
}

/**
 * Shared country resolver used for country-level damage aggregation:
 * 1. Explicit curated `country`
 * 2. Curated `facilityId` country (excluding 'International Waters')
 * 3. 1:1 `region` mapping (israel/iran/lebanon/yemen)
 * 4. Non-overlapping coordinate fallback (excludes Gaza & West Bank boxes)
 */
export function resolveCountry(
  event: AttributableEventLike,
  facilityCountryMap: ReadonlyMap<string, string>
): string | null {
  if (event.country) {
    return event.country === 'International Waters' ? null : event.country;
  }
  if (event.facilityId) {
    const country = facilityCountryMap.get(event.facilityId);
    if (country && country !== 'International Waters') return country;
  }
  if (event.region) {
    return THEATER_TO_COUNTRY[event.region] ?? null;
  }

  const { lat, lng } = event;
  if (lat == null || lng == null) return null;

  // Keep Gaza and West Bank distinct from country boxes unless explicitly tagged
  if (inBox(lat, lng, GAZA_BOX) || inBox(lat, lng, WEST_BANK_BOX)) {
    return null;
  }

  for (const entry of COUNTRY_BOXES) {
    if (inBox(lat, lng, entry.box)) return entry.country;
  }
  return null;
}
