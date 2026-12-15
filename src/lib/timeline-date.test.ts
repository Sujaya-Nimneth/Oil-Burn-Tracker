import { describe, it, expect } from 'vitest';
import {
  CONFLICT_START_DATE,
  dateFromTimelineIndex,
  formatUtcTimelineDate,
  getConflictDayNumber,
  getTimelineIndex,
  getYearMarkerPositions
} from './timeline-date';

describe('timeline-date UTC utilities', () => {
  it('assigns Day 1 to Oct 7, 2023 and Day 2 to Oct 8, 2023 consistently', () => {
    expect(getTimelineIndex(CONFLICT_START_DATE)).toBe(0);
    expect(getConflictDayNumber(CONFLICT_START_DATE)).toBe(1);
    expect(getTimelineIndex('2023-10-08')).toBe(1);
    expect(getConflictDayNumber('2023-10-08')).toBe(2);
    expect(dateFromTimelineIndex(0)).toBe('2023-10-07');
    expect(dateFromTimelineIndex(1)).toBe('2023-10-08');
  });

  it('formats dates purely in UTC without shifting by local timezone', () => {
    expect(formatUtcTimelineDate('2023-10-07')).toBe('Oct 7, 2023');
    expect(formatUtcTimelineDate('2026-12-15')).toBe('Dec 15, 2026');
  });

  it('positions year markers proportionally to elapsed UTC days', () => {
    const markers = getYearMarkerPositions('2026-12-15');
    expect(markers.map((m) => m.label)).toEqual([
      'Oct 2023',
      '2024',
      '2025',
      '2026'
    ]);
    expect(markers[0].pct).toBe(0);
    expect(markers[1].pct).toBeLessThan(15);
    expect(markers[2].pct).toBeGreaterThan(markers[1].pct);
    expect(markers[3].pct).toBeGreaterThan(markers[2].pct);
    expect(markers[3].pct).toBeLessThan(100);
  });
});
