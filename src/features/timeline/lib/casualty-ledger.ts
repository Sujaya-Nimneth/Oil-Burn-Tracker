import {
  resolveTheater,
  type AttributableEventLike,
  type CasualtyTheater
} from './theater-attribution';

export interface RegistryObservation {
  date: string;
  killed: number;
  sourceType?: string;
  revised?: boolean;
}

export interface RegistryAnchor {
  killed: number;
  asOf: string;
  sourceType?: string;
  undatedCount?: number;
  totalRegistryRecords?: number;
  observations?: RegistryObservation[];
}

export interface CasualtyAnchors {
  schemaVersion?: number;
  datasetVersion?: string;
  generatedAt?: string;
  regions: Partial<
    Record<'gaza' | 'west_bank' | 'lebanon' | 'israel', RegistryAnchor>
  >;
  sources?: Record<string, string>;
}

export interface LedgerEventLike extends AttributableEventLike {
  id: string;
  date: string;
  responsibleParty?: string;
  coveredRegions?: CasualtyTheater[];
  casualties?: {
    killed?: number;
    injured?: number;
    displaced?: number;
    killedAdjusted?: number;
    children?: number;
  };
}

export interface TheaterTotals {
  killed: number;
  injured: number;
  displaced: number;
  documented: boolean;
  anchorDate?: string;
}

export interface FlaggedRevision {
  theater: 'gaza' | 'west_bank' | 'lebanon' | 'israel';
  date: string;
  killed: number;
}

export const REGISTRY_THEATERS = [
  'gaza',
  'west_bank',
  'lebanon',
  'israel'
] as const;

export type RegistryTheaterKey = (typeof REGISTRY_THEATERS)[number];

const DEFAULT_MULTI_THEATER_REGIONS: CasualtyTheater[] = [
  'gaza',
  'lebanon',
  'iran',
  'gulf'
];

// Curated responsibility sets (no coordinate-only responsibility guesses)
const HAMAS_ATTACK_IDS = new Set([
  'oct7-rockets',
  'oct7-nova-festival',
  'oct7-beeri',
  'oct7-kfar-aza',
  'oct7-nir-oz',
  'oct7-nahal-oz',
  'oct7-sderot',
  'oct7-other-communities'
]);

const IRAN_REGIME_IDS = new Set([
  'iran-massacre-jan8',
  'iran-protests-erupt',
  'iran-internet-blackout',
  'iran-protests-suppressed'
]);

/**
 * Select the latest eligible cumulative observation on or before `date`.
 * Supports historical observation arrays as well as legacy single `{ killed, asOf }` anchors.
 */
export function selectEligibleObservation(
  anchor: RegistryAnchor | undefined,
  date: string
): RegistryObservation | null {
  if (!anchor) return null;

  if (Array.isArray(anchor.observations) && anchor.observations.length > 0) {
    const sorted = [...anchor.observations].sort((a, b) =>
      a.date.localeCompare(b.date)
    );
    let latest: RegistryObservation | null = null;
    for (const obs of sorted) {
      if (obs.date && obs.date <= date) {
        latest = obs;
      }
    }
    return latest;
  }

  if (anchor.asOf && date >= anchor.asOf) {
    return {
      date: anchor.asOf,
      killed: anchor.killed,
      ...(anchor.sourceType ? { sourceType: anchor.sourceType } : {})
    };
  }

  return null;
}

/**
 * Resolve responsible party strictly from curated attribution — never from coordinates.
 */
export function resolveResponsibleParty(event: LedgerEventLike): string {
  if (event.id.startsWith('auto-daily-')) {
    return 'Estimated (Multi-Theater Model)';
  }
  if (event.responsibleParty) {
    return event.responsibleParty;
  }
  if (HAMAS_ATTACK_IDS.has(event.id)) {
    return 'Hamas — Oct 7 Attack';
  }
  if (IRAN_REGIME_IDS.has(event.id)) {
    return 'Iranian Regime — Protest Massacre';
  }
  return 'Unattributed / Multi-Party';
}

function isRegistryTheater(
  theater: CasualtyTheater
): theater is RegistryTheaterKey {
  return (REGISTRY_THEATERS as readonly string[]).includes(theater);
}

/**
 * Determine whether a modeled `auto-daily-*` entry overlaps an active registry
 * coverage period where double counting cannot be excluded.
 */
export function isTelemetryOverlapExcluded(
  event: LedgerEventLike,
  anchors: CasualtyAnchors | null,
  timelineDate?: string
): boolean {
  if (!anchors?.regions) return false;
  const covered =
    event.coveredRegions ??
    (event.region ? [event.region] : DEFAULT_MULTI_THEATER_REGIONS);
  const cutoffDate = timelineDate ?? event.date;

  for (const theater of covered) {
    if (!isRegistryTheater(theater)) continue;
    const anchor = anchors.regions[theater];
    if (!anchor) continue;
    const activeObs = selectEligibleObservation(anchor, cutoffDate);
    if (activeObs && event.date <= activeObs.date) {
      return true;
    }
  }
  return false;
}

function createInitialTheaters(): Record<CasualtyTheater, TheaterTotals> {
  return {
    gaza: { killed: 0, injured: 0, displaced: 0, documented: true },
    west_bank: { killed: 0, injured: 0, displaced: 0, documented: true },
    lebanon: { killed: 0, injured: 0, displaced: 0, documented: true },
    israel: { killed: 0, injured: 0, displaced: 0, documented: true },
    iran: { killed: 0, injured: 0, displaced: 0, documented: false },
    yemen: { killed: 0, injured: 0, displaced: 0, documented: false },
    gulf: { killed: 0, injured: 0, displaced: 0, documented: false },
    other: { killed: 0, injured: 0, displaced: 0, documented: false }
  };
}

function addPartyCasualties(
  byParty: Record<
    string,
    { killed: number; injured: number; displaced: number }
  >,
  party: string,
  killed: number,
  injured: number,
  displaced: number
) {
  if (!byParty[party]) {
    byParty[party] = { killed: 0, injured: 0, displaced: 0 };
  }
  byParty[party].killed += killed;
  byParty[party].injured += injured;
  byParty[party].displaced += displaced;
}

function reconcileTheatersWithAnchors(
  byTheater: Record<CasualtyTheater, TheaterTotals>,
  anchors: CasualtyAnchors | null,
  date: string
): {
  anchoredTheaters: RegistryTheaterKey[];
  flaggedRevisions: FlaggedRevision[];
  undatedRegistryRecords: number;
} {
  const anchoredTheaters: RegistryTheaterKey[] = [];
  const flaggedRevisions: FlaggedRevision[] = [];
  let undatedRegistryRecords = 0;

  if (!anchors?.regions) {
    return { anchoredTheaters, flaggedRevisions, undatedRegistryRecords };
  }

  for (const key of REGISTRY_THEATERS) {
    const anchor = anchors.regions[key];
    if (!anchor) continue;

    const obs = selectEligibleObservation(anchor, date);
    if (!obs) continue;

    if (typeof anchor.undatedCount === 'number' && anchor.undatedCount > 0) {
      undatedRegistryRecords += anchor.undatedCount;
    }

    const theater = byTheater[key];
    if (obs.killed > theater.killed) {
      theater.killed = obs.killed;
    }
    theater.anchorDate = obs.date;
    anchoredTheaters.push(key);

    if (obs.revised) {
      flaggedRevisions.push({
        theater: key,
        date: obs.date,
        killed: obs.killed
      });
    }
  }

  return { anchoredTheaters, flaggedRevisions, undatedRegistryRecords };
}

export function computeCasualtyLedger(
  eventsWithTelemetry: readonly LedgerEventLike[],
  anchors: CasualtyAnchors | null,
  date: string,
  facilityCountryMap: ReadonlyMap<string, string>
) {
  const byTheater = createInitialTheaters();
  const byParty: Record<
    string,
    { killed: number; injured: number; displaced: number }
  > = {};

  let totalInjured = 0;
  let totalDisplaced = 0;
  let totalKilledAdjusted = 0;
  let totalChildren = 0;
  let estimatedKilled = 0;
  let overlappingEstimatedKilled = 0;

  for (const event of eventsWithTelemetry) {
    if (event.date > date || !event.casualties) continue;

    const k = event.casualties.killed || 0;
    const inj = event.casualties.injured || 0;
    const disp = event.casualties.displaced || 0;
    const adj = event.casualties.killedAdjusted || 0;
    const children = event.casualties.children || 0;
    const isTelemetry = event.id.startsWith('auto-daily-');

    if (isTelemetry) {
      if (isTelemetryOverlapExcluded(event, anchors, date)) {
        overlappingEstimatedKilled += k;
        continue;
      }
      estimatedKilled += k;
    } else {
      const theater = resolveTheater(event, facilityCountryMap);
      byTheater[theater].killed += k;
      byTheater[theater].injured += inj;
      byTheater[theater].displaced += disp;
    }

    totalInjured += inj;
    totalDisplaced += disp;
    totalChildren += children;
    totalKilledAdjusted += adj > 0 ? adj : k;

    addPartyCasualties(byParty, resolveResponsibleParty(event), k, inj, disp);
  }

  const { anchoredTheaters, flaggedRevisions, undatedRegistryRecords } =
    reconcileTheatersWithAnchors(byTheater, anchors, date);

  const documentedKilled = (Object.values(byTheater) as TheaterTotals[]).reduce(
    (sum, t) => sum + t.killed,
    0
  );

  // Add upward anchor deltas to adjusted total only if documented exceeded adjusted
  const totalKilled = documentedKilled + estimatedKilled;
  if (totalKilled > totalKilledAdjusted) {
    totalKilledAdjusted = totalKilled;
  }

  return {
    totalKilled,
    documentedKilled,
    estimatedKilled,
    overlappingEstimatedKilled,
    undatedRegistryRecords,
    anchoredTheaters,
    flaggedRevisions,
    totalInjured,
    totalDisplaced,
    totalKilledAdjusted,
    totalChildren,
    byParty,
    byTheater
  };
}
