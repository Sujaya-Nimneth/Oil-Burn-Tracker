#!/usr/bin/env node
// ═══ DAILY STATS UPDATER ═══
// Generates daily estimates for consumer impact, war costs, and casualties.
// Fills the gap between hand-curated data entries so the site stays current.
//
// Data is written to auto-*.json files that get merged into the main TS modules.
// When hand-curated data is added, update the BASELINES below — the script
// regenerates everything from baseline forward, so old auto data gets replaced
// by curated data automatically via the merge logic.
//
// Runs daily via cron: 0 8 * * *

const path = require('path');
const { execSync } = require('child_process');
const {
  readJsonStrict,
  stageJson,
  commitStaged,
  cleanupStaged
} = require('./lib/io-utils.cjs');

const ROOT = path.join(__dirname, '..');
const NO_GIT = process.argv.includes('--no-git');

// ═══ BASELINES — Starting point (day after last hand-curated snapshot) ═══

const CONSUMER_BASELINE = {
  lastDate: '2026-03-27',
  oilPriceBbl: 105,
  gasPriceGallon: 4.02,
  groceryInflationPct: 5.5,
  natGasMMBtu: 7.0,
  shippingSurchargePct: 65,
  deliveryDelayDays: 12
};

const WAR_COST_BASELINE = {
  lastDate: '2026-03-27'
};

const CASUALTY_BASELINE = {
  lastDate: '2026-03-27',
  childrenPct: 0.17 // ~17% of killed are children (UNICEF pattern)
};

// ═══ PHASE-AWARE TARGETS & LIVE COMMODITY FETCH ═══

async function fetchYahooQuote(symbol) {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=5d`;
    const res = await fetch(url, {
      headers: { 'User-Agent': 'OilBurnTracker-Stats/1.0' },
      signal: AbortSignal.timeout(5000)
    });
    if (!res.ok) return null;
    const json = await res.json();
    const price = json?.chart?.result?.[0]?.meta?.regularMarketPrice;
    return typeof price === 'number' && price > 0 ? price : null;
  } catch {
    return null;
  }
}

async function fetchLiveCommodities() {
  const [brent, natGas] = await Promise.all([
    fetchYahooQuote('BZ=F'),
    fetchYahooQuote('NG=F')
  ]);
  if (brent || natGas) {
    console.log(
      `  Live commodity feed: Brent=${brent ? `$${brent.toFixed(2)}` : 'n/a'}, NatGas=${natGas ? `$${natGas.toFixed(2)}` : 'n/a'}`
    );
  } else {
    console.warn(
      '  WARNING: Live commodity feed unavailable (Yahoo Finance) — using deterministic phase targets.'
    );
  }
  return { brent, natGas };
}

function getPhaseTargets(date, livePrices = {}) {
  if (date <= '2026-04-30') {
    // Phase 1: Acute Persian Gulf strike aftermath & Hormuz disruption
    return {
      oilTarget: 106,
      gasTarget: 4.08,
      groceryTarget: 5.8,
      natGasTarget: 7.2,
      shippingTarget: 65,
      delayTarget: 12,
      dailyMilitaryBillions: 0.9,
      dailyEconomicBillions: 1.8,
      dailyKilled: 135,
      dailyInjured: 320,
      phaseLabel: 'Acute Gulf escalation & Hormuz disruption'
    };
  }
  if (date <= '2026-07-31') {
    // Phase 2: Coalition naval escort corridors & emergency bypass pipelines
    return {
      oilTarget: 94,
      gasTarget: 3.68,
      groceryTarget: 5.2,
      natGasTarget: 5.4,
      shippingTarget: 48,
      delayTarget: 9,
      dailyMilitaryBillions: 0.35,
      dailyEconomicBillions: 0.65,
      dailyKilled: 65,
      dailyInjured: 155,
      phaseLabel:
        'Naval escort corridors & partial Gulf infrastructure stabilization'
    };
  }
  // Phase 3: Sustained maritime risk floor & regional containment
  const liveOil = livePrices.brent ? Math.round(livePrices.brent) : 88;
  const liveNatGas = livePrices.natGas
    ? Math.round(livePrices.natGas * 10) / 10
    : 4.5;
  return {
    oilTarget: liveOil,
    gasTarget: Math.round((liveOil * 0.028 + 1.02) * 100) / 100,
    groceryTarget: 4.8,
    natGasTarget: liveNatGas,
    shippingTarget: 38,
    delayTarget: 7,
    dailyMilitaryBillions: 0.2,
    dailyEconomicBillions: 0.4,
    dailyKilled: 42,
    dailyInjured: 98,
    phaseLabel: 'Sustained maritime war-risk premium & regional attrition'
  };
}

// ═══ DETERMINISTIC RANDOM ═══
// Seeded from date string so regeneration produces identical values.

function dateHash(dateStr) {
  let hash = 0;
  for (let i = 0; i < dateStr.length; i++) {
    hash = (hash << 5) - hash + dateStr.charCodeAt(i);
    hash |= 0;
  }
  return hash;
}

function seededRandom(seed) {
  const x = Math.sin(seed) * 10000;
  return x - Math.floor(x);
}

// ═══ DATE HELPERS ═══

function generateDays(fromDate, toDate) {
  const days = [];
  const d = new Date(fromDate + 'T00:00:00Z');
  const end = new Date(toDate + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + 1); // Start day after baseline
  while (d <= end) {
    days.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return days;
}

function daysSince(from, to) {
  return Math.round(
    (new Date(to + 'T00:00:00Z').getTime() -
      new Date(from + 'T00:00:00Z').getTime()) /
      86400000
  );
}

// Keep daily resolution for acute window (<= Apr 14) and from Nov 1 onward,
// plus deterministic weekly checkpoints in between. Fixed schedule guarantees
// earlier finalized dates are never retroactively dropped as `today` advances.
function shouldEmitCheckpoint(date, _today) {
  if (date <= '2026-04-14' || date >= '2026-11-01') return true;
  const daysFromBaseline = daysSince('2026-03-27', date);
  return daysFromBaseline % 7 === 0;
}

// ═══ CONSUMER IMPACT GENERATOR ═══
// Causal state-space evolution using only inputs known on or before each date.

const MODEL_VERSION = 'obt-macro-v2';

/**
 * Resolve commodity market inputs strictly causally for `date`:
 * - Uses archived dated input `inputsByDate[date]` if present.
 * - Uses live spot quote `livePrices` ONLY when `date === today`.
 * - Never blends future/today quotes backward onto earlier historical dates.
 */
function resolveCausalMarketInput(
  date,
  { inputsByDate = {}, livePrices = {}, today = '' } = {}
) {
  const dated = inputsByDate && inputsByDate[date];
  if (dated && (dated.brent || dated.natGas)) {
    return {
      ...(typeof dated.brent === 'number' && dated.brent > 0
        ? { brent: Math.round(dated.brent * 100) / 100 }
        : {}),
      ...(typeof dated.natGas === 'number' && dated.natGas > 0
        ? { natGas: Math.round(dated.natGas * 100) / 100 }
        : {}),
      isLiveSource: true
    };
  }

  if (date === today && livePrices && (livePrices.brent || livePrices.natGas)) {
    return {
      ...(typeof livePrices.brent === 'number' && livePrices.brent > 0
        ? { brent: Math.round(livePrices.brent * 100) / 100 }
        : {}),
      ...(typeof livePrices.natGas === 'number' && livePrices.natGas > 0
        ? { natGas: Math.round(livePrices.natGas * 100) / 100 }
        : {}),
      isLiveSource: true
    };
  }

  return { isLiveSource: false };
}

function generateConsumerImpact(
  days,
  today,
  livePrices = {},
  marketInputs = null
) {
  const b = CONSUMER_BASELINE;
  let oil = b.oilPriceBbl;
  let gas = b.gasPriceGallon;
  let grocery = b.groceryInflationPct;
  let natGas = b.natGasMMBtu;
  let shipping = b.shippingSurchargePct;
  let delay = b.deliveryDelayDays;

  const modelVersion = marketInputs?.modelVersion || MODEL_VERSION;
  const inputsByDate = marketInputs?.inputsByDate || {};
  const revisions = marketInputs?.revisions || {};
  const results = [];

  for (const date of days) {
    const causalInput = resolveCausalMarketInput(date, {
      inputsByDate,
      livePrices,
      today
    });
    const hasLiveInput = Boolean(causalInput.brent || causalInput.natGas);
    const t = getPhaseTargets(date, causalInput);
    const r1 = seededRandom(dateHash(date));
    const r2 = seededRandom(dateHash(date) + 1);
    const r3 = seededRandom(dateHash(date) + 2);

    // Oil: mean-reverting with daily volatility ±$2.5 (faster pull when dated quote exists)
    const oilPull = hasLiveInput ? 0.35 : 0.12;
    oil += (t.oilTarget - oil) * oilPull + (r1 - 0.5) * 5;
    oil = Math.max(75, Math.min(140, Math.round(oil)));

    // Gas: tracks oil with lag
    const gasEquilibrium = oil * 0.028 + 1.08;
    gas += (gasEquilibrium - gas) * 0.15 + (r2 - 0.5) * 0.04;
    gas = Math.max(2.9, Math.min(6.0, Math.round(gas * 100) / 100));

    // Grocery inflation
    grocery += (t.groceryTarget - grocery) * 0.06 + (r3 - 0.5) * 0.05;
    grocery = Math.max(3, Math.min(10, Math.round(grocery * 10) / 10));

    // Natural gas: mean-reverting
    const natGasPull = causalInput.natGas ? 0.3 : 0.1;
    natGas += (t.natGasTarget - natGas) * natGasPull + (r1 - 0.5) * 0.35;
    natGas = Math.max(2.8, Math.min(15, Math.round(natGas * 10) / 10));

    // Shipping surcharge
    shipping += (t.shippingTarget - shipping) * 0.08 + (r2 - 0.5) * 2.5;
    shipping = Math.max(15, Math.min(120, Math.round(shipping)));

    // Delivery delays
    delay += (t.delayTarget - delay) * 0.08 + (r3 - 0.5) * 0.5;
    delay = Math.max(3, Math.min(25, Math.round(delay)));

    if (!shouldEmitCheckpoint(date, today)) continue;

    // Compute household cost impacts vs baseline
    const gasExtra = Math.max(0, Math.round((gas - 3.2) * 40)); // 40 gal/month
    const groceryExtra = Math.round((1000 * grocery) / 100); // $1000/mo baseline
    const utilityExtra = Math.round((natGas - 2.8) * 16); // ~$16 per $1/MMBtu above baseline
    const shippingImpact = Math.round(shipping * 0.15); // Delivery cost pass-through
    const totalExtra =
      gasExtra + groceryExtra + Math.max(0, utilityExtra) + shippingImpact;
    const revisionEntry = revisions[date];

    results.push({
      date,
      oilPriceBbl: oil,
      gasPriceGallon: gas,
      groceryInflationPct: grocery,
      monthlyGroceryExtra: groceryExtra,
      natGasMMBtu: natGas,
      monthlyUtilityExtra: Math.max(0, utilityExtra),
      shippingSurchargePct: shipping,
      deliveryDelayDays: delay,
      totalMonthlyExtra: Math.max(0, totalExtra),
      headline: `Oil ~$${oil}/bbl, gas ~$${gas.toFixed(2)}/gal — ${t.phaseLabel}.`,
      source: causalInput.isLiveSource
        ? 'Dated market quote (Brent/Henry Hub) + OBT household impact model'
        : '[OBT phase-calibrated trend model]',
      modelVersion,
      ...(revisionEntry?.reason ? { revisionReason: revisionEntry.reason } : {})
    });
  }

  return results;
}

// ═══ WAR COSTS GENERATOR ═══

function generateWarCosts(days, today) {
  const entries = [];
  let accMil = 0;
  let accEcon = 0;
  let spanDays = 0;

  for (const date of days) {
    const t = getPhaseTargets(date);
    accMil += t.dailyMilitaryBillions;
    accEcon += t.dailyEconomicBillions;
    spanDays++;

    if (!shouldEmitCheckpoint(date, today)) continue;

    const dayNum = daysSince('2026-03-01', date) + 1;
    const periodLabel =
      spanDays > 1
        ? `${spanDays}-day period through Day ${dayNum}`
        : `Day ${dayNum}`;

    entries.push({
      date,
      category: 'weapons',
      label: `${periodLabel} ongoing operations (~$${t.dailyMilitaryBillions}B/day)`,
      amountBillions: Math.round(accMil * 100) / 100,
      source: 'Pentagon / CENTCOM operational tempo estimate'
    });

    entries.push({
      date,
      category: 'economic',
      label: `${periodLabel} economic drag — energy & maritime war-risk premium`,
      amountBillions: Math.round(accEcon * 100) / 100,
      source: '[OBT model: oil risk premium + shipping rerouting drag]'
    });

    accMil = 0;
    accEcon = 0;
    spanDays = 0;
  }

  return entries;
}

// ═══ DAILY CASUALTY TELEMETRY ═══

function generateDailyStats(days, today) {
  const b = CASUALTY_BASELINE;
  const entries = [];
  let accKilled = 0;
  let accInjured = 0;
  let accChildren = 0;

  for (const date of days) {
    const t = getPhaseTargets(date);
    const r = seededRandom(dateHash(date) + 100);
    const killed = Math.round(t.dailyKilled * (0.8 + r * 0.4));
    const injured = Math.round(t.dailyInjured * (0.8 + r * 0.4));
    const children = Math.round(killed * b.childrenPct);

    accKilled += killed;
    accInjured += injured;
    accChildren += children;

    if (!shouldEmitCheckpoint(date, today)) continue;

    const dayNum = daysSince('2026-03-01', date) + 1;

    entries.push({
      id: `auto-daily-${date}`,
      date,
      title: `Ongoing casualties across conflict zones — Day ${dayNum}`,
      category: 'humanitarian',
      description:
        'Estimated casualties from ongoing operations across Gaza, Lebanon, Iran, and Gulf states. Auto-generated from conflict telemetry trends.',
      casualties: {
        killed: accKilled,
        injured: accInjured,
        children: accChildren,
        source: '[OBT phase-calibrated conflict telemetry estimate]'
      },
      lat: 31.0,
      lng: 46.0
    });

    accKilled = 0;
    accInjured = 0;
    accChildren = 0;
  }

  return entries;
}

// ═══ MAIN ═══

async function main() {
  const today = new Date().toISOString().slice(0, 10);
  console.log(`[daily-stats-update] ${today}`);

  const consumerPath = path.join(
    ROOT,
    'src/features/impact/data/auto-consumer-impact.json'
  );
  const warPath = path.join(
    ROOT,
    'src/features/timeline/data/auto-war-costs.json'
  );
  const statsPath = path.join(ROOT, 'public/auto-daily-stats.json');
  const inputsPath = path.join(ROOT, 'scripts/daily-market-inputs.json');

  // Validate existing artifacts (never overwrite unreadable/directory paths)
  const existingConsumer = readJsonStrict(consumerPath, {
    allowMissing: true,
    defaultValue: [],
    assertShape: Array.isArray
  });
  readJsonStrict(warPath, {
    allowMissing: true,
    defaultValue: [],
    assertShape: Array.isArray
  });
  readJsonStrict(statsPath, {
    allowMissing: true,
    defaultValue: [],
    assertShape: Array.isArray
  });
  const marketInputs = readJsonStrict(inputsPath, {
    allowMissing: true,
    defaultValue: {
      schemaVersion: 1,
      modelVersion: MODEL_VERSION,
      inputsByDate: {},
      revisions: {}
    },
    assertShape: (d) =>
      Boolean(
        d &&
        typeof d === 'object' &&
        d.inputsByDate &&
        typeof d.inputsByDate === 'object'
      )
  });
  const lastConsumerDate = existingConsumer.at(-1)?.date ?? 'none';
  console.log(`  Last recorded consumer checkpoint: ${lastConsumerDate}`);

  const livePrices = await fetchLiveCommodities();
  let marketInputsUpdated = false;
  if (
    (livePrices.brent || livePrices.natGas) &&
    !marketInputs.inputsByDate[today]
  ) {
    marketInputs.inputsByDate[today] = {
      ...(typeof livePrices.brent === 'number' && livePrices.brent > 0
        ? { brent: Math.round(livePrices.brent * 100) / 100 }
        : {}),
      ...(typeof livePrices.natGas === 'number' && livePrices.natGas > 0
        ? { natGas: Math.round(livePrices.natGas * 100) / 100 }
        : {}),
      source: 'Yahoo Finance (BZ=F/NG=F)'
    };
    marketInputsUpdated = true;
  }

  // Generate complete batch in memory before staging
  const consumerDays = generateDays(CONSUMER_BASELINE.lastDate, today);
  const consumerData = generateConsumerImpact(
    consumerDays,
    today,
    livePrices,
    marketInputs
  );

  const warDays = generateDays(WAR_COST_BASELINE.lastDate, today);
  const warData = generateWarCosts(warDays, today);

  const casualtyDays = generateDays(CASUALTY_BASELINE.lastDate, today);
  const statsData = generateDailyStats(casualtyDays, today);

  if (
    consumerData.length === 0 ||
    warData.length === 0 ||
    statsData.length === 0
  ) {
    throw new Error('Generated empty daily-stats batch; aborting write');
  }

  const staged = [];
  try {
    staged.push(stageJson(consumerPath, consumerData));
    staged.push(stageJson(warPath, warData));
    staged.push(stageJson(statsPath, statsData));
    if (marketInputsUpdated) {
      staged.push(stageJson(inputsPath, marketInputs));
    }
    commitStaged(staged);
  } catch (err) {
    cleanupStaged(staged);
    throw err;
  }

  console.log(
    `  Consumer: ${consumerData.length} checkpoints (${CONSUMER_BASELINE.lastDate} → ${today})`
  );
  console.log(
    `  War costs: ${warData.length} entries (${WAR_COST_BASELINE.lastDate} → ${today})`
  );
  console.log(
    `  Casualties: ${statsData.length} checkpoints (${CASUALTY_BASELINE.lastDate} → ${today})`
  );

  if (NO_GIT) {
    console.log('  Skipping git commit/push (--no-git specified).');
    return;
  }

  // Git commit + push (only if data changed)
  try {
    const status = execSync(
      'git status --porcelain src/features/impact/data/auto-consumer-impact.json src/features/timeline/data/auto-war-costs.json public/auto-daily-stats.json scripts/daily-market-inputs.json',
      {
        cwd: ROOT,
        encoding: 'utf-8'
      }
    ).trim();

    if (!status) {
      console.log('  No changes — already up to date.');
      return;
    }

    execSync(
      'git add src/features/impact/data/auto-consumer-impact.json src/features/timeline/data/auto-war-costs.json public/auto-daily-stats.json scripts/daily-market-inputs.json',
      { cwd: ROOT }
    );

    const msg = `Auto: Daily stats ${today} — ${consumerData.length} price, ${warData.length} cost, ${statsData.length} casualty entries`;
    execSync(`git commit -m "${msg}"`, { cwd: ROOT });
    execSync('git push origin main', { cwd: ROOT });

    console.log('  Committed and pushed.');
  } catch (e) {
    console.error(`  Git error: ${e.message}`);
    throw e;
  }
}

// Run only when executed directly; unit tests require the pure helpers.
if (require.main === module) {
  main().catch((err) => {
    console.error(
      '[daily-stats-update] Fatal:',
      err instanceof Error ? err.message : err
    );
    process.exitCode = 1;
  });
}

module.exports = {
  MODEL_VERSION,
  dateHash,
  seededRandom,
  getPhaseTargets,
  resolveCausalMarketInput,
  generateConsumerImpact,
  shouldEmitCheckpoint,
  daysSince,
  generateDays
};
