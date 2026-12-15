export const CONFLICT_START_DATE = '2023-10-07';
export const DAY_MS = 86_400_000;
const START_MS = new Date(`${CONFLICT_START_DATE}T00:00:00Z`).getTime();

function parseUtcMs(iso: string): number {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return NaN;
  const ms = new Date(`${iso}T00:00:00Z`).getTime();
  return Number.isFinite(ms) ? ms : NaN;
}

/**
 * Zero-based UTC index from CONFLICT_START_DATE ('2023-10-07' -> 0, '2023-10-08' -> 1).
 * Returns -1 when invalid or before start date.
 */
export function getTimelineIndex(iso: string): number {
  const ms = parseUtcMs(iso);
  if (!Number.isFinite(ms)) return -1;
  const diff = Math.round((ms - START_MS) / DAY_MS);
  return diff >= 0 ? diff : -1;
}

/**
 * 1-based inclusive conflict day count using UTC calendar dates
 * ('2023-10-07' -> Day 1, '2023-10-08' -> Day 2).
 */
export function getConflictDayNumber(iso: string): number {
  const idx = getTimelineIndex(iso);
  return idx >= 0 ? idx + 1 : 1;
}

export function dateFromTimelineIndex(index: number): string {
  const safe = Math.max(0, Math.round(index));
  return new Date(START_MS + safe * DAY_MS).toISOString().slice(0, 10);
}

export function formatUtcTimelineDate(
  iso: string,
  options: Intl.DateTimeFormatOptions = {
    month: 'short',
    day: 'numeric',
    year: 'numeric'
  }
): string {
  const ms = parseUtcMs(iso);
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms).toLocaleDateString('en-US', {
    ...options,
    timeZone: 'UTC'
  });
}

export interface YearMarkerPosition {
  label: string;
  pct: number;
}

/**
 * Compute proportional calendar-date marker positions along the scrubber axis.
 */
export function getYearMarkerPositions(endDate: string): YearMarkerPosition[] {
  const totalDays = Math.max(1, getTimelineIndex(endDate));
  const endYear = Number(endDate.slice(0, 4));
  const markers: YearMarkerPosition[] = [{ label: 'Oct 2023', pct: 0 }];

  if (!Number.isFinite(endYear)) return markers;
  for (let y = 2024; y <= endYear; y++) {
    const janIdx = getTimelineIndex(`${y}-01-01`);
    if (janIdx > 0 && janIdx <= totalDays) {
      markers.push({
        label: String(y),
        pct: Math.round((janIdx / totalDays) * 100 * 100) / 100
      });
    }
  }
  return markers;
}
