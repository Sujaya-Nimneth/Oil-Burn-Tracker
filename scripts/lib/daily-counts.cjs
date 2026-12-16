'use strict';

const SEVERE_EVENT_CATEGORIES = new Set([
  'escalation',
  'retaliation',
  'military_strike'
]);

function buildDailyEventCounts(
  hotEvents,
  archiveEvents = [],
  generatedAt = new Date().toISOString()
) {
  const seenIds = new Set();
  const seenKeys = new Set();
  const byDate = {};

  for (const event of [...archiveEvents, ...hotEvents]) {
    if (
      !event ||
      typeof event.id !== 'string' ||
      typeof event.date !== 'string'
    ) {
      continue;
    }
    if (event.id.startsWith('auto-daily-')) continue;
    const dedupKey = `${event.date}|${String(event.title || '')
      .trim()
      .toLowerCase()}`;
    if (seenIds.has(event.id) || seenKeys.has(dedupKey)) continue;
    seenIds.add(event.id);
    seenKeys.add(dedupKey);

    let bucket = byDate[event.date];
    if (!bucket) {
      bucket = { total: 0, severe: 0, byCategory: {} };
      byDate[event.date] = bucket;
    }
    bucket.total += 1;
    if (SEVERE_EVENT_CATEGORIES.has(event.category)) {
      bucket.severe += 1;
    }
    const cat = event.category || 'unknown';
    bucket.byCategory[cat] = (bucket.byCategory[cat] || 0) + 1;
  }

  const countsByDate = {};
  for (const date of Object.keys(byDate).sort()) {
    countsByDate[date] = byDate[date];
  }

  return {
    schemaVersion: 1,
    generatedAt,
    countsByDate
  };
}

module.exports = { buildDailyEventCounts };
