import { describe, it, expect } from 'vitest';
import {
  selectFacilityFireSummary,
  selectRegionalFeaturesUpTo,
  type FireTelemetryFeatureLike
} from './emissions-selector';

function makeFeature(
  id: string | null,
  acqDate: string,
  frp: number,
  co2: number
): FireTelemetryFeatureLike {
  return {
    properties: {
      matchedFacility: id ? { id, facilityType: 'refinery' } : null,
      acq_date: acqDate,
      frp,
      estimatedCO2TonsDay: co2
    }
  };
}

describe('selectFacilityFireSummary', () => {
  it('excludes expired (>7d) and future (>timelineDate) detections at the same facility and takes latest-day daily CO2 rate', () => {
    const features: FireTelemetryFeatureLike[] = [
      // Expired (>7d before 2026-11-28)
      makeFeature('ras-tanura', '2026-11-18', 25, 4000),
      // Valid earlier pass within 7d window (2026-11-25)
      makeFeature('ras-tanura', '2026-11-25', 60, 12000),
      // Latest qualifying day (2026-11-28) — two passes on same day
      makeFeature('ras-tanura', '2026-11-28', 95, 18000),
      makeFeature('ras-tanura', '2026-11-28', 40, 7000),
      // Future observation (must NOT be included under any timezone grace)
      makeFeature('ras-tanura', '2026-11-29', 150, 50000),
      // Unmatched regional fire
      makeFeature(null, '2026-11-28', 110, 22000)
    ];

    const summary = selectFacilityFireSummary(features, '2026-11-28');

    // Window contains only 2026-11-25 and the two 2026-11-28 passes at ras-tanura
    expect(summary.matchedFeatures).toHaveLength(3);
    expect(summary.latestObservationDate).toBe('2026-11-28');

    const ras = summary.byFacility.get('ras-tanura');
    expect(ras).toBeDefined();
    expect(ras?.fireCount).toBe(3);
    expect(ras?.maxFRP).toBe(95);
    expect(ras?.latestAcqDate).toBe('2026-11-28');
    // Daily rate sums only latest qualifying day (18,000 + 7,000), not 2026-11-25 or future 2026-11-29
    expect(ras?.dailyCO2TonsDay).toBe(25000);
    expect(summary.totalSatelliteCO2TonsDay).toBe(25000);
    expect(summary.latestDailyFeatures).toHaveLength(2);
    expect(
      summary.latestDailyFeatures.reduce(
        (s, f) => s + f.properties.estimatedCO2TonsDay,
        0
      )
    ).toBe(summary.totalSatelliteCO2TonsDay);
  });

  it('tracks matched vs unmatched regional detections and excludes future dates in timeline view', () => {
    const features: FireTelemetryFeatureLike[] = [
      makeFeature('ras-tanura', '2026-11-27', 50, 1000),
      makeFeature(null, '2026-11-27', 80, 2000),
      makeFeature(null, '2026-11-29', 90, 3000)
    ];

    const allInView = selectRegionalFeaturesUpTo(features, '2026-11-28', false);
    expect(allInView.totalUpToDate).toBe(2);
    expect(allInView.matchedCount).toBe(1);
    expect(allInView.unmatchedCount).toBe(1);
    expect(allInView.features).toHaveLength(2);

    const trackedOnly = selectRegionalFeaturesUpTo(
      features,
      '2026-11-28',
      true
    );
    expect(trackedOnly.features).toHaveLength(1);
    expect(trackedOnly.matchedCount).toBe(1);
  });
});
