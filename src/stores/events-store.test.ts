import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  useEventsStore,
  loadTimelineDataOnce,
  resetTimelineLoadForTest
} from './events-store';
import type { ConflictEvent } from '@/features/timeline/data/conflict-events';

function makeEvent(id: string, date: string, title = id): ConflictEvent {
  return {
    id,
    date,
    title,
    category: 'escalation',
    description: 'test'
  };
}

describe('events-store', () => {
  beforeEach(() => {
    resetTimelineLoadForTest();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('deduplicates concurrent StrictMode calls and transitions to ready', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) => {
        const url = String(input);
        if (url.includes('auto-events.json')) {
          return new Response(
            JSON.stringify([makeEvent('auto-1', '2026-11-10', 'Auto 1')]),
            { status: 200 }
          );
        }
        if (url.includes('auto-daily-stats.json')) {
          return new Response(
            JSON.stringify([
              makeEvent('auto-daily-2026-11-10', '2026-11-10', 'Daily')
            ]),
            { status: 200 }
          );
        }
        if (url.includes('auto-events-daily-counts.json')) {
          return new Response(
            JSON.stringify({
              schemaVersion: 1,
              countsByDate: { '2026-11-10': { total: 1, severe: 1 } }
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({
            regions: { gaza: { killed: 70000, asOf: '2025-06-15' } }
          }),
          { status: 200 }
        );
      });

    await Promise.all([loadTimelineDataOnce(), loadTimelineDataOnce()]);

    const state = useEventsStore.getState();
    expect(state.status).toBe('ready');
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(state.events.some((e) => e.id === 'auto-1')).toBe(true);
    expect(
      state.eventsWithTelemetry.some((e) => e.id === 'auto-daily-2026-11-10')
    ).toBe(true);
    expect(state.casualtyAnchors?.regions.gaza?.killed).toBe(70000);
    expect(state.dailyCounts?.countsByDate['2026-11-10']?.total).toBe(1);
    expect(state.datasets.autoEvents.status).toBe('ready');
    expect(state.datasets.dailyStats.status).toBe('ready');
    expect(state.datasets.casualtyAnchors.status).toBe('ready');
    expect(state.datasets.dailyCounts.status).toBe('ready');
  });

  it('marks store partial on single dataset 503 failure and recovers cleanly via retryFailedDatasets()', async () => {
    let failDaily = true;
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) => {
        const url = String(input);
        if (url.includes('auto-events.json')) {
          return new Response(
            JSON.stringify([makeEvent('auto-ok', '2026-11-10', 'Headline ok')]),
            { status: 200 }
          );
        }
        if (url.includes('auto-daily-stats.json')) {
          if (failDaily) {
            return new Response('Service Unavailable', { status: 503 });
          }
          return new Response(
            JSON.stringify([
              makeEvent(
                'auto-daily-2026-11-10',
                '2026-11-10',
                'Recovered telemetry'
              )
            ]),
            { status: 200 }
          );
        }
        if (url.includes('auto-events-daily-counts.json')) {
          return new Response(
            JSON.stringify({ schemaVersion: 1, countsByDate: {} }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({
            regions: { gaza: { killed: 60328, asOf: '2025-06-15' } }
          }),
          { status: 200 }
        );
      });

    await loadTimelineDataOnce();

    let state = useEventsStore.getState();
    expect(state.status).toBe('partial');
    expect(state.datasets.autoEvents.status).toBe('ready');
    expect(state.datasets.casualtyAnchors.status).toBe('ready');
    expect(state.datasets.dailyStats.status).toBe('error');
    expect(state.datasets.dailyStats.error).toContain('HTTP 503');
    expect(state.events.some((e) => e.id === 'auto-ok')).toBe(true);

    // Retry only the failed dataset without duplicating already-loaded headlines
    failDaily = false;
    await useEventsStore.getState().retryFailedDatasets();

    state = useEventsStore.getState();
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(state.status).toBe('ready');
    expect(state.error).toBeNull();
    expect(state.datasets.dailyStats.status).toBe('ready');
    expect(state.events.filter((e) => e.id === 'auto-ok')).toHaveLength(1);
    expect(
      state.eventsWithTelemetry.filter((e) => e.id === 'auto-daily-2026-11-10')
    ).toHaveLength(1);
  });

  it('rejects malformed payloads at boundary and counts minor invalid rows', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('auto-events.json')) {
        // 2 valid + 1 malformed (<50% invalid) -> keeps valid and tracks rejectedCount
        return new Response(
          JSON.stringify([
            makeEvent('auto-v1', '2026-11-01', 'Valid 1'),
            makeEvent('auto-v2', '2026-11-02', 'Valid 2'),
            { id: '', date: 'bad-date', title: 'Invalid row' }
          ]),
          { status: 200 }
        );
      }
      if (url.includes('auto-daily-stats.json')) {
        // Majority malformed -> throws error
        return new Response(JSON.stringify([{ bad: true }, { alsoBad: 1 }]), {
          status: 200
        });
      }
      if (url.includes('auto-events-daily-counts.json')) {
        return new Response(
          JSON.stringify({ schemaVersion: 1, countsByDate: {} }),
          { status: 200 }
        );
      }
      // Malformed anchors object (missing regions)
      return new Response(JSON.stringify({ wrong: true }), { status: 200 });
    });

    await loadTimelineDataOnce();

    const state = useEventsStore.getState();
    expect(state.status).toBe('partial');
    expect(state.datasets.autoEvents.status).toBe('ready');
    expect(state.datasets.autoEvents.rejectedCount).toBe(1);
    expect(state.datasets.dailyStats.status).toBe('error');
    expect(state.datasets.casualtyAnchors.status).toBe('error');
  });

  it('replaces source buckets cleanly on refreshTimelineData without accumulating deleted items', async () => {
    let phase = 1;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('auto-events.json')) {
        return new Response(
          JSON.stringify(
            phase === 1
              ? [makeEvent('auto-ephemeral', '2026-11-01', 'Temp headline')]
              : [makeEvent('auto-fresh', '2026-11-02', 'Fresh headline')]
          ),
          { status: 200 }
        );
      }
      if (url.includes('auto-daily-stats.json')) {
        return new Response('[]', { status: 200 });
      }
      if (url.includes('auto-events-daily-counts.json')) {
        return new Response(
          JSON.stringify({ schemaVersion: 1, countsByDate: {} }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          regions: { gaza: { killed: 60328, asOf: '2025-06-15' } }
        }),
        { status: 200 }
      );
    });

    await loadTimelineDataOnce();
    expect(
      useEventsStore.getState().events.some((e) => e.id === 'auto-ephemeral')
    ).toBe(true);

    phase = 2;
    await useEventsStore.getState().refreshTimelineData();

    const events = useEventsStore.getState().events;
    expect(events.some((e) => e.id === 'auto-ephemeral')).toBe(false);
    expect(events.some((e) => e.id === 'auto-fresh')).toBe(true);
  });

  it('supports selective dataset loading without fetching unused headline payloads', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) => {
        const url = String(input);
        if (url.includes('auto-daily-stats.json')) {
          return new Response('[]', { status: 200 });
        }
        return new Response(
          JSON.stringify({
            regions: { gaza: { killed: 60328, asOf: '2025-06-15' } }
          }),
          { status: 200 }
        );
      });

    await loadTimelineDataOnce({
      datasets: ['dailyStats', 'casualtyAnchors']
    });

    const requestedUrls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(requestedUrls.some((u) => u.includes('auto-events.json'))).toBe(
      false
    );
    expect(useEventsStore.getState().status).toBe('ready');
    expect(useEventsStore.getState().datasets.autoEvents.status).toBe('idle');
  });

  it('does not clobber hydrate() when loadArchive() resolves after hydrate()', async () => {
    let resolveArchive!: (res: Response) => void;
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = String(input);
      if (url.includes('auto-events-archive.json')) {
        return new Promise<Response>((resolve) => {
          resolveArchive = resolve;
        });
      }
      return Promise.resolve(new Response('[]', { status: 200 }));
    });

    const archivePromise = useEventsStore.getState().loadArchive();

    // Hydrate arrives while archive fetch is still in flight
    useEventsStore
      .getState()
      .hydrate(
        [makeEvent('auto-hot', '2026-11-12', 'Hot event')],
        [makeEvent('auto-daily-2026-11-12', '2026-11-12', 'Daily telemetry')],
        null
      );

    resolveArchive(
      new Response(
        JSON.stringify([makeEvent('auto-old', '2026-04-01', 'Archived event')]),
        { status: 200 }
      )
    );
    await archivePromise;

    const state = useEventsStore.getState();
    expect(state.archiveLoaded).toBe(true);
    expect(state.events.some((e) => e.id === 'auto-hot')).toBe(true);
    expect(state.events.some((e) => e.id === 'auto-old')).toBe(true);
    expect(
      state.eventsWithTelemetry.some((e) => e.id === 'auto-daily-2026-11-12')
    ).toBe(true);
  });

  it('allows retrying loadArchive() after a transient failure alongside core retry', async () => {
    let failArchive = true;
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) => {
        const url = String(input);
        if (url.includes('auto-events-archive.json')) {
          if (failArchive) throw new Error('offline');
          return new Response(
            JSON.stringify([makeEvent('auto-retry', '2026-05-01', 'Retry ok')]),
            { status: 200 }
          );
        }
        return new Response('[]', { status: 200 });
      });

    await useEventsStore.getState().loadArchive();
    expect(useEventsStore.getState().archiveLoaded).toBe(false);
    expect(useEventsStore.getState().archiveError).toBe('offline');
    expect(useEventsStore.getState().datasets.archive.status).toBe('error');

    failArchive = false;
    await useEventsStore.getState().retryFailedDatasets();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(useEventsStore.getState().archiveLoaded).toBe(true);
    expect(
      useEventsStore.getState().events.some((e) => e.id === 'auto-retry')
    ).toBe(true);
  });
});
