export const MEMORIAL_REGION_NAMES = [
  'Gaza',
  'West Bank',
  'Lebanon',
  'Israel',
  'Iran'
] as const;

export interface RegistryObservationSummary {
  date: string;
  killed: number;
  sourceType?: string;
  revised?: boolean;
}

export interface IndividualMemorialRecord {
  id: string | null;
  age: number;
  sex: -1 | 0 | 1;
  region: number;
  reportDate: string;
  dateType: 'list_update' | '';
}

export interface RegionalAggregate {
  region: string;
  regionIndex: number;
  killed: number;
  asOf: string;
  source: string;
  note: string;
  undatedCount?: number;
  observations?: RegistryObservationSummary[];
}

export interface ParsedMemorialDataset {
  schemaVersion: 1 | 2;
  datasetVersion: string;
  generatedAt: string | null;
  individualRecords: IndividualMemorialRecord[];
  aggregates: RegionalAggregate[];
  totalCount: number;
  sources: Record<string, string>;
}

export interface SavedMemorialProgress {
  recordId: string | null;
  datasetVersion: string | null;
  index: number;
}

type V1Tuple = [number, number, number, string];
type V2Tuple = [string, number, number, number, string, string];

interface RawMemorialPayload {
  schemaVersion?: number;
  datasetVersion?: string;
  generatedAt?: string;
  count?: number;
  regions?: string[];
  sources?: Record<string, string>;
  records?: V1Tuple[];
  individualRecords?: V2Tuple[];
  aggregates?: RegionalAggregate[];
}

const DEFAULT_AGGREGATE_NOTE =
  'Regional aggregate count from humanitarian reporting. Individual-level age, sex, and per-person dates are not published for this region.';

function normalizeSex(raw: unknown): -1 | 0 | 1 {
  if (raw === 0 || raw === 1) return raw;
  return -1;
}

function normalizeAge(raw: unknown): number {
  if (
    typeof raw === 'number' &&
    Number.isInteger(raw) &&
    raw >= 0 &&
    raw <= 130
  ) {
    return raw;
  }
  return -1;
}

export function parseMemorialDataset(raw: unknown): ParsedMemorialDataset {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Invalid memorial dataset');
  }
  const payload = raw as RawMemorialPayload;
  const sources =
    payload.sources && typeof payload.sources === 'object'
      ? payload.sources
      : {};

  // Schema v2: explicit split between individualRecords and regional aggregates
  if (payload.schemaVersion === 2 || Array.isArray(payload.individualRecords)) {
    if (!Array.isArray(payload.individualRecords)) {
      throw new Error('Invalid v2 memorial dataset: missing individualRecords');
    }
    const individualRecords: IndividualMemorialRecord[] =
      payload.individualRecords.map((row) => {
        const [rawId, rawAge, rawSex, rawRegion, rawDate, rawDateType] =
          Array.isArray(row) ? row : ['', -1, -1, 0, '', ''];
        const id =
          typeof rawId === 'string' && rawId.trim().length > 0
            ? rawId.trim()
            : null;
        const reportDate = typeof rawDate === 'string' ? rawDate : '';
        const dateType =
          rawDateType === 'list_update' && reportDate ? 'list_update' : '';
        return {
          id,
          age: normalizeAge(rawAge),
          sex: normalizeSex(rawSex),
          region: typeof rawRegion === 'number' ? rawRegion : 0,
          reportDate,
          dateType
        };
      });

    const aggregates: RegionalAggregate[] = Array.isArray(payload.aggregates)
      ? payload.aggregates.map((agg) => ({
          region: agg.region,
          regionIndex: agg.regionIndex,
          killed: typeof agg.killed === 'number' ? agg.killed : 0,
          asOf: typeof agg.asOf === 'string' ? agg.asOf : '',
          source: typeof agg.source === 'string' ? agg.source : '',
          note:
            typeof agg.note === 'string' && agg.note
              ? agg.note
              : DEFAULT_AGGREGATE_NOTE,
          ...(typeof agg.undatedCount === 'number'
            ? { undatedCount: agg.undatedCount }
            : {}),
          ...(Array.isArray(agg.observations)
            ? { observations: agg.observations }
            : {})
        }))
      : [];

    const aggregateTotal = aggregates.reduce((sum, a) => sum + a.killed, 0);
    const totalCount =
      typeof payload.count === 'number' && payload.count > 0
        ? payload.count
        : individualRecords.length + aggregateTotal;

    return {
      schemaVersion: 2,
      datasetVersion:
        typeof payload.datasetVersion === 'string' && payload.datasetVersion
          ? payload.datasetVersion
          : 'v2-unversioned',
      generatedAt:
        typeof payload.generatedAt === 'string' ? payload.generatedAt : null,
      individualRecords,
      aggregates,
      totalCount,
      sources
    };
  }

  // Legacy schema v1 fallback: keep only Gaza (region === 0) individual rows
  // (marked id=null so no person-specific submissions are accepted against
  // unstable positions) and collapse synthetic non-Gaza rows into aggregates.
  if (!Array.isArray(payload.records)) {
    throw new Error('Invalid memorial dataset');
  }

  const individualRecords: IndividualMemorialRecord[] = [];
  const aggregateBuckets = new Map<
    number,
    { killed: number; maxDate: string }
  >();

  const regionNames = Array.isArray(payload.regions)
    ? payload.regions
    : [...MEMORIAL_REGION_NAMES];
  const sourceKeys: Record<number, string> = {
    1: 'west_bank',
    2: 'lebanon',
    3: 'israel'
  };

  for (const tuple of payload.records) {
    if (!Array.isArray(tuple)) continue;
    const [rawAge, rawSex, rawRegion, rawDate] = tuple;
    const regionIdx = typeof rawRegion === 'number' ? rawRegion : 0;
    const dateStr = typeof rawDate === 'string' ? rawDate : '';

    if (regionIdx === 0) {
      individualRecords.push({
        id: null,
        age: normalizeAge(rawAge),
        sex: normalizeSex(rawSex),
        region: 0,
        reportDate: dateStr,
        dateType: dateStr ? 'list_update' : ''
      });
    } else {
      const bucket = aggregateBuckets.get(regionIdx) ?? {
        killed: 0,
        maxDate: ''
      };
      bucket.killed += 1;
      if (dateStr && dateStr > bucket.maxDate) {
        bucket.maxDate = dateStr;
      }
      aggregateBuckets.set(regionIdx, bucket);
    }
  }

  const aggregates: RegionalAggregate[] = Array.from(aggregateBuckets.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([regionIndex, stats]) => {
      const regionName =
        regionNames[regionIndex] ||
        MEMORIAL_REGION_NAMES[regionIndex] ||
        `Region ${regionIndex}`;
      const sourceKey = sourceKeys[regionIndex];
      return {
        region: regionName,
        regionIndex,
        killed: stats.killed,
        asOf: stats.maxDate,
        source: (sourceKey && sources[sourceKey]) || 'Humanitarian reporting',
        note: DEFAULT_AGGREGATE_NOTE
      };
    });

  return {
    schemaVersion: 1,
    datasetVersion: 'v1-legacy',
    generatedAt: null,
    individualRecords,
    aggregates,
    totalCount:
      individualRecords.length +
      aggregates.reduce((sum, agg) => sum + agg.killed, 0),
    sources
  };
}

export function parseSavedMemorialProgress(
  raw: string | null
): SavedMemorialProgress | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<SavedMemorialProgress>;
    if (parsed && typeof parsed === 'object') {
      return {
        recordId: typeof parsed.recordId === 'string' ? parsed.recordId : null,
        datasetVersion:
          typeof parsed.datasetVersion === 'string'
            ? parsed.datasetVersion
            : null,
        index:
          typeof parsed.index === 'number' &&
          Number.isInteger(parsed.index) &&
          parsed.index >= 0
            ? parsed.index
            : 0
      };
    }
  } catch {
    // Legacy numeric strings lack stable record IDs and dataset versions;
    // treat them as historical positions rather than binding to shifted rows.
  }
  return null;
}

export function resolveSavedMemorialIndex(
  records: readonly IndividualMemorialRecord[],
  saved: SavedMemorialProgress | null,
  currentDatasetVersion: string
): number {
  if (!saved || records.length === 0) return 0;

  if (saved.recordId) {
    const matched = records.findIndex((r) => r.id === saved.recordId);
    if (matched >= 0) return matched;
  }

  if (
    saved.datasetVersion &&
    saved.datasetVersion === currentDatasetVersion &&
    saved.index > 0
  ) {
    return Math.min(saved.index, records.length - 1);
  }

  return 0;
}
