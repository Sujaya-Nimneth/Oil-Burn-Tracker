/**
 * Factual demographic formatter for memorial registry records.
 *
 * Produces strictly factual demographic labels from recorded age, sex, and
 * region without inventing occupations, hobbies, or personal backstories.
 */

export const REGION_NAMES = [
  'Gaza',
  'West Bank',
  'Lebanon',
  'Israel',
  'Iran'
] as const;

export interface GeneratedEntry {
  humanity: string;
  lost: string;
  age: number;
  sex: 'm' | 'f' | 'unknown';
  region: string;
}

function describeAgeGroup(age: number): string {
  if (age < 0) return 'Identified individual, age not recorded';
  if (age === 0) return 'Infant (under 1 year)';
  if (age === 1) return 'Child, age 1';
  if (age < 13) return `Child, age ${age}`;
  if (age < 18) return `Teenager, age ${age}`;
  return `Adult, age ${age}`;
}

function describeSex(sex: number): string | null {
  if (sex === 1) return 'female';
  if (sex === 0) return 'male';
  return null;
}

export function formatRegistrySummary(
  age: number,
  sex: number,
  region: number
): string {
  const regionName = REGION_NAMES[region] || 'Gaza';
  const ageDesc = describeAgeGroup(age);
  const sexDesc = describeSex(sex);
  return sexDesc
    ? `${ageDesc}, ${sexDesc} — ${regionName}`
    : `${ageDesc} — ${regionName}`;
}

export function generateEntry(
  _index: number,
  age: number,
  sex: number,
  region: number
): GeneratedEntry {
  const regionName = REGION_NAMES[region] || 'Gaza';
  return {
    humanity: formatRegistrySummary(age, sex, region),
    lost: '',
    age,
    sex: sex === 1 ? 'f' : sex === 0 ? 'm' : 'unknown',
    region: regionName
  };
}
