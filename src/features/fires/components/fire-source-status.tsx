'use client';

import { useFireStore } from '@/stores/fire-store';
import { fetchFiresOnce } from '@/features/map/hooks/use-fire-data';
import { IconRefresh, IconSatellite } from '@tabler/icons-react';

function formatUtcTimestamp(date: Date | null): string {
  if (!date || Number.isNaN(date.getTime())) return 'not yet refreshed';
  return date.toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
}

export default function FireSourceStatus({
  compact = false
}: {
  compact?: boolean;
}) {
  const status = useFireStore((s) => s.fireDataStatus);
  const sourceLabel = useFireStore((s) => s.fireSourceLabel);
  const observationDays = useFireStore((s) => s.fireObservationDays);
  const lastSuccessfulAt = useFireStore((s) => s.fireLastSuccessfulAt);
  const loading = useFireStore((s) => s.loading);
  const error = useFireStore((s) => s.error);
  const count = useFireStore((s) => s.fireData.features.length);

  const statusTone =
    status === 'live'
      ? 'border-emerald-200 bg-emerald-50/70 text-emerald-900 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-200'
      : status === 'snapshot'
        ? 'border-blue-200 bg-blue-50/70 text-blue-900 dark:border-blue-900/50 dark:bg-blue-950/30 dark:text-blue-200'
        : status === 'stale'
          ? 'border-amber-200 bg-amber-50/80 text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200'
          : 'border-zinc-200 bg-zinc-50 text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-300';

  const windowLabel = observationDays
    ? `${observationDays * 24}h window (${observationDays}d)`
    : '2-day window';

  return (
    <div
      className={`rounded-lg border px-2.5 py-2 text-xs ${statusTone}`}
      data-testid='fire-source-status'
    >
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <div className='flex min-w-0 items-center gap-1.5 font-medium'>
          <IconSatellite className='h-3.5 w-3.5 shrink-0' />
          <span className='truncate'>
            {loading && status === 'idle'
              ? 'Loading NASA FIRMS detections...'
              : sourceLabel || 'NASA FIRMS VIIRS'}
          </span>
        </div>
        <button
          type='button'
          onClick={() => void fetchFiresOnce(true)}
          disabled={loading}
          className='inline-flex shrink-0 cursor-pointer items-center gap-1 rounded border border-current/20 px-2 py-0.5 text-[11px] font-semibold transition-colors hover:bg-black/5 disabled:opacity-50 dark:hover:bg-white/10'
        >
          <IconRefresh className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
          {loading ? 'Refreshing' : 'Retry'}
        </button>
      </div>

      <div className='mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] opacity-85'>
        <span>Window: {windowLabel}</span>
        <span>·</span>
        <span>Last success: {formatUtcTimestamp(lastSuccessfulAt)}</span>
        {!compact &&
          (status === 'live' ||
            status === 'snapshot' ||
            status === 'stale') && (
            <>
              <span>·</span>
              <span>{count} regional detections</span>
            </>
          )}
      </div>

      {error && (
        <div className='mt-1 text-[11px] font-medium opacity-90'>{error}</div>
      )}
    </div>
  );
}
