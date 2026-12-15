'use client';

import { useEffect, useCallback } from 'react';
import {
  useFireStore,
  type FireDataStatus,
  type FireFeature,
  type FireGeoJSON
} from '@/stores/fire-store';
import { matchFacility } from '@/features/fires/data/curated-fires';
import { estimateCO2 } from '@/features/emissions/utils/emissions-model';

const REFRESH_INTERVAL = 30 * 60 * 1000; // 30 minutes
const STALE_SNAPSHOT_MS = 24 * 60 * 60 * 1000; // 24 hours

export interface FirmsPayload extends FireGeoJSON {
  metadata?: {
    status?: string;
    source?: string;
    days?: number;
    observationDays?: number;
    error?: string;
    fetchedAt?: string | null;
    fallback?: boolean;
    simulated?: boolean;
    count?: number;
  };
}

export interface FetchFiresOptions {
  force?: boolean;
  fetchImpl?: typeof fetch;
  nowMs?: number;
}

let inFlightFetch: Promise<void> | null = null;
let lastFetchedClientMs = 0;

export function resetFireFetchForTest() {
  inFlightFetch = null;
  lastFetchedClientMs = 0;
  useFireStore.setState({
    fireData: { type: 'FeatureCollection', features: [] },
    fireDataSource: null,
    fireDataStatus: 'idle',
    fireSourceLabel: null,
    fireObservationDays: null,
    fireLastSuccessfulAt: null,
    loading: false,
    error: null,
    lastUpdated: null
  });
}

function isValidFeature(f: unknown): f is FireFeature {
  if (!f || typeof f !== 'object') return false;
  const props = (f as { properties?: Record<string, unknown> }).properties;
  if (!props || typeof props !== 'object') return false;
  return (
    typeof props.latitude === 'number' &&
    Number.isFinite(props.latitude) &&
    typeof props.longitude === 'number' &&
    Number.isFinite(props.longitude) &&
    typeof props.frp === 'number' &&
    Number.isFinite(props.frp)
  );
}

export function validateFirmsPayload(
  payload: unknown
): { ok: true; data: FirmsPayload } | { ok: false; error: string } {
  if (!payload || typeof payload !== 'object') {
    return { ok: false, error: 'Invalid fire data payload' };
  }
  const candidate = payload as Partial<FirmsPayload>;
  if (
    candidate.type !== 'FeatureCollection' ||
    !Array.isArray(candidate.features)
  ) {
    return { ok: false, error: 'Invalid fire FeatureCollection shape' };
  }
  const meta = candidate.metadata;
  if (meta) {
    if (meta.fallback === true || meta.simulated === true) {
      return {
        ok: false,
        error: 'Simulated FIRMS baseline snapshots are disabled in production'
      };
    }
    if (meta.status === 'unavailable' || meta.status === 'error') {
      return {
        ok: false,
        error: meta.error || 'FIRMS feed unavailable'
      };
    }
    if (typeof meta.error === 'string' && meta.error.length > 0) {
      return { ok: false, error: meta.error };
    }
  }
  if (!candidate.features.every(isValidFeature)) {
    return { ok: false, error: 'Malformed fire detection feature' };
  }
  return { ok: true, data: candidate as FirmsPayload };
}

function enrichFireData(data: FirmsPayload): FireGeoJSON {
  return {
    type: 'FeatureCollection',
    features: data.features.map((f: FireFeature) => {
      const facility = matchFacility(
        f.properties.latitude,
        f.properties.longitude
      );
      const co2 = estimateCO2(f.properties.frp, facility?.facilityType || null);

      return {
        ...f,
        properties: {
          ...f.properties,
          estimatedCO2TonsDay: co2,
          matchedFacility: facility
            ? {
                id: facility.id,
                name: facility.name,
                facilityType: facility.facilityType,
                capacityBPD: facility.capacityBPD,
                country: facility.country,
                status: facility.status,
                newsSourceUrl: facility.newsSourceUrl,
                description: facility.description,
                percentGlobalCapacity: facility.percentGlobalCapacity
              }
            : null
        }
      };
    })
  };
}

function formatSourceLabel(
  sourceType: 'live' | 'snapshot',
  rawSource?: string
): string {
  const instrument = rawSource || 'VIIRS_SNPP_NRT';
  return sourceType === 'live'
    ? `NASA FIRMS ${instrument} (live)`
    : `NASA FIRMS ${instrument} (saved snapshot)`;
}

function parseTimestamp(
  raw: string | null | undefined,
  fallbackMs: number
): Date {
  if (raw) {
    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return new Date(fallbackMs);
}

export function fetchFiresOnce(
  forceOrOptions: boolean | FetchFiresOptions = false
): Promise<void> {
  const opts: FetchFiresOptions =
    typeof forceOrOptions === 'boolean'
      ? { force: forceOrOptions }
      : forceOrOptions;
  const force = opts.force ?? false;
  const fetchFn = opts.fetchImpl ?? globalThis.fetch;
  const nowMs = opts.nowMs ?? Date.now();

  const store = useFireStore.getState();
  const hasCachedObservation =
    store.fireDataStatus === 'live' || store.fireDataStatus === 'snapshot';
  const isFresh =
    !force &&
    lastFetchedClientMs > 0 &&
    nowMs - lastFetchedClientMs < REFRESH_INTERVAL &&
    hasCachedObservation;

  if (isFresh) return Promise.resolve();
  if (inFlightFetch) return inFlightFetch;

  store.setLoading(true);
  store.setError(null);

  inFlightFetch = (async () => {
    try {
      let validPayload: FirmsPayload | null = null;
      let resolvedSource: 'live' | 'snapshot' = 'snapshot';
      let liveError: string | null = null;

      try {
        const res = await fetchFn('/api/firms?days=2&source=VIIRS_SNPP_NRT');
        const json: unknown = await res.json().catch(() => null);
        const validation = validateFirmsPayload(json);
        if (res.ok && validation.ok) {
          validPayload = validation.data;
          resolvedSource = 'live';
        } else {
          liveError = !validation.ok
            ? validation.error
            : `Live FIRMS returned HTTP ${res.status}`;
        }
      } catch (err) {
        liveError =
          err instanceof Error ? err.message : 'Live FIRMS request failed';
      }

      if (!validPayload) {
        try {
          const fallbackRes = await fetchFn('/firms-latest.json');
          if (!fallbackRes.ok) {
            throw new Error(`Snapshot HTTP ${fallbackRes.status}`);
          }
          const snapJson: unknown = await fallbackRes.json();
          const snapValidation = validateFirmsPayload(snapJson);
          if (!snapValidation.ok) {
            throw new Error(snapValidation.error);
          }
          validPayload = snapValidation.data;
          resolvedSource = 'snapshot';
        } catch (snapErr) {
          const snapMsg =
            snapErr instanceof Error
              ? snapErr.message
              : 'Snapshot fetch failed';
          throw new Error(
            liveError ? `${liveError}; snapshot: ${snapMsg}` : snapMsg
          );
        }
      }

      const enriched = enrichFireData(validPayload);
      const updatedDate = parseTimestamp(
        validPayload.metadata?.fetchedAt,
        nowMs
      );
      const observationDays =
        validPayload.metadata?.observationDays ??
        validPayload.metadata?.days ??
        2;
      const isStaleSnapshot =
        resolvedSource === 'snapshot' &&
        nowMs - updatedDate.getTime() > STALE_SNAPSHOT_MS;
      const nextStatus: FireDataStatus =
        resolvedSource === 'live'
          ? 'live'
          : isStaleSnapshot
            ? 'stale'
            : 'snapshot';

      const latest = useFireStore.getState();
      latest.setFireData(enriched, resolvedSource);
      latest.setFireFetchMeta({
        status: nextStatus,
        source: resolvedSource,
        sourceLabel: formatSourceLabel(
          resolvedSource,
          validPayload.metadata?.source
        ),
        observationDays,
        lastUpdated: updatedDate,
        lastSuccessfulAt: updatedDate,
        error:
          resolvedSource === 'snapshot' && liveError
            ? `Live feed unavailable (${liveError}); showing saved snapshot`
            : null
      });
      lastFetchedClientMs = nowMs;
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Failed to fetch fire data';
      const latest = useFireStore.getState();
      if (latest.fireLastSuccessfulAt !== null) {
        // Preserve the last successful observation instead of blanking out
        latest.setFireFetchMeta({
          status: 'stale',
          error: `Refresh failed (${msg}); showing last successful observation`
        });
      } else {
        latest.setFireData(
          { type: 'FeatureCollection', features: [] },
          'unavailable'
        );
        latest.setFireFetchMeta({
          status: 'unavailable',
          source: 'unavailable',
          sourceLabel: 'Satellite feed unavailable',
          observationDays: null,
          error: msg
        });
      }
    } finally {
      useFireStore.getState().setLoading(false);
      inFlightFetch = null;
    }
  })();

  return inFlightFetch;
}

export function useFireData() {
  const refetch = useCallback(() => fetchFiresOnce(true), []);

  useEffect(() => {
    void fetchFiresOnce(false);
    const interval = setInterval(() => {
      void fetchFiresOnce(true);
    }, REFRESH_INTERVAL);
    return () => clearInterval(interval);
  }, []);

  return { refetch };
}
