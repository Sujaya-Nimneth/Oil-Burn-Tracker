'use client';

import { useRef, useState, useEffect, useMemo, useCallback } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  sourcedLivesLost,
  CATEGORY_ICONS,
  type LifeLost
} from '@/features/memorial/data/lives-lost';
import {
  formatRegistrySummary,
  REGION_NAMES
} from '@/features/memorial/lib/memorial-templates';
import {
  parseMemorialDataset,
  parseSavedMemorialProgress,
  resolveSavedMemorialIndex,
  type IndividualMemorialRecord,
  type ParsedMemorialDataset
} from '@/features/memorial/lib/memorial-data';
import { getCasualtiesUpTo } from '@/features/timeline/data/conflict-events';
import { useEventsStore, useTimelineData } from '@/stores/events-store';
import { useFireStore } from '@/stores/fire-store';
import { sanitizeUrl } from '@/lib/format';
import { IconHeart } from '@tabler/icons-react';
import DatasetStatusBanner from '@/components/layout/dataset-status-banner';
import HistoricalDateBanner from '@/components/layout/historical-date-banner';
import SubmitDialog from '@/features/memorial/components/submit-dialog';

const STORAGE_KEY = 'memorial-scroll-state-v2';

/* ── Data loader with AbortController + error/retry ── */
function useMemorialData() {
  const [dataset, setDataset] = useState<ParsedMemorialDataset | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();

    fetch('/memorial-data.json', { signal: controller.signal })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<unknown>;
      })
      .then((raw) => {
        setDataset(parseMemorialDataset(raw));
        setError(null);
        setLoading(false);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setError(
          err instanceof Error
            ? err.message
            : 'Unable to load the full memorial dataset.'
        );
        setLoading(false);
      });

    return () => {
      controller.abort();
    };
  }, [attempt]);

  const retry = useCallback(() => {
    setLoading(true);
    setError(null);
    setAttempt((n) => n + 1);
  }, []);

  return { dataset, loading, error, retry };
}

/* ── Saved position ── */
function getSavedProgress() {
  if (typeof window === 'undefined') return null;
  try {
    return parseSavedMemorialProgress(localStorage.getItem(STORAGE_KEY));
  } catch {
    return null;
  }
}

function saveProgress(
  recordId: string | null,
  datasetVersion: string,
  index: number
) {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ recordId, datasetVersion, index })
    );
  } catch {}
}

function formatAge(age: number): string {
  if (age < 0) return 'Age not recorded';
  if (age === 0) return 'Under 1 year';
  if (age === 1) return '1 year old';
  return `Age ${age}`;
}

function formatDate(d: string): string {
  if (!d) return '';
  try {
    const date = new Date(d + 'T00:00:00Z');
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC'
    });
  } catch {
    return '';
  }
}

/* ── Sourced documented entry ── */
function FeaturedEntry({ entry, number }: { entry: LifeLost; number: number }) {
  const safeSourceUrl = sanitizeUrl(entry.sourceUrl);
  return (
    <div className='border-b border-zinc-900/80 py-5'>
      <div className='flex items-start gap-4'>
        <div className='w-16 shrink-0 pt-0.5 text-right md:w-20'>
          <span className='font-[family-name:var(--font-playfair)] text-3xl font-normal tracking-tight text-zinc-400 tabular-nums md:text-4xl'>
            {number.toLocaleString()}
          </span>
        </div>
        <div className='min-w-0 flex-1'>
          <div className='flex items-start gap-2'>
            <span className='mt-0.5 shrink-0 text-base opacity-30' aria-hidden>
              {CATEGORY_ICONS[entry.category]}
            </span>
            <div>
              <div className='text-xl leading-snug font-bold text-white md:text-2xl'>
                {entry.humanity}
              </div>
            </div>
          </div>
          <div className='mt-2 ml-7 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-zinc-400'>
            {entry.age !== undefined && (
              <span className='tabular-nums'>{formatAge(entry.age)}</span>
            )}
            <span>{entry.region}</span>
            {entry.source && (
              <>
                <span className='text-zinc-600'>·</span>
                {safeSourceUrl ? (
                  <a
                    href={safeSourceUrl}
                    target='_blank'
                    rel='noopener noreferrer'
                    className='text-zinc-400 underline underline-offset-2 transition-colors hover:text-zinc-200'
                  >
                    Source: {entry.source}
                  </a>
                ) : (
                  <span className='text-zinc-400'>Source: {entry.source}</span>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ── Individual registry record (strictly factual demographics) ── */
function DataEntry({
  record,
  number,
  onRemember
}: {
  record: IndividualMemorialRecord;
  number: number;
  onRemember: (record: IndividualMemorialRecord) => void;
}) {
  const summary = useMemo(
    () => formatRegistrySummary(record.age, record.sex, record.region),
    [record.age, record.sex, record.region]
  );
  const dateStr = formatDate(record.reportDate);
  const regionName = REGION_NAMES[record.region] || 'Gaza';

  return (
    <div className='border-b border-zinc-900/60 py-4'>
      <div className='flex items-start gap-4'>
        <div className='w-16 shrink-0 pt-0.5 text-right md:w-20'>
          <span className='font-[family-name:var(--font-playfair)] text-2xl font-normal text-zinc-400 tabular-nums md:text-3xl'>
            {number.toLocaleString()}
          </span>
        </div>
        <div className='min-w-0 flex-1'>
          <div className='text-lg leading-snug text-zinc-200 md:text-xl'>
            {summary}
          </div>
          <div className='mt-1 flex flex-wrap items-center gap-x-2 text-xs text-zinc-400 tabular-nums'>
            <span>{formatAge(record.age)}</span>
            <span className='text-zinc-600'>·</span>
            <span>{regionName}</span>
            <span className='text-zinc-600'>·</span>
            <span>
              {dateStr && record.dateType === 'list_update'
                ? `MoH list update: ${dateStr}`
                : 'Report date not recorded'}
            </span>
            {record.id && (
              <>
                <span className='text-zinc-600'>·</span>
                <button
                  type='button'
                  onClick={() => onRemember(record)}
                  className='cursor-pointer text-zinc-400 underline-offset-2 transition-colors hover:text-white hover:underline'
                >
                  remember them
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ── Page ── */
export default function WhatWeLostPage() {
  'use no memo';
  useTimelineData(['dailyStats', 'casualtyAnchors']);
  const timelineDate = useFireStore((s) => s.timelineDate);
  const eventsWithTelemetry = useEventsStore((s) => s.eventsWithTelemetry);
  const casualtyAnchors = useEventsStore((s) => s.casualtyAnchors);
  const casualties = useMemo(
    () => getCasualtiesUpTo(eventsWithTelemetry, casualtyAnchors, timelineDate),
    [eventsWithTelemetry, casualtyAnchors, timelineDate]
  );
  const total = casualties.totalKilled;
  const { dataset, loading, error, retry } = useMemorialData();
  const scrollRef = useRef<HTMLDivElement>(null);
  const restoredRef = useRef(false);

  const records = useMemo(() => dataset?.individualRecords ?? null, [dataset]);
  const aggregates = useMemo(() => dataset?.aggregates ?? [], [dataset]);
  const aggregateTotal = useMemo(
    () => aggregates.reduce((sum, agg) => sum + agg.killed, 0),
    [aggregates]
  );

  const featuredCount = sourcedLivesLost.length;
  const datasetCount = records?.length ?? 0;
  const totalIndividualEntries = featuredCount + datasetCount;
  const datasetVersion = dataset?.datasetVersion ?? 'v1-legacy';

  const gazaCount = useMemo(() => {
    if (casualtyAnchors?.regions.gaza?.killed) {
      return casualtyAnchors.regions.gaza.killed;
    }
    if (records && records.length > 0) {
      return records.length;
    }
    return null;
  }, [casualtyAnchors, records]);

  // TanStack Virtual returns unmemoizable helpers; WhatWeLostPage opts out via 'use no memo' above.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: totalIndividualEntries,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => (i < featuredCount ? 130 : 90),
    overscan: 40
  });

  // Track furthest read position without reading localStorage during render
  const [currentIndex, setCurrentIndex] = useState(0);
  const [savedOffset, setSavedOffset] = useState(0);
  const [submitOpen, setSubmitOpen] = useState(false);
  const [submitRecordId, setSubmitRecordId] = useState<string | null>(null);
  const [submitRegion, setSubmitRegion] = useState<string>('');

  useEffect(() => {
    if (!records) return;
    const saved = getSavedProgress();
    setSavedOffset(resolveSavedMemorialIndex(records, saved, datasetVersion));
  }, [records, datasetVersion]);

  const handleRememberRecord = useCallback(
    (record: IndividualMemorialRecord) => {
      if (!record.id) return;
      setSubmitRecordId(record.id);
      setSubmitRegion(REGION_NAMES[record.region] || 'Gaza');
      setSubmitOpen(true);
    },
    []
  );

  const openGeneralSubmission = useCallback(() => {
    setSubmitRecordId(null);
    setSubmitRegion('');
    setSubmitOpen(true);
  }, []);

  const endIndex = virtualizer.range?.endIndex;
  useEffect(() => {
    if (endIndex !== undefined && records) {
      const last = endIndex + 1;
      setCurrentIndex(last);
      const recordIdx = Math.max(0, endIndex - featuredCount);
      const activeRecord = records[recordIdx];
      if (recordIdx > savedOffset) {
        setSavedOffset(recordIdx);
        saveProgress(activeRecord?.id ?? null, datasetVersion, recordIdx);
      }
    }
  }, [endIndex, records, featuredCount, savedOffset, datasetVersion]);

  // Restore scroll position on load (with timeout cleanup on unmount)
  useEffect(() => {
    if (loading || restoredRef.current || !records) return;
    const saved = getSavedProgress();
    const resolvedRecordIdx = resolveSavedMemorialIndex(
      records,
      saved,
      datasetVersion
    );
    restoredRef.current = true;
    if (resolvedRecordIdx > 10) {
      const targetRow = Math.min(
        featuredCount + Math.max(0, resolvedRecordIdx - 5),
        Math.max(0, totalIndividualEntries - 1)
      );
      const timer = setTimeout(() => {
        virtualizer.scrollToIndex(targetRow, { align: 'start' });
      }, 100);
      return () => clearTimeout(timer);
    }
  }, [
    loading,
    records,
    datasetVersion,
    featuredCount,
    totalIndividualEntries,
    virtualizer
  ]);

  return (
    <div className='relative min-h-0 w-full flex-1 bg-black'>
      <div className='h-full overflow-y-auto' ref={scrollRef}>
        {/* ── Sticky counter ── */}
        <div className='sticky top-0 z-10 border-b border-zinc-900/50 bg-black/90 backdrop-blur-sm'>
          <div className='mx-auto flex max-w-4xl items-center justify-between px-6 py-1.5 md:px-12'>
            <button
              type='button'
              onClick={() =>
                scrollRef.current?.scrollTo({ top: 0, behavior: 'instant' })
              }
              aria-label='Scroll back to top of memorial'
              className='cursor-pointer font-mono text-sm text-zinc-300 tabular-nums transition-colors hover:text-white'
            >
              {Math.min(currentIndex, totalIndividualEntries).toLocaleString()}{' '}
              of {totalIndividualEntries.toLocaleString()} individual entries
            </button>
            {savedOffset > 10 &&
              currentIndex < totalIndividualEntries - 100 && (
                <span className='text-xs text-zinc-400'>progress saved</span>
              )}
          </div>
        </div>

        {/* ── Collection vs. Selected-Date Ledger summary ── */}
        <div className='mx-auto mt-6 max-w-4xl space-y-4 px-6 md:px-12'>
          <HistoricalDateBanner />
          <DatasetStatusBanner />
          <div className='grid gap-3 md:grid-cols-2'>
            <div className='rounded-xl border border-zinc-800 bg-zinc-950 p-4'>
              <div className='text-xs font-semibold tracking-wider text-zinc-400 uppercase'>
                Memorial Collection
              </div>
              <div className='mt-1 font-[family-name:var(--font-playfair)] text-2xl font-normal text-white tabular-nums'>
                {(dataset?.totalCount ?? featuredCount).toLocaleString()}{' '}
                documented in registries
              </div>
              <p className='mt-1 text-xs text-zinc-400'>
                {featuredCount} sourced accounts ·{' '}
                {datasetCount.toLocaleString()} individual Gaza MoH records ·{' '}
                {aggregateTotal.toLocaleString()} regional aggregates (West
                Bank, Lebanon, Israel).
              </p>
              {dataset && (
                <div className='mt-1 font-mono text-[11px] text-zinc-500'>
                  Version: {dataset.datasetVersion}
                </div>
              )}
            </div>

            <div className='rounded-xl border border-zinc-800 bg-zinc-950 p-4'>
              <div className='text-xs font-semibold tracking-wider text-zinc-400 uppercase'>
                Conflict Ledger ({timelineDate})
              </div>
              <div className='mt-1 font-[family-name:var(--font-playfair)] text-2xl font-normal text-white tabular-nums'>
                {total.toLocaleString()}+ killed
              </div>
              <p className='mt-1 font-mono text-xs text-zinc-400 tabular-nums'>
                {casualties.documentedKilled.toLocaleString()} documented ·{' '}
                {casualties.estimatedKilled.toLocaleString()} estimated (OBT
                model)
              </p>
              {(casualties.overlappingEstimatedKilled > 0 ||
                casualties.undatedRegistryRecords > 0 ||
                casualties.flaggedRevisions.length > 0) && (
                <div className='mt-1.5 space-y-0.5 text-[11px] text-zinc-500 tabular-nums'>
                  {casualties.overlappingEstimatedKilled > 0 && (
                    <p>
                      Excludes{' '}
                      {casualties.overlappingEstimatedKilled.toLocaleString()}{' '}
                      model estimates overlapping covered registry dates.
                    </p>
                  )}
                  {casualties.undatedRegistryRecords > 0 && (
                    <p>
                      +{casualties.undatedRegistryRecords.toLocaleString()}{' '}
                      undated Gaza MoH records excluded from dated ledger
                      cutoff.
                    </p>
                  )}
                  {casualties.flaggedRevisions.length > 0 && (
                    <p className='text-amber-400'>
                      {casualties.flaggedRevisions.length} downward registry
                      revision
                      {casualties.flaggedRevisions.length > 1 ? 's' : ''}{' '}
                      flagged.
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* ── Regional aggregates (no individual demographic invention) ── */}
          {aggregates.length > 0 && (
            <div className='rounded-xl border border-zinc-800/80 bg-zinc-950/70 p-4'>
              <div className='flex flex-wrap items-center justify-between gap-2'>
                <div>
                  <h2 className='text-sm font-bold text-zinc-200'>
                    Regional Aggregate Registry Tolls
                  </h2>
                  <p className='text-xs text-zinc-400'>
                    Only aggregate counts are published for these regions — no
                    individual demographics or person-specific links are
                    generated.
                  </p>
                </div>
                <button
                  type='button'
                  onClick={openGeneralSubmission}
                  className='cursor-pointer rounded-md border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-zinc-800'
                >
                  Submit general memory
                </button>
              </div>
              <div className='mt-3 grid gap-2 sm:grid-cols-3'>
                {aggregates.map((agg) => (
                  <div
                    key={agg.region}
                    className='rounded-lg border border-zinc-800 bg-black/60 p-3'
                  >
                    <div className='text-xs font-semibold text-zinc-400'>
                      {agg.region}
                    </div>
                    <div className='mt-0.5 text-xl font-bold text-white tabular-nums'>
                      {agg.killed.toLocaleString()}
                    </div>
                    <div className='mt-1 text-[11px] text-zinc-400'>
                      {agg.asOf
                        ? `Coverage through ${formatDate(agg.asOf)}`
                        : 'Aggregate count'}
                    </div>
                    <div className='mt-0.5 text-[11px] text-zinc-500'>
                      {agg.source}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* ── Error banner if full dataset failed ── */}
        {error && (
          <div className='mx-auto mt-4 max-w-4xl px-6 md:px-12'>
            <div className='flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-900/60 bg-red-950/40 px-4 py-3 text-sm text-red-200'>
              <span>
                Unable to load the full registry dataset ({error}). Showing{' '}
                {featuredCount} sourced accounts.
              </span>
              <button
                type='button'
                onClick={retry}
                className='cursor-pointer rounded-md border border-red-700 bg-red-900/60 px-3 py-1 text-xs font-semibold text-white transition-colors hover:bg-red-800'
              >
                Retry
              </button>
            </div>
          </div>
        )}

        {/* ── Virtualized individual list ── */}
        <div className='mx-auto mt-4 max-w-4xl px-6 md:px-12'>
          {loading ? (
            <div className='py-20 text-center font-mono text-sm text-zinc-400'>
              <div>{total.toLocaleString()} people</div>
              <div className='mt-1 text-xs text-zinc-500'>
                {casualties.documentedKilled.toLocaleString()} documented ·{' '}
                {casualties.estimatedKilled.toLocaleString()} estimated (OBT
                model)
              </div>
            </div>
          ) : (
            <div
              style={{
                height: virtualizer.getTotalSize(),
                position: 'relative',
                width: '100%'
              }}
            >
              {virtualizer.getVirtualItems().map((virtualRow) => {
                const idx = virtualRow.index;
                const number = idx + 1;

                return (
                  <div
                    key={virtualRow.key}
                    data-index={virtualRow.index}
                    ref={virtualizer.measureElement}
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: '100%',
                      transform: `translateY(${virtualRow.start}px)`
                    }}
                  >
                    {idx < featuredCount ? (
                      <FeaturedEntry
                        entry={sourcedLivesLost[idx]}
                        number={number}
                      />
                    ) : records ? (
                      <DataEntry
                        record={records[idx - featuredCount]}
                        number={number}
                        onRemember={handleRememberRecord}
                      />
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* ── End ── */}
        <div className='mx-auto max-w-4xl px-6 py-16 md:px-12'>
          <div className='border-t border-zinc-800 pt-12'>
            <div className='font-[family-name:var(--font-playfair)] text-6xl font-normal text-white tabular-nums md:text-8xl'>
              {totalIndividualEntries.toLocaleString()}
            </div>
            <p className='mt-6 text-lg leading-relaxed text-zinc-400'>
              {error
                ? 'Showing sourced accounts while the full registry dataset is unavailable.'
                : 'You just scrolled past every individual entry in the registry.'}
            </p>

            <p className='mt-4 font-mono text-xs text-zinc-400 tabular-nums'>
              Across all theaters on {timelineDate}, the documented toll stands
              at {casualties.documentedKilled.toLocaleString()} killed
              (registry-anchored), plus{' '}
              {casualties.estimatedKilled.toLocaleString()} model-estimated
              deaths in periods or theaters without registries —{' '}
              {casualties.totalKilled.toLocaleString()} in total.
            </p>

            <div className='mt-10 space-y-2 border-t border-zinc-900 pt-6 text-sm text-zinc-400'>
              <div className='font-bold text-zinc-300'>Sources</div>
              <div>
                <a
                  href='https://data.techforpalestine.org/docs/killed-in-gaza/'
                  target='_blank'
                  rel='noopener noreferrer'
                  className='text-zinc-400 underline underline-offset-2 hover:text-zinc-200'
                >
                  Tech for Palestine —{' '}
                  {gazaCount ? `${gazaCount.toLocaleString()} ` : ''}identified
                  victims (Gaza)
                </a>
              </div>
              <div>
                <a
                  href='https://data.techforpalestine.org/docs/datasets/'
                  target='_blank'
                  rel='noopener noreferrer'
                  className='text-zinc-400 underline underline-offset-2 hover:text-zinc-200'
                >
                  Tech for Palestine — West Bank daily casualties
                </a>
              </div>
              <div>
                <a
                  href='https://airwars.org/moh-list/'
                  target='_blank'
                  rel='noopener noreferrer'
                  className='text-zinc-400 underline underline-offset-2 hover:text-zinc-200'
                >
                  Airwars — MoH identified victim list
                </a>
              </div>
              <div>
                <a
                  href='https://www.doctorswithoutborders.org/latest/remembering-our-colleagues-killed-gaza'
                  target='_blank'
                  rel='noopener noreferrer'
                  className='text-zinc-400 underline underline-offset-2 hover:text-zinc-200'
                >
                  MSF — Staff killed in Gaza
                </a>
              </div>
              <div>
                <a
                  href='https://cpj.org/2024/05/journalist-casualties-in-the-israel-gaza-conflict/'
                  target='_blank'
                  rel='noopener noreferrer'
                  className='text-zinc-400 underline underline-offset-2 hover:text-zinc-200'
                >
                  CPJ — Journalist casualties
                </a>
              </div>
              <div>
                <a
                  href='https://www.unrwa.org/resources/reports/unrwa-situation-report'
                  target='_blank'
                  rel='noopener noreferrer'
                  className='text-zinc-400 underline underline-offset-2 hover:text-zinc-200'
                >
                  UNRWA — Staff and teacher casualties
                </a>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Submit general memory FAB */}
      <button
        type='button'
        onClick={openGeneralSubmission}
        className='absolute right-4 bottom-4 z-20 flex cursor-pointer items-center gap-1.5 rounded-full border border-zinc-700 bg-zinc-900/90 px-4 py-2.5 shadow-lg backdrop-blur-sm transition-colors hover:bg-zinc-800'
        aria-label='Submit a memory'
      >
        <IconHeart className='h-4 w-4 text-zinc-200' />
        <span className='text-sm font-medium text-zinc-200'>
          Remember someone
        </span>
      </button>

      <SubmitDialog
        open={submitOpen}
        onOpenChange={setSubmitOpen}
        recordId={submitRecordId}
        datasetVersion={datasetVersion}
        defaultRegion={submitRegion}
      />
    </div>
  );
}
