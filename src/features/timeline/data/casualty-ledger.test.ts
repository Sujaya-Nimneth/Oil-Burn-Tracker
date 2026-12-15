import { describe, it, expect } from 'vitest';
import {
  conflictEvents,
  getCasualtiesUpTo,
  theaterOf,
  type CasualtyAnchors,
  type ConflictEvent
} from './conflict-events';
import { getInfrastructureDamageByCountry } from '@/features/fires/data/curated-fires';

function ev(
  id: string,
  date: string,
  extra: Partial<ConflictEvent> = {}
): ConflictEvent {
  return {
    id,
    date,
    title: id,
    category: 'military_strike',
    description: '',
    ...extra
  };
}

const ANCHORS: CasualtyAnchors = {
  schemaVersion: 2,
  regions: {
    gaza: {
      killed: 60328,
      asOf: '2025-06-15',
      undatedCount: 12507,
      observations: [
        { date: '2023-10-24', killed: 12264, sourceType: 'moh_list' },
        { date: '2025-06-15', killed: 60328, sourceType: 'moh_list' }
      ]
    },
    west_bank: {
      killed: 1134,
      asOf: '2026-11-30',
      observations: [
        { date: '2026-09-28', killed: 1127, sourceType: 'verified' },
        { date: '2026-10-12', killed: 1132, sourceType: 'verified' },
        { date: '2026-11-30', killed: 1134, sourceType: 'verified' }
      ]
    }
  }
};

describe('theater attribution & Oct 7 reconciliation', () => {
  it('attributes October 7 curated events to 1,139 for Israel and 230 for Gaza', () => {
    const oct7Ledger = getCasualtiesUpTo(conflictEvents, null, '2023-10-07');
    expect(oct7Ledger.byTheater.israel.killed).toBe(1139);
    expect(oct7Ledger.byTheater.gaza.killed).toBe(230);
  });

  it('attributes Sderot (oct7-sderot) to Israel rather than Saudi Arabia in country damage', () => {
    const sderot = conflictEvents.find((e) => e.id === 'oct7-sderot')!;
    const damage = getInfrastructureDamageByCountry(new Set(), '2023-10-07', [
      sderot
    ]);
    const israel = damage.find((d) => d.country === 'Israel');
    const saudi = damage.find((d) => d.country === 'Saudi Arabia');
    expect(israel?.events).toBe(1);
    expect(israel?.casualties.killed).toBe(53);
    expect(saudi?.events).toBe(0);
    expect(saudi?.casualties.killed).toBe(0);
  });

  it('routes events with a facility to the facility country theater', () => {
    expect(
      theaterOf(ev('kharg', '2026-03-13', { facilityId: 'kharg-island' }))
    ).toBe('iran');
    expect(
      theaterOf(ev('raslaffan', '2026-03-18', { facilityId: 'ras-laffan' }))
    ).toBe('gulf');
  });

  it('classifies coordinate-only events into tight non-overlapping boxes and leaves unknown unattributed', () => {
    expect(theaterOf(ev('g1', '2024-01-01', { lat: 31.4, lng: 34.4 }))).toBe(
      'gaza'
    );
    expect(theaterOf(ev('wb1', '2024-01-01', { lat: 32.2, lng: 35.25 }))).toBe(
      'west_bank'
    );
    expect(theaterOf(ev('lb1', '2024-01-01', { lat: 33.9, lng: 35.5 }))).toBe(
      'lebanon'
    );
    expect(theaterOf(ev('ta1', '2024-01-01', { lat: 32.08, lng: 34.78 }))).toBe(
      'israel'
    );
    expect(theaterOf(ev('ye1', '2024-01-01', { lat: 15.3, lng: 44.2 }))).toBe(
      'yemen'
    );
    expect(theaterOf(ev('teh', '2024-01-01', { lat: 35.7, lng: 51.4 }))).toBe(
      'iran'
    );
    expect(theaterOf(ev('no-loc', '2024-01-01'))).toBe('other');
  });
});

describe('casualty ledger', () => {
  const events: ConflictEvent[] = [
    ev('gaza-event', '2024-02-01', {
      region: 'gaza',
      casualties: { killed: 100 }
    }),
    ev('ir-event', '2026-04-01', {
      region: 'iran',
      responsibleParty: 'Israeli / US Coalition — Iran',
      casualties: { killed: 40 }
    }),
    ev('auto-daily-2026-12-01', '2026-12-01', {
      lat: 31.0,
      lng: 46.0,
      casualties: { killed: 60 }
    })
  ];

  it('splits documented from estimated and tracks undated registry records separately', () => {
    const r = getCasualtiesUpTo(events, ANCHORS, '2026-12-02');
    expect(r.byTheater.gaza.killed).toBe(60328);
    expect(r.byTheater.west_bank.killed).toBe(1134);
    expect(r.byTheater.iran.killed).toBe(40);
    expect(r.undatedRegistryRecords).toBe(12507);
    expect(r.estimatedKilled).toBe(60);
    expect(r.overlappingEstimatedKilled).toBe(0);
    expect(r.documentedKilled).toBe(60328 + 1134 + 40);
    expect(r.totalKilled).toBe(60328 + 1134 + 40 + 60);
  });

  it('selects the latest eligible observation before, on, and after each coverage boundary', () => {
    // Before first Gaza observation (2023-10-24) -> curated sum only
    const oct23 = getCasualtiesUpTo(events, ANCHORS, '2023-10-23');
    expect(oct23.byTheater.gaza.killed).toBe(0);

    // On first Gaza observation (2023-10-24) -> 12,264
    const oct24 = getCasualtiesUpTo(events, ANCHORS, '2023-10-24');
    expect(oct24.byTheater.gaza.killed).toBe(12264);

    // Between Gaza observations (2025-06-14) -> still 12,264
    const jun14 = getCasualtiesUpTo(events, ANCHORS, '2025-06-14');
    expect(jun14.byTheater.gaza.killed).toBe(12264);

    // On second Gaza observation (2025-06-15) -> 60,328
    const jun15 = getCasualtiesUpTo(events, ANCHORS, '2025-06-15');
    expect(jun15.byTheater.gaza.killed).toBe(60328);
  });

  it('leaves earlier dates like Nov 1 unchanged when a later West Bank observation is added', () => {
    const nov1Before = getCasualtiesUpTo(events, ANCHORS, '2026-11-01');
    const extendedAnchors: CasualtyAnchors = {
      ...ANCHORS,
      regions: {
        ...ANCHORS.regions,
        west_bank: {
          killed: 1200,
          asOf: '2026-12-10',
          observations: [
            ...(ANCHORS.regions.west_bank?.observations ?? []),
            { date: '2026-12-10', killed: 1200, sourceType: 'verified' }
          ]
        }
      }
    };
    const nov1After = getCasualtiesUpTo(events, extendedAnchors, '2026-11-01');
    expect(nov1Before.byTheater.west_bank.killed).toBe(1132);
    expect(nov1After.byTheater.west_bank.killed).toBe(1132);
    expect(nov1After.documentedKilled).toBe(nov1Before.documentedKilled);
  });

  it('flags explicit revised observations when applied', () => {
    const revAnchors: CasualtyAnchors = {
      regions: {
        west_bank: {
          killed: 503,
          asOf: '2024-01-03',
          observations: [
            { date: '2024-01-01', killed: 500 },
            { date: '2024-01-03', killed: 503, revised: true }
          ]
        }
      }
    };
    const r = getCasualtiesUpTo([], revAnchors, '2024-01-04');
    expect(r.byTheater.west_bank.killed).toBe(503);
    expect(r.flaggedRevisions).toEqual([
      { theater: 'west_bank', date: '2024-01-03', killed: 503 }
    ]);
  });

  it('separates overlapping multi-region telemetry instead of double counting', () => {
    const withOverlap: ConflictEvent[] = [
      ...events,
      ev('auto-daily-2025-05-01', '2025-05-01', {
        lat: 31.0,
        lng: 46.0,
        casualties: { killed: 90 }
      })
    ];
    const r = getCasualtiesUpTo(withOverlap, ANCHORS, '2026-12-02');
    // 2025-05-01 is inside Gaza's 2025-06-15 coverage window -> excluded from totalKilled
    expect(r.overlappingEstimatedKilled).toBe(90);
    expect(r.estimatedKilled).toBe(60);
    expect(r.totalKilled).toBe(60328 + 1134 + 40 + 60);
  });

  it('keeps curated counts above the anchor untouched', () => {
    const higher: ConflictEvent[] = [
      ev('gaza-later', '2026-08-01', {
        region: 'gaza',
        casualties: { killed: 75000 }
      })
    ];
    const rMid = getCasualtiesUpTo(higher, ANCHORS, '2026-08-02');
    expect(rMid.byTheater.gaza.killed).toBe(75000);
    expect(rMid.totalKilled).toBe(75000);

    const rLate = getCasualtiesUpTo(higher, ANCHORS, '2026-12-02');
    expect(rLate.byTheater.gaza.killed).toBe(75000);
    expect(rLate.totalKilled).toBe(75000 + 1134);
  });

  it('degrades to curated sums without anchors', () => {
    const r = getCasualtiesUpTo(events, null, '2026-12-02');
    expect(r.documentedKilled).toBe(140);
    expect(r.estimatedKilled).toBe(60);
  });

  it('does not guess military responsibility solely from coordinates', () => {
    const coordOnly = ev('coord-only', '2024-06-01', {
      lat: 35.7,
      lng: 51.4,
      casualties: { killed: 25 }
    });
    const r = getCasualtiesUpTo([...events, coordOnly], ANCHORS, '2026-12-02');
    expect(r.byParty['Estimated (Multi-Theater Model)']?.killed).toBe(60);
    expect(r.byParty['Israeli / US Coalition — Iran']?.killed).toBe(40);
    expect(r.byParty['Unattributed / Multi-Party']?.killed).toBe(125);
  });

  it('preserves historical estimated and total counts when a later registry observation is added', () => {
    const aprEvent = ev('auto-daily-2026-04-10', '2026-04-10', {
      lat: 31.0,
      lng: 46.0,
      casualties: { killed: 55 }
    });
    const base = getCasualtiesUpTo([aprEvent], ANCHORS, '2026-04-15');
    const extendedAnchors: CasualtyAnchors = {
      ...ANCHORS,
      regions: {
        ...ANCHORS.regions,
        gaza: {
          ...ANCHORS.regions.gaza!,
          killed: 65000,
          asOf: '2026-06-01',
          observations: [
            ...(ANCHORS.regions.gaza?.observations ?? []),
            { date: '2026-06-01', killed: 65000, sourceType: 'moh_list' }
          ]
        }
      }
    };
    const afterApr = getCasualtiesUpTo(
      [aprEvent],
      extendedAnchors,
      '2026-04-15'
    );
    expect(afterApr.estimatedKilled).toBe(base.estimatedKilled);
    expect(afterApr.totalKilled).toBe(base.totalKilled);

    // At 2026-06-02 the new observation covers 2026-04-10, so overlap is excluded
    const afterJun = getCasualtiesUpTo(
      [aprEvent],
      extendedAnchors,
      '2026-06-02'
    );
    expect(afterJun.overlappingEstimatedKilled).toBe(55);
    expect(afterJun.estimatedKilled).toBe(0);
  });

  it('only reports undated Gaza registry records once the Gaza registry begins', () => {
    const preGaza = getCasualtiesUpTo(events, ANCHORS, '2023-10-23');
    expect(preGaza.undatedRegistryRecords).toBe(0);
    const onGaza = getCasualtiesUpTo(events, ANCHORS, '2023-10-24');
    expect(onGaza.undatedRegistryRecords).toBe(12507);
  });
});
