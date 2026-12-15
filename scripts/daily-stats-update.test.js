import { describe, it, expect } from 'vitest';
import lib from './daily-stats-update.js';

const {
  MODEL_VERSION,
  dateHash,
  seededRandom,
  getPhaseTargets,
  resolveCausalMarketInput,
  generateConsumerImpact,
  shouldEmitCheckpoint,
  daysSince,
  generateDays
} = lib;

describe('deterministic randomness', () => {
  it('hashes the same date to the same value', () => {
    expect(dateHash('2026-03-15')).toBe(dateHash('2026-03-15'));
    expect(dateHash('2026-03-15')).not.toBe(dateHash('2026-03-16'));
  });

  it('produces seeded values in [0, 1)', () => {
    for (let i = 0; i < 500; i++) {
      const v = seededRandom(i);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
    expect(seededRandom(42)).toBe(seededRandom(42));
  });
});

describe('phase-aware targets', () => {
  it('returns the acute Gulf phase through April 2026', () => {
    const t = getPhaseTargets('2026-04-30');
    expect(t.oilTarget).toBe(106);
    expect(t.phaseLabel).toContain('Hormuz');
  });

  it('switches to the escort-corridor phase from May 2026', () => {
    const t = getPhaseTargets('2026-06-15');
    expect(t.oilTarget).toBe(94);
    expect(t.dailyKilled).toBe(65);
  });

  it('uses live prices in phase 3 with sane fallbacks', () => {
    const t = getPhaseTargets('2026-10-01');
    expect(t.oilTarget).toBe(88); // no live feed → fallback
    const live = getPhaseTargets('2026-10-01', { brent: 101.4, natGas: 4.2 });
    expect(live.oilTarget).toBe(101);
    expect(live.natGasTarget).toBe(4.2);
  });
});

describe('date helpers and fixed checkpoint cadence', () => {
  it('counts whole days between ISO dates', () => {
    expect(daysSince('2026-03-01', '2026-03-31')).toBe(30);
  });

  it('generates every day after the baseline through today', () => {
    const days = generateDays('2026-03-27', '2026-03-30');
    expect(days).toEqual(['2026-03-28', '2026-03-29', '2026-03-30']);
  });

  it('keeps finalized historical checkpoints invariant as today advances', () => {
    expect(shouldEmitCheckpoint('2026-11-10', '2026-11-21')).toBe(true);
    expect(shouldEmitCheckpoint('2026-11-10', '2026-12-30')).toBe(true);
    expect(shouldEmitCheckpoint('2026-06-05', '2026-06-10')).toBe(true);
    expect(shouldEmitCheckpoint('2026-06-05', '2026-12-30')).toBe(true);
  });
});

describe('causal market inputs and history invariance', () => {
  it('applies today spot quotes strictly to today without mutating earlier dates', () => {
    const today = '2026-11-21';
    const yesterday = '2026-11-20';
    expect(
      resolveCausalMarketInput(yesterday, {
        livePrices: { brent: 120, natGas: 6.5 },
        today
      })
    ).toEqual({ isLiveSource: false });

    expect(
      resolveCausalMarketInput(today, {
        livePrices: { brent: 120, natGas: 6.5 },
        today
      })
    ).toEqual({ brent: 120, natGas: 6.5, isLiveSource: true });
  });

  it('produces identical prior history for Brent=80 vs Brent=120 on today and stamps modelVersion/revisions', () => {
    const today = '2026-11-21';
    const days = generateDays('2026-03-27', today);
    const marketInputs = {
      schemaVersion: 1,
      modelVersion: MODEL_VERSION,
      inputsByDate: {
        '2026-11-15': { brent: 92.5, natGas: 4.8 }
      },
      revisions: {
        '2026-11-15': { reason: 'Corrected ICE Brent close' }
      }
    };

    const runLow = generateConsumerImpact(
      days,
      today,
      { brent: 80, natGas: 4.0 },
      marketInputs
    );
    const runHigh = generateConsumerImpact(
      days,
      today,
      { brent: 120, natGas: 8.0 },
      marketInputs
    );

    const yLow = runLow.find((r) => r.date === '2026-11-20');
    const yHigh = runHigh.find((r) => r.date === '2026-11-20');
    expect(yLow).toEqual(yHigh);

    const revEntry = runLow.find((r) => r.date === '2026-11-15');
    expect(revEntry?.modelVersion).toBe(MODEL_VERSION);
    expect(revEntry?.revisionReason).toBe('Corrected ICE Brent close');
    expect(revEntry?.source).toContain('Dated market quote');

    const tLow = runLow.find((r) => r.date === today);
    const tHigh = runHigh.find((r) => r.date === today);
    expect(tHigh?.oilPriceBbl).toBeGreaterThan(tLow?.oilPriceBbl);
  });
});
