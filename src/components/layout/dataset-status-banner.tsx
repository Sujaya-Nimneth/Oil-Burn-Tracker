'use client';

import { useEventsStore, type DatasetKey } from '@/stores/events-store';
import { IconAlertTriangle, IconRefresh } from '@tabler/icons-react';

const DATASET_DISPLAY_NAMES: Record<DatasetKey, string> = {
  autoEvents: 'Live headlines',
  dailyStats: 'Daily casualty model',
  casualtyAnchors: 'Registry anchors',
  archive: 'Event archive',
  dailyCounts: 'Daily event counts'
};

export default function DatasetStatusBanner({
  compact = false
}: {
  compact?: boolean;
}) {
  const status = useEventsStore((s) => s.status);
  const datasets = useEventsStore((s) => s.datasets);
  const retryFailedDatasets = useEventsStore((s) => s.retryFailedDatasets);

  const failedEntries = (Object.keys(datasets) as DatasetKey[]).filter(
    (k) => datasets[k].status === 'error'
  );
  const rejectedEntries = (Object.keys(datasets) as DatasetKey[]).filter(
    (k) => datasets[k].status === 'ready' && datasets[k].rejectedCount > 0
  );
  const isRetrying = (Object.keys(datasets) as DatasetKey[]).some(
    (k) => datasets[k].status === 'loading'
  );

  if (
    failedEntries.length === 0 &&
    rejectedEntries.length === 0 &&
    status !== 'error'
  ) {
    return null;
  }

  const latestLoadedAt = (
    Object.values(datasets) as Array<{ loadedAt: string | null }>
  )
    .map((d) => d.loadedAt)
    .filter((v): v is string => Boolean(v))
    .sort()
    .at(-1);

  return (
    <div
      role='status'
      className={`flex flex-wrap items-center justify-between gap-2 border border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300 ${
        compact ? 'px-3 py-1.5 text-[11px]' : 'rounded-lg px-4 py-2.5 text-xs'
      }`}
    >
      <div className='flex min-w-0 items-center gap-2'>
        <IconAlertTriangle className='h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400' />
        <div className='min-w-0'>
          {failedEntries.length > 0 ? (
            <span>
              <strong>Partial dataset warning:</strong> Failed to load{' '}
              {failedEntries.map((k) => DATASET_DISPLAY_NAMES[k]).join(', ')}.
              Affected totals may be incomplete.
            </span>
          ) : (
            <span>
              <strong>Dataset validation notice:</strong> Ignored malformed
              records in{' '}
              {rejectedEntries
                .map(
                  (k) =>
                    `${DATASET_DISPLAY_NAMES[k]} (${datasets[k].rejectedCount})`
                )
                .join(', ')}
              .
            </span>
          )}
          {latestLoadedAt && (
            <span className='ml-1.5 opacity-80'>
              Last valid sync: {latestLoadedAt.slice(0, 16).replace('T', ' ')}Z
            </span>
          )}
        </div>
      </div>

      {failedEntries.length > 0 && (
        <button
          type='button'
          onClick={() => void retryFailedDatasets()}
          disabled={isRetrying}
          className='inline-flex shrink-0 cursor-pointer items-center gap-1 rounded border border-amber-500/50 bg-amber-500/20 px-2 py-0.5 font-semibold text-amber-900 transition-colors hover:bg-amber-500/30 disabled:opacity-50 dark:text-amber-200'
        >
          <IconRefresh
            className={`h-3 w-3 ${isRetrying ? 'animate-spin' : ''}`}
          />
          {isRetrying ? 'Retrying…' : 'Retry'}
        </button>
      )}
    </div>
  );
}
