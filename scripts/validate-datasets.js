#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { readJsonStrict } = require('./lib/io-utils.cjs');

const VALID_CATEGORIES = new Set([
  'military_strike',
  'facility_damage',
  'chokepoint',
  'diplomatic',
  'escalation',
  'retaliation',
  'humanitarian'
]);

const VALID_COST_CATEGORIES = new Set(['weapons', 'resources', 'economic']);

function isIsoDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function validateMemorialAndAnchors(root, errors) {
  const memorialPath = path.join(root, 'public', 'memorial-data.json');
  const anchorsPath = path.join(root, 'public', 'casualty-anchors.json');

  const memorial = readJsonStrict(memorialPath, {
    assertShape: (d) => Boolean(d && typeof d === 'object' && !Array.isArray(d))
  });
  const anchors = readJsonStrict(anchorsPath, {
    assertShape: (d) =>
      Boolean(
        d && typeof d === 'object' && d.regions && typeof d.regions === 'object'
      )
  });

  const rows = Array.isArray(memorial.individualRecords)
    ? memorial.individualRecords
    : memorial.records;
  if (!Array.isArray(rows) || rows.length === 0) {
    errors.push(
      'memorial-data.json: expected non-empty individualRecords or records array'
    );
  } else if (memorial.schemaVersion >= 2) {
    if (!Array.isArray(memorial.aggregates)) {
      errors.push('memorial-data.json: v2 schema requires aggregates array');
    }
    const seenIds = new Set();
    for (let i = 0; i < rows.length; i++) {
      const rec = rows[i];
      if (!rec || typeof rec.id !== 'string' || !rec.id) {
        errors.push(
          `memorial-data.json: individualRecords[${i}] missing string id`
        );
        break;
      }
      if (seenIds.has(rec.id)) {
        errors.push(`memorial-data.json: duplicate record id '${rec.id}'`);
        break;
      }
      seenIds.add(rec.id);
    }
  }

  if (
    memorial.datasetVersion &&
    anchors.datasetVersion &&
    memorial.datasetVersion !== anchors.datasetVersion
  ) {
    errors.push(
      `datasetVersion mismatch: memorial (${memorial.datasetVersion}) !== anchors (${anchors.datasetVersion})`
    );
  }

  for (const key of ['gaza', 'west_bank', 'lebanon', 'israel']) {
    const region = anchors.regions[key];
    if (!region || typeof region !== 'object') {
      errors.push(`casualty-anchors.json: missing region '${key}'`);
      continue;
    }
    if (!isFiniteNumber(region.killed) || region.killed < 0) {
      errors.push(
        `casualty-anchors.json: region '${key}' has invalid killed count`
      );
    }
    if (region.asOf !== '' && !isIsoDate(region.asOf)) {
      errors.push(
        `casualty-anchors.json: region '${key}' has invalid asOf '${region.asOf}'`
      );
    }
    if (region.observations !== undefined) {
      if (
        !Array.isArray(region.observations) ||
        region.observations.length === 0
      ) {
        errors.push(
          `casualty-anchors.json: region '${key}' observations must be a non-empty array`
        );
        continue;
      }
      let prevDate = '';
      for (const obs of region.observations) {
        if (!obs || !isIsoDate(obs.date)) {
          errors.push(
            `casualty-anchors.json: region '${key}' has invalid observation date '${obs?.date}'`
          );
          break;
        }
        if (obs.date <= prevDate) {
          errors.push(
            `casualty-anchors.json: region '${key}' observations not strictly sorted/unique at '${obs.date}'`
          );
          break;
        }
        prevDate = obs.date;
        if (!isFiniteNumber(obs.killed) || obs.killed < 0) {
          errors.push(
            `casualty-anchors.json: region '${key}' observation ${obs.date} has invalid killed count`
          );
          break;
        }
      }
      const last = region.observations[region.observations.length - 1];
      if (
        last &&
        (last.date !== region.asOf || last.killed !== region.killed)
      ) {
        errors.push(
          `casualty-anchors.json: region '${key}' top-level (${region.asOf}, ${region.killed}) != latest observation (${last.date}, ${last.killed})`
        );
      }
    }
  }
}

function validateEventArray(events, label, errors) {
  const seenIds = new Set();
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (!ev || typeof ev !== 'object') {
      errors.push(`${label}[${i}]: expected object`);
      return seenIds;
    }
    if (typeof ev.id !== 'string' || !ev.id.trim()) {
      errors.push(`${label}[${i}]: missing non-empty id`);
      return seenIds;
    }
    if (seenIds.has(ev.id)) {
      errors.push(`${label}: duplicate id '${ev.id}'`);
      return seenIds;
    }
    seenIds.add(ev.id);

    if (!isIsoDate(ev.date)) {
      errors.push(`${label} (${ev.id}): invalid ISO date '${ev.date}'`);
      return seenIds;
    }
    if (typeof ev.title !== 'string' || !ev.title.trim()) {
      errors.push(`${label} (${ev.id}): missing title`);
      return seenIds;
    }
    if (!VALID_CATEGORIES.has(ev.category)) {
      errors.push(`${label} (${ev.id}): invalid category '${ev.category}'`);
      return seenIds;
    }
    if (
      !isFiniteNumber(ev.lat) ||
      ev.lat < -90 ||
      ev.lat > 90 ||
      !isFiniteNumber(ev.lng) ||
      ev.lng < -180 ||
      ev.lng > 180
    ) {
      errors.push(
        `${label} (${ev.id}): invalid coordinates (${ev.lat}, ${ev.lng})`
      );
      return seenIds;
    }
  }
  return seenIds;
}

function validateAllDatasets({
  root = path.join(__dirname, '..'),
  memorialOnly = false
} = {}) {
  const errors = [];

  validateMemorialAndAnchors(root, errors);
  if (memorialOnly) return { ok: errors.length === 0, errors };

  const hot = readJsonStrict(path.join(root, 'public', 'auto-events.json'), {
    assertShape: Array.isArray
  });
  const archive = readJsonStrict(
    path.join(root, 'public', 'auto-events-archive.json'),
    { assertShape: Array.isArray }
  );

  const hotIds = validateEventArray(hot, 'auto-events.json', errors);
  const archiveIds = validateEventArray(
    archive,
    'auto-events-archive.json',
    errors
  );
  for (const id of hotIds) {
    if (archiveIds.has(id)) {
      errors.push(`auto-events/archive overlap detected on id '${id}'`);
      break;
    }
  }

  const dailyStats = readJsonStrict(
    path.join(root, 'public', 'auto-daily-stats.json'),
    { assertShape: Array.isArray }
  );
  const dailyIds = validateEventArray(
    dailyStats,
    'auto-daily-stats.json',
    errors
  );
  for (const id of dailyIds) {
    if (!id.startsWith('auto-daily-')) {
      errors.push(
        `auto-daily-stats.json: expected 'auto-daily-*' id, got '${id}'`
      );
      break;
    }
  }
  for (const entry of dailyStats) {
    if (
      !isFiniteNumber(entry?.casualties?.killed) ||
      entry.casualties.killed < 0
    ) {
      errors.push(
        `auto-daily-stats.json (${entry?.id}): invalid casualties.killed`
      );
      break;
    }
  }

  const consumer = readJsonStrict(
    path.join(
      root,
      'src',
      'features',
      'impact',
      'data',
      'auto-consumer-impact.json'
    ),
    { assertShape: Array.isArray }
  );
  let prevConsumerDate = '';
  for (let i = 0; i < consumer.length; i++) {
    const c = consumer[i];
    if (!c || !isIsoDate(c.date)) {
      errors.push(`auto-consumer-impact.json[${i}]: invalid date '${c?.date}'`);
      break;
    }
    if (c.date <= prevConsumerDate) {
      errors.push(
        `auto-consumer-impact.json: non-increasing/duplicate date '${c.date}'`
      );
      break;
    }
    prevConsumerDate = c.date;
    if (
      !isFiniteNumber(c.oilPriceBbl) ||
      c.oilPriceBbl <= 0 ||
      !isFiniteNumber(c.gasPriceGallon) ||
      c.gasPriceGallon <= 0 ||
      !isFiniteNumber(c.totalMonthlyExtra) ||
      c.totalMonthlyExtra < 0
    ) {
      errors.push(
        `auto-consumer-impact.json (${c.date}): invalid numeric fields`
      );
      break;
    }
  }

  const warCosts = readJsonStrict(
    path.join(
      root,
      'src',
      'features',
      'timeline',
      'data',
      'auto-war-costs.json'
    ),
    { assertShape: Array.isArray }
  );
  for (let i = 0; i < warCosts.length; i++) {
    const w = warCosts[i];
    if (!w || !isIsoDate(w.date)) {
      errors.push(`auto-war-costs.json[${i}]: invalid date '${w?.date}'`);
      break;
    }
    if (!VALID_COST_CATEGORIES.has(w.category)) {
      errors.push(
        `auto-war-costs.json[${i}]: invalid category '${w.category}'`
      );
      break;
    }
    if (!isFiniteNumber(w.amountBillions) || w.amountBillions < 0) {
      errors.push(`auto-war-costs.json[${i}]: invalid amountBillions`);
      break;
    }
  }

  const firms = readJsonStrict(path.join(root, 'public', 'firms-latest.json'), {
    assertShape: (d) =>
      Boolean(
        d &&
        d.type === 'FeatureCollection' &&
        Array.isArray(d.features) &&
        d.metadata &&
        typeof d.metadata === 'object'
      )
  });
  if (
    firms.metadata.fallback === true ||
    firms.metadata.source === 'simulated'
  ) {
    errors.push(
      'firms-latest.json: simulated fallback snapshot disallowed in production'
    );
  }
  for (let i = 0; i < firms.features.length; i++) {
    const f = firms.features[i];
    const coords = f?.geometry?.coordinates;
    if (
      !Array.isArray(coords) ||
      coords.length < 2 ||
      !isFiniteNumber(coords[0]) ||
      !isFiniteNumber(coords[1]) ||
      !isFiniteNumber(f?.properties?.frp) ||
      f.properties.frp < 0
    ) {
      errors.push(
        `firms-latest.json: feature[${i}] invalid coordinates or frp`
      );
      break;
    }
    if (
      f.properties.simulated === true ||
      (typeof f.properties.source === 'string' &&
        f.properties.source.startsWith('FIRMS_SIM_'))
    ) {
      errors.push(`firms-latest.json: feature[${i}] marked simulated`);
      break;
    }
  }

  const seen = readJsonStrict(
    path.join(root, 'scripts', 'seen-headlines.json'),
    {
      assertShape: Array.isArray
    }
  );
  for (let i = 0; i < seen.length; i++) {
    if (typeof seen[i] !== 'string' || !seen[i].trim()) {
      errors.push(`seen-headlines.json[${i}]: expected non-empty string`);
      break;
    }
  }

  const drafts = readJsonStrict(
    path.join(root, 'scripts', 'draft-events.json'),
    {
      assertShape: Array.isArray
    }
  );
  for (let i = 0; i < drafts.length; i++) {
    if (
      !drafts[i] ||
      typeof drafts[i].id !== 'string' ||
      typeof drafts[i].title !== 'string'
    ) {
      errors.push(
        `draft-events.json[${i}]: expected object with string id and title`
      );
      break;
    }
  }

  const dailyCountsPath = path.join(
    root,
    'public',
    'auto-events-daily-counts.json'
  );
  if (fs.existsSync(dailyCountsPath)) {
    const counts = readJsonStrict(dailyCountsPath, {
      assertShape: (d) =>
        Boolean(
          d &&
          d.schemaVersion === 1 &&
          d.countsByDate &&
          typeof d.countsByDate === 'object'
        )
    });
    for (const [dateKey, entry] of Object.entries(counts.countsByDate)) {
      if (
        !isIsoDate(dateKey) ||
        !entry ||
        !isFiniteNumber(entry.total) ||
        !isFiniteNumber(entry.severe) ||
        entry.total < 0 ||
        entry.severe < 0 ||
        entry.severe > entry.total
      ) {
        errors.push(
          `auto-events-daily-counts.json: invalid entry for '${dateKey}'`
        );
        break;
      }
    }
  }

  const marketInputsPath = path.join(
    root,
    'scripts',
    'daily-market-inputs.json'
  );
  if (fs.existsSync(marketInputsPath)) {
    const marketInputs = readJsonStrict(marketInputsPath, {
      assertShape: (d) =>
        Boolean(
          d &&
          d.schemaVersion === 1 &&
          d.inputsByDate &&
          typeof d.inputsByDate === 'object'
        )
    });
    for (const dateKey of Object.keys(marketInputs.inputsByDate)) {
      if (!isIsoDate(dateKey)) {
        errors.push(
          `daily-market-inputs.json: invalid input date '${dateKey}'`
        );
        break;
      }
    }
  }

  return { ok: errors.length === 0, errors };
}

function parseCliArgs(argv) {
  const args = argv.slice(2);
  let root = path.join(__dirname, '..');
  let memorialOnly = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--memorial-only') {
      memorialOnly = true;
    } else if (args[i] === '--root' && args[i + 1]) {
      root = path.resolve(args[i + 1]);
      i++;
    }
  }
  return { root, memorialOnly };
}

if (require.main === module) {
  try {
    const opts = parseCliArgs(process.argv);
    const result = validateAllDatasets(opts);
    if (!result.ok) {
      for (const err of result.errors) {
        console.error(`[validate-datasets] ERROR: ${err}`);
      }
      process.exitCode = 1;
    } else {
      console.log(
        `[validate-datasets] All ${opts.memorialOnly ? 'memorial' : 'repository'} datasets valid.`
      );
    }
  } catch (err) {
    console.error(
      `[validate-datasets] Fatal: ${err instanceof Error ? err.message : String(err)}`
    );
    process.exitCode = 1;
  }
}

module.exports = {
  isIsoDate,
  validateAllDatasets
};
