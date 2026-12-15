import { describe, it, expect } from 'vitest';
import {
  buildUniqueAllEvents,
  conflictEvents,
  getEventsUpTo,
  getFacilityImpactStateUpTo,
  getRecentEventStats,
  getVisibleFacilityIds
} from './conflict-events';
import type { DailyEventCountsIndex } from '@/stores/events-store';
import { buildDailyEventCounts } from '../../../../scripts/headline-monitor.js';
import type { ConflictEvent } from './conflict-events';

function ev(
  id: string,
  date: string,
  title: string,
  extra: Partial<ConflictEvent> = {}
): ConflictEvent {
  return { id, date, title, category: 'escalation', description: '', ...extra };
}

describe('buildUniqueAllEvents', () => {
  it('drops duplicates with the same date and title (case-insensitive)', () => {
    const merged = buildUniqueAllEvents([
      ev('a', '2026-03-01', 'Strike hits refinery'),
      ev('b', '2026-03-01', 'strike hits REFINERY'),
      ev('c', '2026-03-02', 'Strike hits refinery')
    ]);
    expect(merged).toHaveLength(2);
  });

  it('suffixes ids when two kept events would share one', () => {
    const merged = buildUniqueAllEvents([
      ev('auto-x', '2026-03-01', 'First'),
      ev('auto-x', '2026-03-02', 'Second')
    ]);
    expect(merged.map((e) => e.id)).toEqual(['auto-x', 'auto-x-2026-03-02-2']);
  });

  it('sorts by date and then time', () => {
    const merged = buildUniqueAllEvents([
      ev('a', '2026-03-02', 'Later day'),
      ev('b', '2026-03-01', 'Early day, late time', { time: '23:00' }),
      ev('c', '2026-03-01', 'Early day, early time', { time: '01:00' })
    ]);
    expect(merged.map((e) => e.id)).toEqual(['c', 'b', 'a']);
  });
});

describe('timeline helpers over explicit arrays', () => {
  const events = [
    ev('a', '2026-03-01', 'One', { facilityId: 'ras-tanura' }),
    ev('b', '2026-03-05', 'Two'),
    ev('c', '2026-03-10', 'Three', { facilityId: 'kharg-island' })
  ];

  it('getEventsUpTo filters inclusively by date', () => {
    expect(getEventsUpTo(events, '2026-03-04').map((e) => e.id)).toEqual(['a']);
    expect(getEventsUpTo(events, '2026-03-05')).toHaveLength(2);
  });

  it('getVisibleFacilityIds collects facility links up to a date', () => {
    expect(getVisibleFacilityIds(events, '2026-03-09')).toEqual(
      new Set(['ras-tanura'])
    );
    expect(getVisibleFacilityIds(events, '2026-03-10').size).toBe(2);
  });

  it('ignores auto-headline mentions and standalone partial repairs when determining confirmed outages', () => {
    const timeline = [
      ev('auto-hormuz-mention', '2026-03-01', 'News discusses Ras Tanura', {
        facilityId: 'ras-tanura'
      }),
      ev('repair-without-hit', '2026-05-04', 'BAPCO completes maintenance', {
        facilityId: 'bapco-sitra',
        facilityEventType: 'partial_recovery',
        offlineSharePct: 50
      }),
      ev('kharg-hit', '2026-03-13', 'Kharg Island hit', {
        facilityId: 'kharg-island',
        facilityEventType: 'confirmed_outage',
        offlineSharePct: 100
      }),
      ev('ras-hit', '2026-05-10', 'Ras Tanura strike', {
        facilityId: 'ras-tanura',
        facilityEventType: 'confirmed_outage',
        offlineSharePct: 100
      }),
      ev('ras-repair', '2026-05-20', 'Ras Tanura half restored', {
        facilityId: 'ras-tanura',
        facilityEventType: 'partial_recovery',
        offlineSharePct: 50
      })
    ];

    const early = getFacilityImpactStateUpTo(timeline, '2026-05-05');
    expect(early.confirmedOutages.has('ras-tanura')).toBe(false);
    expect(early.confirmedOutages.has('bapco-sitra')).toBe(false);
    expect(early.confirmedOutages.has('kharg-island')).toBe(true);
    expect(early.mentionedIds.has('ras-tanura')).toBe(true);

    const late = getFacilityImpactStateUpTo(timeline, '2026-05-25');
    expect(late.confirmedOutages.get('ras-tanura')).toEqual({
      status: 'partial_recovery',
      offlineSharePct: 50
    });
  });

  it('keeps event counts and rolling windows identical before and after archive merge using dailyCounts index', () => {
    const hotAuto = [
      ev('auto-hot-1', '2026-11-18', 'Recent hot strike', {
        category: 'military_strike'
      }),
      ev('auto-hot-2', '2026-11-21', 'Recent diplomatic', {
        category: 'diplomatic'
      })
    ];
    const archivedAuto = [
      ev('auto-arch-1', '2026-11-01', 'Archived severe', {
        category: 'retaliation'
      }),
      ev('auto-arch-2', '2026-06-10', 'Old archived', {
        category: 'escalation'
      })
    ];

    const dailyCounts = buildDailyEventCounts(
      hotAuto,
      archivedAuto
    ) as unknown as DailyEventCountsIndex;
    const beforeArchive = buildUniqueAllEvents([...conflictEvents, ...hotAuto]);
    const afterArchive = buildUniqueAllEvents([
      ...conflictEvents,
      ...archivedAuto,
      ...hotAuto
    ]);

    const statsBefore = getRecentEventStats(
      beforeArchive,
      '2026-11-21',
      dailyCounts
    );
    const statsAfter = getRecentEventStats(
      afterArchive,
      '2026-11-21',
      dailyCounts
    );
    const fullScan = getRecentEventStats(afterArchive, '2026-11-21', null);

    expect(statsBefore).toEqual(statsAfter);
    expect(statsBefore).toEqual(fullScan);
  });
});
