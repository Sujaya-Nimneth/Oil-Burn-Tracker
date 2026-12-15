import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  fetchFiresOnce,
  resetFireFetchForTest,
  validateFirmsPayload
} from './use-fire-data';
import { useFireStore } from '@/stores/fire-store';

function makeFeature(frp = 120, acqDate = '2026-12-15') {
  return {
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [50.321, 29.236] },
    properties: {
      latitude: 29.236,
      longitude: 50.321,
      bright_ti4: 360,
      frp,
      confidence: 'high',
      acq_date: acqDate,
      acq_time: '1015',
      satellite: 'N',
      daynight: 'D',
      intensity: 'high',
      estimatedCO2TonsDay: Math.round(frp * 52.8),
      matchedFacility: null
    }
  };
}

describe('validateFirmsPayload', () => {
  it('accepts valid empty collections without metadata errors', () => {
    const res = validateFirmsPayload({
      type: 'FeatureCollection',
      features: [],
      metadata: { status: 'ok', count: 0 }
    });
    expect(res.ok).toBe(true);
  });

  it('rejects simulated fallback payloads and error metadata', () => {
    expect(
      validateFirmsPayload({
        type: 'FeatureCollection',
        features: [makeFeature()],
        metadata: { fallback: true }
      }).ok
    ).toBe(false);
    expect(
      validateFirmsPayload({
        type: 'FeatureCollection',
        features: [],
        metadata: {
          status: 'unavailable',
          error: 'FIRMS_MAP_KEY not configured'
        }
      }).ok
    ).toBe(false);
  });
});

describe('fetchFiresOnce', () => {
  beforeEach(() => {
    resetFireFetchForTest();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('caches a valid zero-detection live response in one request without falling back', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            type: 'FeatureCollection',
            features: [],
            metadata: {
              status: 'ok',
              source: 'VIIRS_SNPP_NRT',
              days: 2,
              observationDays: 2,
              fetchedAt: '2026-12-15T12:00:00.000Z',
              count: 0
            }
          }),
          { status: 200 }
        )
    );

    const t0 = Date.parse('2026-12-15T12:01:00.000Z');
    await fetchFiresOnce({ fetchImpl: fetchMock, nowMs: t0 });
    await fetchFiresOnce({
      fetchImpl: fetchMock,
      nowMs: t0 + 5 * 60 * 1000
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const state = useFireStore.getState();
    expect(state.fireData.features).toEqual([]);
    expect(state.fireDataSource).toBe('live');
    expect(state.fireDataStatus).toBe('live');
    expect(state.fireObservationDays).toBe(2);
    expect(state.fireLastSuccessfulAt?.toISOString()).toBe(
      '2026-12-15T12:00:00.000Z'
    );
    expect(state.error).toBeNull();
  });

  it('refuses legacy simulated snapshots when API is unconfigured (503)', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/firms')) {
        return new Response(
          JSON.stringify({
            type: 'FeatureCollection',
            features: [],
            metadata: {
              status: 'unavailable',
              error: 'FIRMS_MAP_KEY not configured',
              count: 0
            }
          }),
          { status: 503 }
        );
      }
      return new Response(
        JSON.stringify({
          type: 'FeatureCollection',
          features: [makeFeature(245)],
          metadata: { fallback: true, count: 1 }
        }),
        { status: 200 }
      );
    });

    await fetchFiresOnce({ fetchImpl: fetchMock });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const state = useFireStore.getState();
    expect(state.fireData.features).toEqual([]);
    expect(state.fireDataSource).toBe('unavailable');
    expect(state.fireDataStatus).toBe('unavailable');
    expect(state.error).toContain('Simulated FIRMS baseline');
  });

  it('loads valid non-simulated snapshot as snapshot (and marks stale if >24h old)', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/firms')) {
        return new Response(
          JSON.stringify({
            type: 'FeatureCollection',
            features: [],
            metadata: {
              status: 'unavailable',
              error: 'FIRMS_MAP_KEY not configured'
            }
          }),
          { status: 503 }
        );
      }
      return new Response(
        JSON.stringify({
          type: 'FeatureCollection',
          features: [makeFeature(180, '2026-12-13')],
          metadata: {
            status: 'ok',
            source: 'VIIRS_SNPP_NRT',
            observationDays: 2,
            fetchedAt: '2026-12-13T10:00:00.000Z',
            fallback: false
          }
        }),
        { status: 200 }
      );
    });

    await fetchFiresOnce({
      fetchImpl: fetchMock,
      nowMs: Date.parse('2026-12-15T12:00:00.000Z')
    });

    const state = useFireStore.getState();
    expect(state.fireData.features).toHaveLength(1);
    expect(state.fireDataSource).toBe('snapshot');
    expect(state.fireDataStatus).toBe('stale');
    expect(state.fireSourceLabel).toContain('saved snapshot');
  });

  it('handles malformed data and preserves last successful observation on failed refresh and recovers on retry', async () => {
    const fetchMock = vi
      .fn()
      // 1st call: valid live data
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            type: 'FeatureCollection',
            features: [makeFeature(200, '2026-12-15')],
            metadata: {
              status: 'ok',
              source: 'VIIRS_SNPP_NRT',
              fetchedAt: '2026-12-15T10:00:00.000Z'
            }
          }),
          { status: 200 }
        )
      )
      // 2nd call (force refresh): malformed API + failing snapshot
      .mockResolvedValueOnce(new Response('not-json', { status: 502 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ bad: true }), { status: 200 })
      )
      // 3rd call (retry recovery): valid live data again
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            type: 'FeatureCollection',
            features: [makeFeature(250, '2026-12-15')],
            metadata: {
              status: 'ok',
              source: 'VIIRS_SNPP_NRT',
              fetchedAt: '2026-12-15T13:00:00.000Z'
            }
          }),
          { status: 200 }
        )
      );

    await fetchFiresOnce({ fetchImpl: fetchMock });
    expect(useFireStore.getState().fireDataStatus).toBe('live');
    expect(useFireStore.getState().fireData.features[0].properties.frp).toBe(
      200
    );

    // Failed forced refresh preserves prior valid observation and marks stale
    await fetchFiresOnce({ force: true, fetchImpl: fetchMock });
    const staleState = useFireStore.getState();
    expect(staleState.fireDataStatus).toBe('stale');
    expect(staleState.fireData.features).toHaveLength(1);
    expect(staleState.fireData.features[0].properties.frp).toBe(200);
    expect(staleState.fireLastSuccessfulAt?.toISOString()).toBe(
      '2026-12-15T10:00:00.000Z'
    );
    expect(staleState.error).toContain('showing last successful observation');

    // Retry recovers back to live
    await fetchFiresOnce({ force: true, fetchImpl: fetchMock });
    const recovered = useFireStore.getState();
    expect(recovered.fireDataStatus).toBe('live');
    expect(recovered.fireData.features[0].properties.frp).toBe(250);
    expect(recovered.error).toBeNull();
  });
});
