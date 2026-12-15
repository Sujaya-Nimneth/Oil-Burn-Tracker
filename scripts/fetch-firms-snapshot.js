#!/usr/bin/env node
/**
 * NASA FIRMS Snapshot Updater
 *
 * Fetches the latest VIIRS satellite thermal detections for the Middle East
 * bounding box (30,10,65,40 in west,south,east,north order) when FIRMS_MAP_KEY
 * is available.
 *
 * Integrity rules:
 *   - Genuine 0-detection live FIRMS responses (header-only CSV) are valid
 *     observations and are persisted as `status: 'ok', count: 0`.
 *   - Header-only responses are distinguished from CSVs whose data rows all
 *     failed parsing (rejected as malformed).
 *   - Simulated demo points are NEVER written to production snapshots.
 *   - If live fetch fails or existing snapshot files are corrupt/unwritable,
 *     prior valid snapshots are preserved and the script exits non-zero.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const OUT_FILE = path.join(ROOT, 'public', 'firms-latest.json');
const DEMO_FIXTURE_FILE = path.join(
  ROOT,
  'scripts',
  'fixtures',
  'firms-demo-snapshot.json'
);
const FIRMS_BASE_URL = 'https://firms.modaps.eosdis.nasa.gov/api/area/csv';
// NASA FIRMS Area API format: west_lon,south_lat,east_lon,north_lat
const MIDDLE_EAST_BBOX = '30,10,65,40';

function redactSecret(message, secret) {
  if (!secret) return message;
  return String(message).split(secret).join('[REDACTED]');
}

function classifyIntensity(frp) {
  if (frp < 10) return 'low';
  if (frp < 50) return 'medium';
  if (frp < 200) return 'high';
  return 'extreme';
}

function isValidFirmsCsv(csv) {
  const trimmed = String(csv ?? '').trim();
  if (!trimmed) return false;
  const firstLine = trimmed.split(/\r?\n/, 1)[0].toLowerCase();
  if (firstLine.startsWith('invalid')) return false;
  return firstLine.includes('latitude') && firstLine.includes('longitude');
}

// CSV→GeoJSON parsing — kept in sync with functions/api/firms.ts
function parseFirmsCsv(csv) {
  if (!isValidFirmsCsv(csv)) {
    return { ok: false, error: 'FIRMS returned empty or invalid CSV' };
  }

  const lines = String(csv).trim().split(/\r?\n/);
  const headers = lines[0].split(',').map((h) => h.trim());
  const dataLines = lines.slice(1).filter((line) => line.trim().length > 0);

  if (dataLines.length === 0) {
    return {
      ok: true,
      geojson: { type: 'FeatureCollection', features: [] },
      totalRows: 0,
      skippedRows: 0
    };
  }

  const features = [];
  let skippedRows = 0;

  for (const line of dataLines) {
    const values = line.split(',');
    if (values.length !== headers.length) {
      skippedRows++;
      continue;
    }

    const row = {};
    headers.forEach((h, idx) => {
      row[h] = values[idx]?.trim() || '';
    });

    const lat = Number.parseFloat(row.latitude);
    const lng = Number.parseFloat(row.longitude);
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      lat < -90 ||
      lat > 90 ||
      lng < -180 ||
      lng > 180
    ) {
      skippedRows++;
      continue;
    }

    const parsedFrp = Number.parseFloat(row.frp);
    const frp = Number.isFinite(parsedFrp) && parsedFrp >= 0 ? parsedFrp : 0;
    const parsedBright = Number.parseFloat(row.bright_ti4);
    const bright =
      Number.isFinite(parsedBright) && parsedBright > 0 ? parsedBright : 335;

    features.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [lng, lat] },
      properties: {
        latitude: lat,
        longitude: lng,
        bright_ti4: bright,
        frp,
        confidence: row.confidence || 'nominal',
        acq_date: row.acq_date || '',
        acq_time: row.acq_time || '',
        satellite: row.satellite || '',
        daynight: row.daynight || '',
        intensity: classifyIntensity(frp),
        estimatedCO2TonsDay: Math.round(frp * 52.8),
        matchedFacility: null
      }
    });
  }

  if (features.length === 0) {
    return { ok: false, error: 'FIRMS CSV contained no parseable rows' };
  }

  return {
    ok: true,
    geojson: { type: 'FeatureCollection', features },
    totalRows: dataLines.length,
    skippedRows
  };
}

function csvToGeoJSON(csv) {
  const parsed = parseFirmsCsv(csv);
  return parsed.ok
    ? parsed.geojson
    : { type: 'FeatureCollection', features: [] };
}

function isLegacySimulatedSnapshot(snapshot) {
  return Boolean(snapshot?.metadata?.fallback || snapshot?.metadata?.simulated);
}

function readExistingSnapshotStrict(outFile) {
  if (!fs.existsSync(outFile)) return null;
  const raw = fs.readFileSync(outFile, 'utf-8');
  const parsed = JSON.parse(raw);
  if (
    !parsed ||
    parsed.type !== 'FeatureCollection' ||
    !Array.isArray(parsed.features)
  ) {
    throw new Error(`Invalid existing FIRMS snapshot structure at ${outFile}`);
  }
  return parsed;
}

function writeJsonAtomic(targetPath, data) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.tmp.${process.pid}.${Date.now()}`;
  const serialized = JSON.stringify(data, null, 2) + '\n';
  try {
    fs.writeFileSync(tmpPath, serialized, 'utf-8');
    // Verify the staged artifact is valid JSON before publishing
    JSON.parse(fs.readFileSync(tmpPath, 'utf-8'));
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup error on failed staging
    }
    throw err;
  }
}

function buildUnavailableSnapshot() {
  return {
    type: 'FeatureCollection',
    features: [],
    metadata: {
      status: 'unavailable',
      source: 'VIIRS_SNPP_NRT',
      bbox: MIDDLE_EAST_BBOX,
      days: 2,
      observationDays: 2,
      fetchedAt: null,
      count: 0,
      error: 'FIRMS_MAP_KEY not configured',
      fallback: false
    }
  };
}

async function runSnapshotUpdate({
  outFile = OUT_FILE,
  mapKey = process.env.FIRMS_MAP_KEY,
  fetchImpl = globalThis.fetch,
  now = () => new Date(),
  requireLive = false
} = {}) {
  const existing = readExistingSnapshotStrict(outFile);

  if (mapKey) {
    try {
      const url = `${FIRMS_BASE_URL}/${encodeURIComponent(mapKey)}/VIIRS_SNPP_NRT/${MIDDLE_EAST_BBOX}/2`;
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(15000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const csv = await res.text();
      const parsed = parseFirmsCsv(csv);
      if (!parsed.ok) {
        throw new Error(parsed.error);
      }

      const payload = {
        ...parsed.geojson,
        metadata: {
          status: 'ok',
          source: 'VIIRS_SNPP_NRT',
          bbox: MIDDLE_EAST_BBOX,
          days: 2,
          observationDays: 2,
          fetchedAt: now().toISOString(),
          count: parsed.geojson.features.length,
          skippedRows: parsed.skippedRows,
          fallback: false
        }
      };

      writeJsonAtomic(outFile, payload);
      console.log(
        `  Saved ${parsed.geojson.features.length} live FIRMS detections to ${path.relative(ROOT, outFile) || outFile}`
      );
      return { action: 'updated', snapshot: payload };
    } catch (err) {
      const safeMsg = redactSecret(
        err instanceof Error ? err.message : String(err),
        mapKey
      );
      throw new Error(`Live FIRMS fetch failed (${safeMsg})`);
    }
  }

  console.log('  FIRMS_MAP_KEY not set.');
  if (requireLive) {
    throw new Error('FIRMS_MAP_KEY is required when --require-live is set');
  }

  if (
    existing &&
    !isLegacySimulatedSnapshot(existing) &&
    existing.metadata?.bbox === MIDDLE_EAST_BBOX &&
    existing.metadata?.status !== 'unavailable'
  ) {
    console.log(
      `  Keeping existing live snapshot (${existing.features.length} detections, fetched ${existing.metadata?.fetchedAt || 'unknown'}).`
    );
    return { action: 'kept-existing', snapshot: existing };
  }

  const unavailable = buildUnavailableSnapshot();
  writeJsonAtomic(outFile, unavailable);
  console.log(
    `  Wrote unavailable FIRMS status (0 detections, no simulated points) to ${path.relative(ROOT, outFile) || outFile}`
  );
  return { action: 'wrote-unavailable', snapshot: unavailable };
}

async function main() {
  const args = new Set(process.argv.slice(2));
  if (args.has('--write-demo-fixture')) {
    if (!fs.existsSync(DEMO_FIXTURE_FILE)) {
      throw new Error(`Demo fixture missing at ${DEMO_FIXTURE_FILE}`);
    }
    const fixture = JSON.parse(fs.readFileSync(DEMO_FIXTURE_FILE, 'utf-8'));
    writeJsonAtomic(DEMO_FIXTURE_FILE, fixture);
    console.log(`  Verified demo fixture at ${DEMO_FIXTURE_FILE}`);
    return;
  }

  console.log('[fetch-firms-snapshot] Starting...');
  await runSnapshotUpdate({
    requireLive: args.has('--require-live')
  });
}

if (require.main === module) {
  main().catch((err) => {
    console.error(
      '[fetch-firms-snapshot] Fatal:',
      redactSecret(
        err instanceof Error ? err.message : String(err),
        process.env.FIRMS_MAP_KEY
      )
    );
    process.exitCode = 1;
  });
}

module.exports = {
  MIDDLE_EAST_BBOX,
  classifyIntensity,
  isValidFirmsCsv,
  parseFirmsCsv,
  csvToGeoJSON,
  isLegacySimulatedSnapshot,
  readExistingSnapshotStrict,
  buildUnavailableSnapshot,
  redactSecret,
  runSnapshotUpdate
};
