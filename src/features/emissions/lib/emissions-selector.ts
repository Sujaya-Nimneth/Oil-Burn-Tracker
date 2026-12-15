export const FIRE_FRESHNESS_WINDOW_DAYS = 7;
const DAY_MS = 86_400_000;

export interface FireTelemetryFeatureLike {
  properties: {
    matchedFacility?: {
      id: string;
      facilityType?: string;
    } | null;
    frp: number;
    estimatedCO2TonsDay: number;
    acq_date?: string;
  };
}

export interface FacilityFireStats {
  fireCount: number;
  maxFRP: number;
  totalCO2: number;
}

export interface FacilityFireSummaryEntry<
  T extends FireTelemetryFeatureLike = FireTelemetryFeatureLike
> extends FacilityFireStats {
  latestAcqDate: string;
  dailyCO2TonsDay: number;
  latestFeatures: T[];
}

export interface FacilityFireSummary<
  T extends FireTelemetryFeatureLike = FireTelemetryFeatureLike
> {
  byFacility: Map<string, FacilityFireSummaryEntry<T>>;
  matchedFeatures: T[];
  latestDailyFeatures: T[];
  totalSatelliteCO2TonsDay: number;
  activeFacilityCount: number;
  latestObservationDate: string | null;
}

function parseUtcDateMs(iso?: string): number {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return NaN;
  const ms = new Date(`${iso}T00:00:00Z`).getTime();
  return Number.isFinite(ms) ? ms : NaN;
}

export function isFeatureWithinWindow(
  acqDate: string | undefined,
  timelineDate: string | undefined,
  maxAgeDays = FIRE_FRESHNESS_WINDOW_DAYS
): boolean {
  if (!timelineDate) return true;
  const targetMs = parseUtcDateMs(timelineDate);
  if (!Number.isFinite(targetMs)) return true;
  if (!acqDate) return true;
  const acqMs = parseUtcDateMs(acqDate);
  if (!Number.isFinite(acqMs)) return true;

  const diffDays = (targetMs - acqMs) / DAY_MS;
  // Strict cutoff: no future dates (diffDays < 0) and no stale detections beyond maxAgeDays
  return diffDays >= 0 && diffDays <= maxAgeDays;
}

/**
 * Single authoritative selector for matched facility satellite fires.
 * - Filters individual observations strictly once by UTC date (0 <= age <= 7 days, no future grace).
 * - Reports fireCount & maxFRP across the freshness window.
 * - Computes dailyCO2TonsDay strictly from each facility's latest qualifying acquisition day
 *   so multi-day satellite passes never inflate a single daily emissions rate.
 */
export function selectFacilityFireSummary<T extends FireTelemetryFeatureLike>(
  features: readonly T[],
  timelineDate?: string
): FacilityFireSummary<T> {
  const byFacility = new Map<string, FacilityFireSummaryEntry<T>>();
  const facilityFeatures = new Map<string, T[]>();
  const matchedFeatures: T[] = [];
  let latestObservationDate: string | null = null;

  for (const feature of features) {
    const facilityId = feature.properties.matchedFacility?.id;
    if (!facilityId) continue;

    const acqDate = feature.properties.acq_date || '';
    if (!isFeatureWithinWindow(acqDate, timelineDate)) continue;

    matchedFeatures.push(feature);
    if (
      acqDate &&
      (latestObservationDate === null || acqDate > latestObservationDate)
    ) {
      latestObservationDate = acqDate;
    }

    let list = facilityFeatures.get(facilityId);
    if (!list) {
      list = [];
      facilityFeatures.set(facilityId, list);
    }
    list.push(feature);

    const existing = byFacility.get(facilityId);
    if (existing) {
      existing.fireCount += 1;
      if (feature.properties.frp > existing.maxFRP) {
        existing.maxFRP = feature.properties.frp;
      }
      if (acqDate && acqDate > existing.latestAcqDate) {
        existing.latestAcqDate = acqDate;
      }
    } else {
      byFacility.set(facilityId, {
        fireCount: 1,
        maxFRP: feature.properties.frp,
        latestAcqDate: acqDate,
        dailyCO2TonsDay: 0,
        totalCO2: 0,
        latestFeatures: []
      });
    }
  }

  let totalSatelliteCO2TonsDay = 0;
  const latestDailyFeatures: T[] = [];

  for (const [facilityId, entry] of byFacility.entries()) {
    const list = facilityFeatures.get(facilityId) || [];
    let dailySum = 0;
    const latestList: T[] = [];

    for (const f of list) {
      const fDate = f.properties.acq_date || '';
      if (!entry.latestAcqDate || fDate === entry.latestAcqDate) {
        dailySum += f.properties.estimatedCO2TonsDay || 0;
        latestList.push(f);
        latestDailyFeatures.push(f);
      }
    }

    entry.dailyCO2TonsDay = dailySum;
    entry.totalCO2 = dailySum;
    entry.latestFeatures = latestList;
    totalSatelliteCO2TonsDay += dailySum;
  }

  return {
    byFacility,
    matchedFeatures,
    latestDailyFeatures,
    totalSatelliteCO2TonsDay,
    activeFacilityCount: byFacility.size,
    latestObservationDate
  };
}

export interface RegionalFireSelection<T extends FireTelemetryFeatureLike> {
  features: T[];
  totalUpToDate: number;
  matchedCount: number;
  unmatchedCount: number;
}

/**
 * Filter regional FIRMS detections to acq_date <= timelineDate, optionally restricting
 * to detections matched to curated oil & gas facilities.
 */
export function selectRegionalFeaturesUpTo<T extends FireTelemetryFeatureLike>(
  features: readonly T[],
  timelineDate?: string,
  trackedFacilitiesOnly = false
): RegionalFireSelection<T> {
  const targetMs = parseUtcDateMs(timelineDate);
  const upToDate: T[] = [];
  let matchedCount = 0;
  let unmatchedCount = 0;

  for (const f of features) {
    const acqDate = f.properties.acq_date;
    if (timelineDate && Number.isFinite(targetMs) && acqDate) {
      const acqMs = parseUtcDateMs(acqDate);
      if (Number.isFinite(acqMs) && acqMs > targetMs) continue;
    }
    const isMatched = Boolean(f.properties.matchedFacility?.id);
    if (isMatched) matchedCount++;
    else unmatchedCount++;

    if (!trackedFacilitiesOnly || isMatched) {
      upToDate.push(f);
    }
  }

  return {
    features: upToDate,
    totalUpToDate: matchedCount + unmatchedCount,
    matchedCount,
    unmatchedCount
  };
}
