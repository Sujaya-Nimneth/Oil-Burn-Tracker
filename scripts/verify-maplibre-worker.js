#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SOURCE_WORKER = path.join(
  ROOT,
  'node_modules',
  'maplibre-gl',
  'dist',
  'maplibre-gl-worker.mjs'
);
const EXPORTED_WORKER = path.join(ROOT, 'out', 'maplibre-gl-worker.js');

if (!fs.existsSync(SOURCE_WORKER)) {
  console.error(
    `[verify-worker] Missing installed MapLibre worker: ${SOURCE_WORKER}`
  );
  process.exit(1);
}

if (!fs.existsSync(EXPORTED_WORKER)) {
  console.error(`[verify-worker] Missing exported worker: ${EXPORTED_WORKER}`);
  process.exit(1);
}

const srcBuf = fs.readFileSync(SOURCE_WORKER);
const outBuf = fs.readFileSync(EXPORTED_WORKER);

if (outBuf.length === 0) {
  console.error(`[verify-worker] Exported worker is empty: ${EXPORTED_WORKER}`);
  process.exit(1);
}

if (!srcBuf.equals(outBuf)) {
  console.error(
    `[verify-worker] Byte mismatch between ${EXPORTED_WORKER} (${outBuf.length}B) and ${SOURCE_WORKER} (${srcBuf.length}B)`
  );
  process.exit(1);
}

console.log(
  `[verify-worker] Verified out/maplibre-gl-worker.js (${outBuf.length} bytes) matches installed MapLibre worker.`
);
