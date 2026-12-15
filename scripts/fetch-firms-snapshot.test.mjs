import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import csvFixtures from './fixtures/firms-csv-fixtures.json';
import snapshotLib from './fetch-firms-snapshot.js';

const {
  MIDDLE_EAST_BBOX,
  parseFirmsCsv,
  isLegacySimulatedSnapshot,
  runSnapshotUpdate
} = snapshotLib;

const tmpDirs = [];

function makeTempOutFile(name = 'firms-latest.json') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'obt-firms-test-'));
  tmpDirs.push(dir);
  return path.join(dir, name);
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop(), { recursive: true, force: true });
  }
});

describe('fetch-firms-snapshot CSV parsing (shared fixtures)', () => {
  it('matches functions/api/firms.ts across all shared CSV fixtures', () => {
    const mixed = parseFirmsCsv(csvFixtures.validMixed.csv);
    expect(mixed.ok).toBe(true);
    expect(mixed.geojson.features).toHaveLength(
      csvFixtures.validMixed.expectedCount
    );
    expect(mixed.skippedRows).toBe(csvFixtures.validMixed.expectedSkipped);

    const headerOnly = parseFirmsCsv(csvFixtures.validHeaderOnly.csv);
    expect(headerOnly.ok).toBe(true);
    expect(headerOnly.geojson.features).toEqual([]);

    expect(parseFirmsCsv(csvFixtures.allRowsMalformed.csv).ok).toBe(false);
    expect(parseFirmsCsv(csvFixtures.invalidApiError.csv).ok).toBe(false);
    expect(parseFirmsCsv(csvFixtures.emptyBody.csv).ok).toBe(false);
  });
});

describe('runSnapshotUpdate', () => {
  it('preserves genuine 0-detection live responses instead of falling back', async () => {
    const outFile = makeTempOutFile();
    const res = await runSnapshotUpdate({
      outFile,
      mapKey: 'TEST_KEY',
      now: () => new Date('2026-12-15T00:00:00.000Z'),
      fetchImpl: async () =>
        new Response(csvFixtures.validHeaderOnly.csv, { status: 200 })
    });

    expect(res.action).toBe('updated');
    const saved = JSON.parse(fs.readFileSync(outFile, 'utf-8'));
    expect(saved.features).toEqual([]);
    expect(saved.metadata).toMatchObject({
      status: 'ok',
      source: 'VIIRS_SNPP_NRT',
      bbox: MIDDLE_EAST_BBOX,
      observationDays: 2,
      count: 0,
      fallback: false
    });
  });

  it('rejects all-rows-malformed CSV, throws, and preserves prior real snapshot', async () => {
    const outFile = makeTempOutFile();
    const prior = {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [50, 29] },
          properties: { latitude: 29, longitude: 50, frp: 100 }
        }
      ],
      metadata: {
        status: 'ok',
        source: 'VIIRS_SNPP_NRT',
        bbox: MIDDLE_EAST_BBOX,
        fetchedAt: '2026-12-14T12:00:00.000Z',
        count: 1,
        fallback: false
      }
    };
    fs.writeFileSync(outFile, JSON.stringify(prior));

    await expect(
      runSnapshotUpdate({
        outFile,
        mapKey: 'SECRET_KEY',
        fetchImpl: async () =>
          new Response(csvFixtures.allRowsMalformed.csv, { status: 200 })
      })
    ).rejects.toThrow(/Live FIRMS fetch failed/);

    const after = JSON.parse(fs.readFileSync(outFile, 'utf-8'));
    expect(after).toEqual(prior);
  });

  it('replaces legacy simulated fallback snapshot with honest unavailable envelope when no key is set', async () => {
    const outFile = makeTempOutFile();
    fs.writeFileSync(
      outFile,
      JSON.stringify({
        type: 'FeatureCollection',
        features: [{ properties: { frp: 200 } }],
        metadata: { fallback: true, count: 1 }
      })
    );

    const res = await runSnapshotUpdate({ outFile, mapKey: '' });
    expect(res.action).toBe('wrote-unavailable');
    const saved = JSON.parse(fs.readFileSync(outFile, 'utf-8'));
    expect(saved.features).toEqual([]);
    expect(saved.metadata.status).toBe('unavailable');
    expect(saved.metadata.fallback).toBe(false);
    expect(isLegacySimulatedSnapshot(saved)).toBe(false);
  });

  it('throws on corrupt existing snapshot instead of silently overwriting it', async () => {
    const outFile = makeTempOutFile();
    fs.writeFileSync(outFile, '{corrupt json');

    await expect(runSnapshotUpdate({ outFile, mapKey: '' })).rejects.toThrow();
    expect(fs.readFileSync(outFile, 'utf-8')).toBe('{corrupt json');
  });

  it('throws when output path is unwritable (EISDIR)', async () => {
    const outFile = makeTempOutFile('dir-target');
    fs.mkdirSync(outFile);

    await expect(runSnapshotUpdate({ outFile, mapKey: '' })).rejects.toThrow();
  });
});
