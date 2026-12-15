import { describe, it, expect } from 'vitest';
import {
  parseMemorialDataset,
  parseSavedMemorialProgress,
  resolveSavedMemorialIndex
} from './memorial-data';

describe('parseMemorialDataset', () => {
  it('collapses legacy v1 non-Gaza synthetic rows into aggregates without personal details', () => {
    const parsed = parseMemorialDataset({
      count: 4,
      regions: ['Gaza', 'West Bank', 'Lebanon', 'Israel'],
      sources: {
        gaza: 'Tech for Palestine / Gaza Ministry of Health',
        west_bank: 'Tech for Palestine / OCHA',
        lebanon: 'Lebanese Ministry of Health',
        israel: 'Israeli Government'
      },
      records: [
        [24, 1, 0, '2024-01-05'],
        [-1, 0, 0, ''],
        [15, 0, 1, '2026-09-28'],
        [40, 1, 2, '2025-12-30']
      ]
    });

    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.individualRecords).toHaveLength(2);
    // v1 rows have no stable IDs so person-specific submissions are blocked
    expect(parsed.individualRecords[0].id).toBeNull();
    expect(parsed.individualRecords[0].dateType).toBe('list_update');
    expect(parsed.individualRecords[1].age).toBe(-1);
    expect(parsed.individualRecords[1].dateType).toBe('');

    expect(parsed.aggregates).toEqual([
      {
        region: 'West Bank',
        regionIndex: 1,
        killed: 1,
        asOf: '2026-09-28',
        source: 'Tech for Palestine / OCHA',
        note: 'Regional aggregate count from humanitarian reporting. Individual-level age, sex, and per-person dates are not published for this region.'
      },
      {
        region: 'Lebanon',
        regionIndex: 2,
        killed: 1,
        asOf: '2025-12-30',
        source: 'Lebanese Ministry of Health',
        note: 'Regional aggregate count from humanitarian reporting. Individual-level age, sex, and per-person dates are not published for this region.'
      }
    ]);
  });

  it('parses v2 individual records with opaque IDs and separates regional aggregates', () => {
    const parsed = parseMemorialDataset({
      schemaVersion: 2,
      datasetVersion: 'v2-2026-12-15-abc12345',
      generatedAt: '2026-12-15T00:00:00Z',
      count: 4,
      sources: { gaza: 'Gaza MoH', west_bank: 'OCHA' },
      individualRecords: [
        ['gaza:111111111111', 8, 1, 0, '2024-01-05', 'list_update'],
        ['gaza:222222222222', -1, -1, 0, '', '']
      ],
      aggregates: [
        {
          region: 'West Bank',
          regionIndex: 1,
          killed: 2,
          asOf: '2026-11-30',
          source: 'OCHA',
          note: 'Aggregate only'
        }
      ]
    });

    expect(parsed.schemaVersion).toBe(2);
    expect(parsed.datasetVersion).toBe('v2-2026-12-15-abc12345');
    expect(parsed.individualRecords[0]).toEqual({
      id: 'gaza:111111111111',
      age: 8,
      sex: 1,
      region: 0,
      reportDate: '2024-01-05',
      dateType: 'list_update'
    });
    expect(parsed.individualRecords[1].sex).toBe(-1);
    expect(parsed.aggregates).toHaveLength(1);
    expect(parsed.totalCount).toBe(4);
  });
});

describe('resolveSavedMemorialIndex', () => {
  it('tracks the same record by opaque ID even after an earlier record is inserted', () => {
    const before = parseMemorialDataset({
      schemaVersion: 2,
      datasetVersion: 'v2-a',
      individualRecords: [
        ['gaza:aaaa1111bbbb', 10, 0, 0, '2024-01-05', 'list_update'],
        ['gaza:cccc2222dddd', 22, 1, 0, '2024-03-29', 'list_update']
      ],
      aggregates: []
    });
    const afterInsert = parseMemorialDataset({
      schemaVersion: 2,
      datasetVersion: 'v2-b',
      individualRecords: [
        ['gaza:00009999eeee', 5, 1, 0, '2023-10-24', 'list_update'],
        ['gaza:aaaa1111bbbb', 10, 0, 0, '2024-01-05', 'list_update'],
        ['gaza:cccc2222dddd', 22, 1, 0, '2024-03-29', 'list_update']
      ],
      aggregates: []
    });

    const saved = {
      recordId: before.individualRecords[1].id,
      datasetVersion: before.datasetVersion,
      index: 1
    };

    expect(
      resolveSavedMemorialIndex(
        afterInsert.individualRecords,
        saved,
        afterInsert.datasetVersion
      )
    ).toBe(2);
  });

  it('ignores legacy numeric scroll positions lacking record IDs and dataset versions', () => {
    expect(parseSavedMemorialProgress('42')).toBeNull();
  });
});
