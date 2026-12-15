import { describe, it, expect } from 'vitest';
import { formatRegistrySummary, generateEntry } from './memorial-templates';

describe('generateEntry & formatRegistrySummary', () => {
  it('assigns infant copy only for age 0, never for unknown age (-1)', () => {
    const unknown = generateEntry(0, -1, 0, 0);
    expect(unknown.humanity.toLowerCase()).not.toContain('baby');
    expect(unknown.humanity.toLowerCase()).not.toContain('newborn');
    expect(unknown.humanity.toLowerCase()).not.toContain('infant');
    expect(unknown.humanity).toBe(
      'Identified individual, age not recorded, male — Gaza'
    );
    expect(unknown.region).toBe('Gaza');

    const newborn = generateEntry(0, 0, 1, 0);
    expect(newborn.humanity).toBe('Infant (under 1 year), female — Gaza');
  });

  it('produces strictly factual demographic lines with no invented details', () => {
    for (const region of [0, 1, 2, 3, 4]) {
      const a = generateEntry(42, -1, 1, region);
      const b = generateEntry(999, -1, 1, region);
      expect(a).toEqual(b);
      expect(a.lost).toBe('');
      expect(a.humanity).toContain('age not recorded');
    }

    expect(formatRegistrySummary(28, -1, 0)).toBe('Adult, age 28 — Gaza');
    expect(formatRegistrySummary(15, 0, 0)).toBe(
      'Teenager, age 15, male — Gaza'
    );
  });
});
