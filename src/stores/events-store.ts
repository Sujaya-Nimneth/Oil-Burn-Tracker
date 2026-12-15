'use client';

import { useEffect } from 'react';
import { create } from 'zustand';
import {
  conflictEvents,
  buildUniqueAllEvents,
  type ConflictEvent,
  type CasualtyAnchors
} from '@/features/timeline/data/conflict-events';

// ═══ TIMELINE EVENT STORE ═══
//
// Curated events (conflict-events.ts) are bundled with the app and available
// synchronously. Runtime JSON datasets are fetched lazily and stored in separate
// source buckets so refreshes or retries cleanly replace only their source
// without accumulating deleted or stale entries or clobbering concurrent loads.

export type CoreDatasetKey =
  'autoEvents' | 'dailyStats' | 'casualtyAnchors' | 'dailyCounts';
export type DatasetKey = CoreDatasetKey | 'archive';

export interface DailyEventCountEntry {
  total: number;
  severe: number;
  byCategory?: Record<string, number>;
}

export interface DailyEventCountsIndex {
  schemaVersion: number;
  generatedAt?: string;
  countsByDate: Record<string, DailyEventCountEntry>;
}

export interface DatasetLoadState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  loadedAt: string | null;
  version: string | null;
  error: string | null;
  rejectedCount: number;
}

export type StoreStatus = 'idle' | 'loading' | 'ready' | 'partial' | 'error';

const DATASET_LABELS: Record<DatasetKey, string> = {
  autoEvents: 'Automated headlines',
  dailyStats: 'Daily casualty telemetry',
  casualtyAnchors: 'Registry casualty anchors',
  archive: 'Event archive',
  dailyCounts: 'Daily event counts index'
};

export const DEFAULT_CORE_DATASETS: readonly CoreDatasetKey[] = [
  'autoEvents',
  'dailyStats',
  'casualtyAnchors',
  'dailyCounts'
];

function createEmptyDatasetState(): DatasetLoadState {
  return {
    status: 'idle',
    loadedAt: null,
    version: null,
    error: null,
    rejectedCount: 0
  };
}

function createInitialDatasets(): Record<DatasetKey, DatasetLoadState> {
  return {
    autoEvents: createEmptyDatasetState(),
    dailyStats: createEmptyDatasetState(),
    casualtyAnchors: createEmptyDatasetState(),
    archive: createEmptyDatasetState(),
    dailyCounts: createEmptyDatasetState()
  };
}

const VALID_ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function isValidConflictEvent(raw: unknown): raw is ConflictEvent {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const r = raw as Record<string, unknown>;
  return (
    typeof r.id === 'string' &&
    r.id.trim().length > 0 &&
    typeof r.date === 'string' &&
    VALID_ISO_DATE.test(r.date) &&
    typeof r.title === 'string' &&
    r.title.trim().length > 0 &&
    typeof r.category === 'string' &&
    r.category.trim().length > 0
  );
}

export function isValidCasualtyAnchors(raw: unknown): raw is CasualtyAnchors {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const r = raw as Record<string, unknown>;
  if (!r.regions || typeof r.regions !== 'object' || Array.isArray(r.regions)) {
    return false;
  }
  const regionEntries = Object.values(r.regions as Record<string, unknown>);
  if (regionEntries.length === 0) return false;
  for (const reg of regionEntries) {
    if (!reg || typeof reg !== 'object' || Array.isArray(reg)) return false;
    const obj = reg as Record<string, unknown>;
    if (
      typeof obj.killed !== 'number' ||
      !Number.isFinite(obj.killed) ||
      obj.killed < 0
    ) {
      return false;
    }
    if (typeof obj.asOf !== 'string') return false;
  }
  return true;
}

export function isValidDailyCountsIndex(
  raw: unknown
): raw is DailyEventCountsIndex {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const r = raw as Record<string, unknown>;
  if (
    typeof r.schemaVersion !== 'number' ||
    !r.countsByDate ||
    typeof r.countsByDate !== 'object' ||
    Array.isArray(r.countsByDate)
  ) {
    return false;
  }
  return true;
}

function validateEventArray(
  url: string,
  parsed: unknown
): {
  items: ConflictEvent[];
  rejectedCount: number;
} {
  if (!Array.isArray(parsed)) {
    throw new Error(`${url} returned non-array JSON`);
  }
  const valid: ConflictEvent[] = [];
  for (const item of parsed) {
    if (isValidConflictEvent(item)) {
      valid.push(item);
    }
  }
  const rejectedCount = parsed.length - valid.length;
  if (parsed.length > 0 && rejectedCount > parsed.length * 0.5) {
    throw new Error(
      `${url} rejected ${rejectedCount}/${parsed.length} malformed records`
    );
  }
  return { items: valid, rejectedCount };
}

function oldestDate(events: readonly ConflictEvent[]): string | null {
  let min: string | null = null;
  for (const e of events) {
    if (min === null || e.date < min) min = e.date;
  }
  return min;
}

function combineEvents(
  autoRaw: readonly ConflictEvent[],
  archiveRaw: readonly ConflictEvent[],
  dailyRaw: readonly ConflictEvent[]
): { events: ConflictEvent[]; eventsWithTelemetry: ConflictEvent[] } {
  const events = buildUniqueAllEvents([
    ...conflictEvents,
    ...archiveRaw,
    ...autoRaw
  ]);
  const eventsWithTelemetry = buildUniqueAllEvents([...events, ...dailyRaw]);
  return { events, eventsWithTelemetry };
}

const CORE_KEYS: readonly CoreDatasetKey[] = [
  'autoEvents',
  'dailyStats',
  'casualtyAnchors',
  'dailyCounts'
];

function deriveAggregateStatus(
  datasets: Record<DatasetKey, DatasetLoadState>
): { status: StoreStatus; error: string | null } {
  let readyCount = 0;
  let errorCount = 0;
  let loadingCount = 0;
  const errors: string[] = [];

  for (const key of CORE_KEYS) {
    const ds = datasets[key];
    if (ds.status === 'ready') readyCount++;
    else if (ds.status === 'error') {
      errorCount++;
      if (ds.error) {
        errors.push(`${DATASET_LABELS[key]}: ${ds.error}`);
      }
    } else if (ds.status === 'loading') {
      loadingCount++;
    }
  }

  const errorSummary = errors.length > 0 ? errors.join('; ') : null;

  if (loadingCount > 0 && readyCount === 0 && errorCount === 0) {
    return { status: 'loading', error: null };
  }
  if (errorCount > 0 && readyCount > 0) {
    return { status: 'partial', error: errorSummary };
  }
  if (errorCount > 0 && loadingCount === 0 && readyCount === 0) {
    return { status: 'error', error: errorSummary };
  }
  if (readyCount > 0) {
    return { status: 'ready', error: null };
  }
  if (loadingCount > 0) {
    return { status: 'loading', error: null };
  }
  return { status: 'idle', error: null };
}

interface EventsStore {
  /** Raw source buckets for clean replacement without accumulation */
  autoEventsRaw: ConflictEvent[];
  archiveEventsRaw: ConflictEvent[];
  dailyStatsRaw: ConflictEvent[];
  /** Curated + auto events, deduped and sorted (no daily telemetry). */
  events: ConflictEvent[];
  /** events + daily casualty telemetry entries (for cumulative totals). */
  eventsWithTelemetry: ConflictEvent[];
  /** Registry casualty anchors (public/casualty-anchors.json) or null. */
  casualtyAnchors: CasualtyAnchors | null;
  /** Compact daily event count index (public/auto-events-daily-counts.json) or null. */
  dailyCounts: DailyEventCountsIndex | null;
  /** Oldest date in the loaded auto events; scrubbing past it needs the archive. */
  archiveStartDate: string | null;
  archiveLoaded: boolean;
  archiveLoading: boolean;
  archiveError: string | null;
  status: StoreStatus;
  error: string | null;
  datasets: Record<DatasetKey, DatasetLoadState>;
  beginLoad: (keys?: readonly CoreDatasetKey[]) => void;
  applyDatasetSuccess: (
    key: DatasetKey,
    payload: unknown,
    meta: { loadedAt: string; version: string | null; rejectedCount: number }
  ) => void;
  applyDatasetFailure: (key: DatasetKey, error: string) => void;
  hydrate: (
    autoEvents: ConflictEvent[],
    dailyStats: ConflictEvent[],
    anchors: CasualtyAnchors | null
  ) => void;
  fail: (error: string) => void;
  loadArchive: (options?: { force?: boolean }) => Promise<void>;
  retryFailedDatasets: () => Promise<void>;
  refreshTimelineData: () => Promise<void>;
}

const CURATED_ONLY = buildUniqueAllEvents(conflictEvents);

const inFlightByDataset: Partial<Record<DatasetKey, Promise<void>>> = {};
let lastRefreshCheckMs = 0;
const REFRESH_COOLDOWN_MS = 10 * 60 * 1000;

export function resetTimelineLoadForTest() {
  for (const key of Object.keys(inFlightByDataset) as DatasetKey[]) {
    delete inFlightByDataset[key];
  }
  lastRefreshCheckMs = 0;
  useEventsStore.setState({
    autoEventsRaw: [],
    archiveEventsRaw: [],
    dailyStatsRaw: [],
    events: CURATED_ONLY,
    eventsWithTelemetry: CURATED_ONLY,
    casualtyAnchors: null,
    dailyCounts: null,
    archiveStartDate: null,
    archiveLoaded: false,
    archiveLoading: false,
    archiveError: null,
    status: 'idle',
    error: null,
    datasets: createInitialDatasets()
  });
}

async function fetchDatasetPayload(key: DatasetKey): Promise<{
  payload: unknown;
  version: string | null;
  rejectedCount: number;
}> {
  const urlMap: Record<DatasetKey, string> = {
    autoEvents: '/auto-events.json',
    dailyStats: '/auto-daily-stats.json',
    casualtyAnchors: '/casualty-anchors.json',
    archive: '/auto-events-archive.json',
    dailyCounts: '/auto-events-daily-counts.json'
  };
  const url = urlMap[key];
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`${url} returned HTTP ${res.status}`);
  }
  const parsed: unknown = await res.json();
  const headerVersion =
    res.headers?.get('etag') || res.headers?.get('last-modified') || null;

  if (key === 'casualtyAnchors') {
    if (!isValidCasualtyAnchors(parsed)) {
      throw new Error(`${url} returned invalid casualty anchor structure`);
    }
    const version =
      (parsed as CasualtyAnchors & { datasetVersion?: string })
        .datasetVersion ||
      parsed.generatedAt ||
      headerVersion;
    return { payload: parsed, version, rejectedCount: 0 };
  }

  if (key === 'dailyCounts') {
    if (!isValidDailyCountsIndex(parsed)) {
      throw new Error(`${url} returned invalid daily counts index`);
    }
    return {
      payload: parsed,
      version: parsed.generatedAt || headerVersion,
      rejectedCount: 0
    };
  }

  const { items, rejectedCount } = validateEventArray(url, parsed);
  const lastVersion = items.at(-1)?.date || headerVersion;
  return { payload: items, version: lastVersion, rejectedCount };
}

export const useEventsStore = create<EventsStore>((set, get) => ({
  autoEventsRaw: [],
  archiveEventsRaw: [],
  dailyStatsRaw: [],
  events: CURATED_ONLY,
  eventsWithTelemetry: CURATED_ONLY,
  casualtyAnchors: null,
  dailyCounts: null,
  archiveStartDate: null,
  archiveLoaded: false,
  archiveLoading: false,
  archiveError: null,
  status: 'idle',
  error: null,
  datasets: createInitialDatasets(),

  beginLoad: (keys = DEFAULT_CORE_DATASETS) => {
    set((state) => {
      const datasets = { ...state.datasets };
      for (const key of keys) {
        datasets[key] = {
          ...datasets[key],
          status: 'loading',
          error: null
        };
      }
      const derived = deriveAggregateStatus(datasets);
      return { datasets, status: derived.status, error: derived.error };
    });
  },

  applyDatasetSuccess: (key, payload, meta) => {
    set((state) => {
      let autoEventsRaw = state.autoEventsRaw;
      let archiveEventsRaw = state.archiveEventsRaw;
      let dailyStatsRaw = state.dailyStatsRaw;
      let casualtyAnchors = state.casualtyAnchors;
      let dailyCounts = state.dailyCounts;
      let archiveStartDate = state.archiveStartDate;
      let archiveLoaded = state.archiveLoaded;
      let archiveLoading = state.archiveLoading;
      let archiveError = state.archiveError;

      if (key === 'autoEvents') {
        autoEventsRaw = payload as ConflictEvent[];
        archiveStartDate = oldestDate(autoEventsRaw);
      } else if (key === 'dailyStats') {
        dailyStatsRaw = payload as ConflictEvent[];
      } else if (key === 'archive') {
        archiveEventsRaw = payload as ConflictEvent[];
        archiveLoaded = true;
        archiveLoading = false;
        archiveError = null;
      } else if (key === 'casualtyAnchors') {
        casualtyAnchors = payload as CasualtyAnchors;
      } else if (key === 'dailyCounts') {
        dailyCounts = payload as DailyEventCountsIndex;
      }

      const { events, eventsWithTelemetry } = combineEvents(
        autoEventsRaw,
        archiveEventsRaw,
        dailyStatsRaw
      );

      const datasets = {
        ...state.datasets,
        [key]: {
          status: 'ready' as const,
          loadedAt: meta.loadedAt,
          version: meta.version,
          error: null,
          rejectedCount: meta.rejectedCount
        }
      };

      const derived = deriveAggregateStatus(datasets);
      return {
        autoEventsRaw,
        archiveEventsRaw,
        dailyStatsRaw,
        events,
        eventsWithTelemetry,
        casualtyAnchors,
        dailyCounts,
        archiveStartDate,
        archiveLoaded,
        archiveLoading,
        archiveError,
        datasets,
        status: derived.status,
        error: derived.error
      };
    });
  },

  applyDatasetFailure: (key, error) => {
    set((state) => {
      const datasets = {
        ...state.datasets,
        [key]: {
          ...state.datasets[key],
          status: 'error' as const,
          error
        }
      };
      const derived = deriveAggregateStatus(datasets);
      return {
        datasets,
        ...(key === 'archive'
          ? { archiveLoaded: false, archiveLoading: false, archiveError: error }
          : {}),
        status: derived.status,
        error: derived.error
      };
    });
  },

  hydrate: (autoEvents, dailyStats, anchors) => {
    const now = new Date().toISOString();
    const state = get();
    const archiveEventsRaw = state.archiveEventsRaw;
    const { events, eventsWithTelemetry } = combineEvents(
      autoEvents,
      archiveEventsRaw,
      dailyStats
    );
    const datasets: Record<DatasetKey, DatasetLoadState> = {
      ...state.datasets,
      autoEvents: {
        status: 'ready',
        loadedAt: now,
        version: autoEvents.at(-1)?.date ?? null,
        error: null,
        rejectedCount: 0
      },
      dailyStats: {
        status: 'ready',
        loadedAt: now,
        version: dailyStats.at(-1)?.date ?? null,
        error: null,
        rejectedCount: 0
      },
      casualtyAnchors: {
        status: anchors ? 'ready' : state.datasets.casualtyAnchors.status,
        loadedAt: anchors ? now : state.datasets.casualtyAnchors.loadedAt,
        version: anchors?.generatedAt ?? state.datasets.casualtyAnchors.version,
        error: null,
        rejectedCount: 0
      }
    };
    const derived = deriveAggregateStatus(datasets);
    set({
      autoEventsRaw: autoEvents,
      dailyStatsRaw: dailyStats,
      events,
      eventsWithTelemetry,
      casualtyAnchors: anchors,
      archiveStartDate: oldestDate(autoEvents),
      datasets,
      status: derived.status,
      error: derived.error
    });
  },

  fail: (error) => set({ status: 'error', error }),

  loadArchive: async (options = {}) => {
    const initial = get();
    if (!options.force && (initial.archiveLoaded || initial.archiveLoading)) {
      if (inFlightByDataset.archive) return inFlightByDataset.archive;
      return;
    }
    if (inFlightByDataset.archive) return inFlightByDataset.archive;

    set((state) => ({
      archiveLoading: true,
      archiveError: null,
      datasets: {
        ...state.datasets,
        archive: {
          ...state.datasets.archive,
          status: 'loading',
          error: null
        }
      }
    }));

    const promise = (async () => {
      try {
        const result = await fetchDatasetPayload('archive');
        get().applyDatasetSuccess('archive', result.payload, {
          loadedAt: new Date().toISOString(),
          version: result.version,
          rejectedCount: result.rejectedCount
        });
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Failed to load event archive';
        get().applyDatasetFailure('archive', msg);
      } finally {
        delete inFlightByDataset.archive;
      }
    })();

    inFlightByDataset.archive = promise;
    return promise;
  },

  retryFailedDatasets: async () => {
    const { datasets, archiveError } = get();
    const coreToRetry = CORE_KEYS.filter((k) => datasets[k].status === 'error');
    const tasks: Promise<void>[] = [];
    if (coreToRetry.length > 0) {
      tasks.push(loadTimelineDataOnce({ datasets: coreToRetry, force: true }));
    }
    if (datasets.archive.status === 'error' || archiveError) {
      tasks.push(get().loadArchive({ force: true }));
    }
    await Promise.all(tasks);
  },

  refreshTimelineData: async () => {
    const { datasets, archiveLoaded } = get();
    const activeCore = CORE_KEYS.filter(
      (k) => datasets[k].status === 'ready' || datasets[k].status === 'error'
    );
    const tasks: Promise<void>[] = [];
    if (activeCore.length > 0) {
      tasks.push(loadTimelineDataOnce({ datasets: activeCore, force: true }));
    }
    if (archiveLoaded || datasets.archive.status === 'error') {
      tasks.push(get().loadArchive({ force: true }));
    }
    await Promise.all(tasks);
  }
}));

async function loadSingleCoreDataset(
  key: CoreDatasetKey,
  force = false
): Promise<void> {
  const existing = useEventsStore.getState().datasets[key];
  if (!force && existing.status === 'ready') return;
  if (inFlightByDataset[key]) return inFlightByDataset[key];

  useEventsStore.getState().beginLoad([key]);
  const promise = (async () => {
    try {
      const result = await fetchDatasetPayload(key);
      useEventsStore.getState().applyDatasetSuccess(key, result.payload, {
        loadedAt: new Date().toISOString(),
        version: result.version,
        rejectedCount: result.rejectedCount
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : `Failed to load ${key}`;
      useEventsStore.getState().applyDatasetFailure(key, msg);
    } finally {
      delete inFlightByDataset[key];
    }
  })();

  inFlightByDataset[key] = promise;
  return promise;
}

export function loadTimelineDataOnce(
  options: {
    datasets?: readonly CoreDatasetKey[];
    force?: boolean;
  } = {}
): Promise<void> {
  const requested = options.datasets ?? DEFAULT_CORE_DATASETS;
  const uniqueKeys = [...new Set(requested)];
  return Promise.all(
    uniqueKeys.map((key) => loadSingleCoreDataset(key, Boolean(options.force)))
  ).then(() => undefined);
}

/**
 * Fetches requested runtime timeline datasets once per session and hydrates
 * the store. Refreshes cleanly on bounded visibility intervals when returning
 * to a long-lived tab.
 */
export function useTimelineData(
  datasets: readonly CoreDatasetKey[] = DEFAULT_CORE_DATASETS
) {
  const datasetsKey = datasets.join(',');

  useEffect(() => {
    const requested = datasetsKey
      .split(',')
      .filter(Boolean) as CoreDatasetKey[];
    lastRefreshCheckMs = Date.now();
    void loadTimelineDataOnce({ datasets: requested });

    if (typeof document === 'undefined') return;
    const onVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (now - lastRefreshCheckMs < REFRESH_COOLDOWN_MS) return;
      lastRefreshCheckMs = now;
      void useEventsStore.getState().refreshTimelineData();
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [datasetsKey]);
}
