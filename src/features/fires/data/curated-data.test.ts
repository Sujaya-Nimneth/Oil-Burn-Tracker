import { expect, it } from 'vitest';
import { curatedFires } from './curated-fires';
import { conflictEvents } from '@/features/timeline/data/conflict-events';

function checkRecord(
  date: string | undefined,
  url: string | undefined,
  lat?: number,
  lng?: number
) {
  if (lat !== undefined) expect(Math.abs(lat)).toBeLessThanOrEqual(90);
  if (lng !== undefined) expect(Math.abs(lng)).toBeLessThanOrEqual(180);
  if (date !== undefined) {
    expect(new Date(date).toISOString().slice(0, 10)).toBe(date);
    expect(new URL(url ?? '').protocol).toMatch(/^https?:$/);
  }
}

it('keeps facility IDs unique and validates incident dates, links and locations', () => {
  expect(new Set(curatedFires.map((f) => f.id)).size).toBe(curatedFires.length);
  for (const f of curatedFires) {
    checkRecord(f.attackDate, f.newsSourceUrl, f.lat, f.lng);
    if (f.capacityBPD > 0) {
      expect(f.percentGlobalCapacity, f.id).toBeCloseTo(
        (100 * f.capacityBPD) / 100_000_000,
        2
      );
    }
  }
  for (const event of conflictEvents)
    checkRecord(event.date, event.sourceUrl, event.lat, event.lng);
});

it('rejects invalid calendar dates, missing or unsafe sources and bad coordinates', () => {
  const date = '2026-01-01';
  const url = 'https://example.org';
  expect(() => checkRecord('2026-02-30', url)).toThrow();
  expect(() => checkRecord(date, undefined)).toThrow();
  expect(() => checkRecord(date, 'file:///tmp')).toThrow();
  expect(() => checkRecord(date, url, 91, 181)).toThrow();
});
