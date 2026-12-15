// Cloudflare Pages Function — proxies NASA FIRMS API
// Env var FIRMS_MAP_KEY must be set in Cloudflare Pages dashboard

interface Env {
  FIRMS_MAP_KEY: string;
}

const FIRMS_BASE_URL = 'https://firms.modaps.eosdis.nasa.gov/api/area/csv';
// NASA FIRMS Area API format: west_lon,south_lat,east_lon,north_lat
export const MIDDLE_EAST_BBOX = '30,10,65,40';
const CACHE_SECONDS = 1800; // 30 min
const FETCH_TIMEOUT_MS = 10_000;

export const ALLOWED_SOURCES = new Set([
  'VIIRS_SNPP_NRT',
  'VIIRS_NOAA20_NRT',
  'VIIRS_NOAA21_NRT',
  'MODIS_NRT'
]);

const BBOX_BOUNDS = {
  minLon: 25,
  maxLon: 70,
  minLat: 5,
  maxLat: 45
} as const;

export interface FirmsQueryParams {
  bbox: string;
  days: number;
  source: string;
}

export interface FirmsFeature {
  type: 'Feature';
  geometry: { type: 'Point'; coordinates: [number, number] };
  properties: {
    latitude: number;
    longitude: number;
    bright_ti4: number;
    frp: number;
    confidence: string;
    acq_date: string;
    acq_time: string;
    satellite: string;
    daynight: string;
    intensity: string;
    estimatedCO2TonsDay: number;
    matchedFacility: null;
  };
}

export interface FirmsFeatureCollection {
  type: 'FeatureCollection';
  features: FirmsFeature[];
}

export type ParseFirmsCsvResult =
  | {
      ok: true;
      geojson: FirmsFeatureCollection;
      totalRows: number;
      skippedRows: number;
    }
  | {
      ok: false;
      error: string;
    };

export function parseFirmsParams(
  searchParams: URLSearchParams
): { ok: true; params: FirmsQueryParams } | { ok: false; error: string } {
  const source = searchParams.get('source') || 'VIIRS_SNPP_NRT';
  if (!ALLOWED_SOURCES.has(source)) {
    return { ok: false, error: 'Unsupported FIRMS satellite source' };
  }

  const bbox = searchParams.get('bbox') || MIDDLE_EAST_BBOX;
  const parts = bbox.split(',');
  if (parts.length !== 4 || parts.some((p) => !/^-?\d+(?:\.\d+)?$/.test(p))) {
    return { ok: false, error: 'Invalid bbox format' };
  }
  const [west, south, east, north] = parts.map(Number);
  if (
    !Number.isFinite(west) ||
    !Number.isFinite(south) ||
    !Number.isFinite(east) ||
    !Number.isFinite(north) ||
    west >= east ||
    south >= north ||
    west < BBOX_BOUNDS.minLon ||
    east > BBOX_BOUNDS.maxLon ||
    south < BBOX_BOUNDS.minLat ||
    north > BBOX_BOUNDS.maxLat
  ) {
    return { ok: false, error: 'bbox out of supported regional bounds' };
  }

  const rawDays = searchParams.get('days');
  const parsedDays = rawDays !== null ? Number.parseInt(rawDays, 10) : 2;
  const days = Number.isFinite(parsedDays)
    ? Math.min(Math.max(parsedDays, 1), 5)
    : 2;

  return {
    ok: true,
    params: {
      bbox: `${west},${south},${east},${north}`,
      days,
      source
    }
  };
}

export function isValidFirmsCsv(csv: string): boolean {
  const trimmed = csv.trim();
  if (!trimmed) return false;
  const firstLine = trimmed.split(/\r?\n/, 1)[0].toLowerCase();
  if (firstLine.startsWith('invalid')) return false;
  return firstLine.includes('latitude') && firstLine.includes('longitude');
}

export function redactSecret(message: string, secret?: string): string {
  if (!secret) return message;
  return message.split(secret).join('[REDACTED]');
}

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const url = new URL(context.request.url);
  const parsed = parseFirmsParams(url.searchParams);
  if (!parsed.ok) {
    return Response.json(
      {
        type: 'FeatureCollection',
        features: [],
        metadata: { status: 'error', error: parsed.error, count: 0 }
      },
      { status: 400, headers: noStoreCorsHeaders() }
    );
  }

  const { bbox, days, source } = parsed.params;
  const mapKey = context.env.FIRMS_MAP_KEY;

  if (!mapKey) {
    return Response.json(
      {
        type: 'FeatureCollection',
        features: [],
        metadata: {
          status: 'unavailable',
          error: 'FIRMS_MAP_KEY not configured',
          count: 0
        }
      },
      { status: 503, headers: noStoreCorsHeaders() }
    );
  }

  try {
    const firmsUrl = `${FIRMS_BASE_URL}/${encodeURIComponent(mapKey)}/${source}/${bbox}/${days}`;
    const res = await fetch(firmsUrl, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      cf: {
        cacheTtl: CACHE_SECONDS,
        cacheEverything: true
      }
    });

    if (!res.ok) {
      throw new Error(`FIRMS API returned ${res.status}`);
    }

    const csv = await res.text();
    const parsedCsv = parseFirmsCsv(csv);
    if (!parsedCsv.ok) {
      throw new Error(parsedCsv.error);
    }

    return Response.json(
      {
        ...parsedCsv.geojson,
        metadata: {
          status: 'ok',
          source,
          bbox,
          days,
          observationDays: days,
          fetchedAt: new Date().toISOString(),
          count: parsedCsv.geojson.features.length,
          skippedRows: parsedCsv.skippedRows
        }
      },
      {
        status: 200,
        headers: {
          ...corsHeaders(),
          'Cache-Control': `public, max-age=${CACHE_SECONDS}, s-maxage=${CACHE_SECONDS}`
        }
      }
    );
  } catch (error) {
    console.error('FIRMS fetch error:', redactSecret(String(error), mapKey));
    return Response.json(
      {
        type: 'FeatureCollection',
        features: [],
        metadata: {
          status: 'error',
          error: 'Failed to fetch live FIRMS satellite data',
          fetchedAt: new Date().toISOString(),
          count: 0
        }
      },
      { status: 502, headers: noStoreCorsHeaders() }
    );
  }
};

function corsHeaders(): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': '*',
    'Content-Type': 'application/json'
  };
}

function noStoreCorsHeaders(): Record<string, string> {
  return {
    ...corsHeaders(),
    'Cache-Control': 'no-store'
  };
}

// Inline CSV→GeoJSON — keep in sync with scripts/fetch-firms-snapshot.js
// (same parsing, defaults, and CO2 constant; only fetch/caching differs).
// Exported for unit tests (functions/api/firms.test.ts).
export function classifyIntensity(frp: number): string {
  if (frp < 10) return 'low';
  if (frp < 50) return 'medium';
  if (frp < 200) return 'high';
  return 'extreme';
}

export function parseFirmsCsv(csv: string): ParseFirmsCsvResult {
  if (!isValidFirmsCsv(csv)) {
    return { ok: false, error: 'FIRMS returned empty or invalid CSV' };
  }

  const lines = csv.trim().split(/\r?\n/);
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

  const features: FirmsFeature[] = [];
  let skippedRows = 0;

  for (const line of dataLines) {
    const values = line.split(',');
    if (values.length !== headers.length) {
      skippedRows++;
      continue;
    }

    const row: Record<string, string> = {};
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
        estimatedCO2TonsDay: Math.round(frp * 52.8), // conservative default: mult(0.12, 42.3, 3.10) = 52.8
        matchedFacility: null
      }
    });
  }

  if (features.length === 0) {
    return {
      ok: false,
      error: 'FIRMS CSV contained no parseable rows'
    };
  }

  return {
    ok: true,
    geojson: { type: 'FeatureCollection', features },
    totalRows: dataLines.length,
    skippedRows
  };
}

export function csvToGeoJSON(csv: string): FirmsFeatureCollection {
  const parsed = parseFirmsCsv(csv);
  return parsed.ok
    ? parsed.geojson
    : { type: 'FeatureCollection', features: [] };
}
