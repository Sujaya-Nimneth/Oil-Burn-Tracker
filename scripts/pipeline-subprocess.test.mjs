import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const REPO_ROOT = path.resolve(__dirname, '..');
const tmpDirs = [];

function createSandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'obt-pipeline-test-'));
  tmpDirs.push(dir);
  fs.mkdirSync(path.join(dir, 'scripts', 'lib'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'public'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'src', 'features', 'impact', 'data'), {
    recursive: true
  });
  fs.mkdirSync(path.join(dir, 'src', 'features', 'timeline', 'data'), {
    recursive: true
  });
  fs.mkdirSync(path.join(dir, 'scripts', 'fixtures'), { recursive: true });

  for (const rel of [
    'scripts/lib/io-utils.cjs',
    'scripts/lib/daily-counts.cjs',
    'scripts/daily-stats-update.js',
    'scripts/fetch-firms-snapshot.js',
    'scripts/headline-monitor.js',
    'scripts/validate-datasets.js',
    'scripts/fixtures/firms-demo-snapshot.json'
  ]) {
    fs.copyFileSync(path.join(REPO_ROOT, rel), path.join(dir, rel));
  }
  return dir;
}

function seedMinimalValidDatasets(dir) {
  const day = { total: 1, severe: 1, byCategory: { escalation: 1 } };
  fs.writeFileSync(
    path.join(dir, 'public', 'auto-events-daily-counts.json'),
    JSON.stringify({
      schemaVersion: 1,
      countsByDate: { '2025-01-01': day, '2026-10-01': day }
    })
  );
  fs.writeFileSync(
    path.join(dir, 'public', 'memorial-data.json'),
    JSON.stringify({
      schemaVersion: 2,
      datasetVersion: 'v-test',
      sources: { gaza: 'test' },
      individualRecords: [
        ['gaza:abc123def456', 24, 1, 0, '', ''],
        ['', -1, -1, 0, '', '']
      ],
      aggregates: []
    })
  );
  fs.writeFileSync(
    path.join(dir, 'public', 'casualty-anchors.json'),
    JSON.stringify({
      schemaVersion: 2,
      datasetVersion: 'v-test',
      regions: {
        gaza: {
          killed: 1,
          asOf: '2025-06-15',
          observations: [{ date: '2025-06-15', killed: 1 }]
        },
        west_bank: {
          killed: 1,
          asOf: '2025-06-15',
          observations: [{ date: '2025-06-15', killed: 1 }]
        },
        lebanon: {
          killed: 1,
          asOf: '2025-06-15',
          observations: [{ date: '2025-06-15', killed: 1 }]
        },
        israel: {
          killed: 1,
          asOf: '2025-06-15',
          observations: [{ date: '2025-06-15', killed: 1 }]
        }
      }
    })
  );
  fs.writeFileSync(
    path.join(dir, 'public', 'auto-events.json'),
    JSON.stringify([
      {
        id: 'auto-hot-1',
        date: '2026-10-01',
        title: 'Hot Event',
        category: 'escalation',
        lat: 32,
        lng: 35
      }
    ])
  );
  fs.writeFileSync(
    path.join(dir, 'public', 'auto-events-archive.json'),
    JSON.stringify([
      {
        id: 'auto-arch-1',
        date: '2025-01-01',
        title: 'Archived Event',
        category: 'escalation',
        lat: 32,
        lng: 35
      }
    ])
  );
  fs.writeFileSync(
    path.join(dir, 'public', 'auto-daily-stats.json'),
    JSON.stringify([
      {
        id: 'auto-daily-2026-10-01',
        date: '2026-10-01',
        title: 'Daily telemetry',
        category: 'humanitarian',
        lat: 31,
        lng: 46,
        casualties: { killed: 10 }
      }
    ])
  );
  fs.writeFileSync(
    path.join(
      dir,
      'src',
      'features',
      'impact',
      'data',
      'auto-consumer-impact.json'
    ),
    JSON.stringify([
      {
        date: '2026-10-01',
        oilPriceBbl: 90,
        gasPriceGallon: 3.5,
        totalMonthlyExtra: 90
      }
    ])
  );
  fs.writeFileSync(
    path.join(
      dir,
      'src',
      'features',
      'timeline',
      'data',
      'auto-war-costs.json'
    ),
    JSON.stringify([
      {
        date: '2026-10-01',
        category: 'weapons',
        amountBillions: 0.5
      }
    ])
  );
  fs.writeFileSync(
    path.join(dir, 'public', 'firms-latest.json'),
    JSON.stringify({
      type: 'FeatureCollection',
      features: [],
      metadata: { status: 'unavailable', fallback: false, count: 0 }
    })
  );
  fs.writeFileSync(
    path.join(dir, 'scripts', 'seen-headlines.json'),
    JSON.stringify(['seen headline one'])
  );
  fs.writeFileSync(
    path.join(dir, 'scripts', 'draft-events.json'),
    JSON.stringify([{ id: 'draft-1', title: 'Draft Headline' }])
  );
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop(), { recursive: true, force: true });
  }
});

describe('pipeline subprocess failure & validation behavior', () => {
  it('daily-stats-update exits non-zero when an output path is a directory and preserves prior data', () => {
    const dir = createSandbox();
    const sentinel = JSON.stringify([{ id: 'keep-me' }]);
    const statsPath = path.join(dir, 'public', 'auto-daily-stats.json');
    fs.writeFileSync(statsPath, sentinel);

    const consumerDir = path.join(
      dir,
      'src',
      'features',
      'impact',
      'data',
      'auto-consumer-impact.json'
    );
    fs.mkdirSync(consumerDir, { recursive: true });

    const failFetch = path.join(dir, 'fail-fetch.cjs');
    fs.writeFileSync(
      failFetch,
      "globalThis.fetch = async () => { throw new Error('offline fixture'); };"
    );

    const res = spawnSync(
      process.execPath,
      ['--require', failFetch, 'scripts/daily-stats-update.js', '--no-git'],
      { cwd: dir, encoding: 'utf-8' }
    );

    expect(res.status).not.toBe(0);
    expect(fs.readFileSync(statsPath, 'utf-8')).toBe(sentinel);
  });

  it('fetch-firms-snapshot exits non-zero when target path is a directory', () => {
    const dir = createSandbox();
    fs.mkdirSync(path.join(dir, 'public', 'firms-latest.json'), {
      recursive: true
    });
    const env = { ...process.env };
    delete env.FIRMS_MAP_KEY;

    const res = spawnSync(
      process.execPath,
      ['scripts/fetch-firms-snapshot.js'],
      { cwd: dir, env, encoding: 'utf-8' }
    );

    expect(res.status).not.toBe(0);
  });

  it('headline-monitor exits non-zero on corrupt seen-headlines.json and preserves auto-events.json', () => {
    const dir = createSandbox();
    fs.writeFileSync(
      path.join(dir, 'scripts', 'seen-headlines.json'),
      '{not-valid-json'
    );
    const eventsPath = path.join(dir, 'public', 'auto-events.json');
    const priorEvents = JSON.stringify([
      { id: 'existing-1', date: '2026-10-01' }
    ]);
    fs.writeFileSync(eventsPath, priorEvents);

    const res = spawnSync(
      process.execPath,
      ['scripts/headline-monitor.js', '--promote-only'],
      { cwd: dir, encoding: 'utf-8' }
    );

    expect(res.status).not.toBe(0);
    expect(fs.readFileSync(eventsPath, 'utf-8')).toBe(priorEvents);
  });

  it('headline-monitor exits non-zero when all RSS queries fail and exits zero on empty valid RSS feeds', () => {
    const dir = createSandbox();
    const seenPath = path.join(dir, 'scripts', 'seen-headlines.json');
    const priorSeen = JSON.stringify(['already-seen']);
    fs.writeFileSync(seenPath, priorSeen);

    const failFetch = path.join(dir, 'fail-fetch.cjs');
    fs.writeFileSync(
      failFetch,
      "globalThis.fetch = async () => { throw new Error('offline fixture'); };"
    );

    const env = { ...process.env, OBT_FETCH_DELAY_MS: '0' };
    const failed = spawnSync(
      process.execPath,
      ['--require', failFetch, 'scripts/headline-monitor.js'],
      { cwd: dir, env, encoding: 'utf-8' }
    );
    expect(failed.status).not.toBe(0);
    expect(fs.readFileSync(seenPath, 'utf-8')).toBe(priorSeen);

    const emptyRssFetch = path.join(dir, 'empty-rss-fetch.cjs');
    fs.writeFileSync(
      emptyRssFetch,
      `globalThis.fetch = async (url) => {
        if (String(url).includes('news.google.com/rss')) {
          return new Response('<rss><channel></channel></rss>', { status: 200 });
        }
        return new Response('<feed></feed>', { status: 200 });
      };`
    );

    const emptyRun = spawnSync(
      process.execPath,
      ['--require', emptyRssFetch, 'scripts/headline-monitor.js'],
      { cwd: dir, env, encoding: 'utf-8' }
    );
    expect(emptyRun.status).toBe(0);
    expect(fs.readFileSync(seenPath, 'utf-8')).toBe(priorSeen);
  });

  it('headline-monitor does not advance seen-headlines.json when event publication fails', () => {
    const dir = createSandbox();
    const seenPath = path.join(dir, 'scripts', 'seen-headlines.json');
    const priorSeen = JSON.stringify(['already-seen']);
    fs.writeFileSync(seenPath, priorSeen);
    fs.writeFileSync(path.join(dir, 'scripts', 'draft-events.json'), '[]');
    fs.mkdirSync(path.join(dir, 'public', 'auto-events.json'), {
      recursive: true
    });

    const rssItemFetch = path.join(dir, 'rss-item-fetch.cjs');
    const pubDate = new Date().toUTCString();
    fs.writeFileSync(
      rssItemFetch,
      `globalThis.fetch = async (url) => {
        if (String(url).includes('news.google.com/rss')) {
          return new Response(\`<rss><channel><item><title>Gaza ceasefire talks resume in Cairo - Reuters</title><link>https://reuters.com/1</link><pubDate>${pubDate}</pubDate><source>Reuters</source></item></channel></rss>\`, { status: 200 });
        }
        return new Response('<feed></feed>', { status: 200 });
      };`
    );

    const res = spawnSync(
      process.execPath,
      ['--require', rssItemFetch, 'scripts/headline-monitor.js'],
      {
        cwd: dir,
        env: { ...process.env, OBT_FETCH_DELAY_MS: '0' },
        encoding: 'utf-8'
      }
    );

    expect(res.status).not.toBe(0);
    expect(fs.readFileSync(seenPath, 'utf-8')).toBe(priorSeen);
  });

  it('validate-datasets accepts clean batches and rejects duplicates, archive overlaps, simulated FIRMS, and version mismatches', () => {
    const dir = createSandbox();
    seedMinimalValidDatasets(dir);

    const clean = spawnSync(
      process.execPath,
      ['scripts/validate-datasets.js', '--root', dir],
      { cwd: REPO_ROOT, encoding: 'utf-8' }
    );
    expect(clean.status).toBe(0);

    // Overlap between hot and archive must fail
    fs.writeFileSync(
      path.join(dir, 'public', 'auto-events-archive.json'),
      JSON.stringify([
        {
          id: 'auto-hot-1',
          date: '2025-01-01',
          title: 'Overlapping',
          category: 'escalation',
          lat: 32,
          lng: 35
        }
      ])
    );
    const overlapRes = spawnSync(
      process.execPath,
      ['scripts/validate-datasets.js', '--root', dir],
      { cwd: REPO_ROOT, encoding: 'utf-8' }
    );
    expect(overlapRes.status).toBe(1);
    expect(overlapRes.stderr).toContain('overlap');

    // Simulated FIRMS snapshot must fail
    seedMinimalValidDatasets(dir);
    fs.writeFileSync(
      path.join(dir, 'public', 'firms-latest.json'),
      JSON.stringify({
        type: 'FeatureCollection',
        features: [],
        metadata: { status: 'ok', fallback: true, source: 'simulated' }
      })
    );
    const simRes = spawnSync(
      process.execPath,
      ['scripts/validate-datasets.js', '--root', dir],
      { cwd: REPO_ROOT, encoding: 'utf-8' }
    );
    expect(simRes.status).toBe(1);
    expect(simRes.stderr).toContain('simulated');

    // datasetVersion mismatch must fail --memorial-only
    seedMinimalValidDatasets(dir);
    const anchors = JSON.parse(
      fs.readFileSync(
        path.join(dir, 'public', 'casualty-anchors.json'),
        'utf-8'
      )
    );
    anchors.datasetVersion = 'v-mismatch';
    fs.writeFileSync(
      path.join(dir, 'public', 'casualty-anchors.json'),
      JSON.stringify(anchors)
    );
    const mismatchRes = spawnSync(
      process.execPath,
      ['scripts/validate-datasets.js', '--memorial-only', '--root', dir],
      { cwd: REPO_ROOT, encoding: 'utf-8' }
    );
    expect(mismatchRes.status).toBe(1);
    expect(mismatchRes.stderr).toContain('datasetVersion mismatch');
  });
});

it.each([
  [
    'auto-events-daily-counts',
    (d) => {
      delete d.countsByDate['2025-01-01'];
    }
  ],
  [
    'auto-events-daily-counts',
    (d) => {
      d.countsByDate['2025-01-01'].total++;
    }
  ],
  [
    'auto-events-daily-counts',
    (d) => {
      d.countsByDate['2025-01-01'].byCategory = { other: 1 };
    }
  ],
  [
    'memorial-data',
    (d) => {
      delete d.datasetVersion;
    }
  ],
  [
    'casualty-anchors',
    (d) => {
      delete d.datasetVersion;
    }
  ],
  [
    'memorial-data',
    (d) => {
      d.individualRecords.push(d.individualRecords[0]);
    }
  ]
])('rejects inconsistent %s batches (%#)', (name, mutate) => {
  const dir = createSandbox();
  seedMinimalValidDatasets(dir);
  const file = path.join(dir, 'public', name + '.json');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  mutate(data);
  fs.writeFileSync(file, JSON.stringify(data));
  const result = spawnSync(
    process.execPath,
    ['scripts/validate-datasets.js', '--root', dir],
    { cwd: REPO_ROOT, encoding: 'utf8' }
  );
  expect(result.status).toBe(1);
  expect(result.stderr).toMatch(
    /index differs|datasetVersion mismatch|duplicate record id/
  );
});
