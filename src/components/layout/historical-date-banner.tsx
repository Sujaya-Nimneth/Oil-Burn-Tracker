'use client';

import { useFireStore } from '@/stores/fire-store';
import {
  formatUtcTimelineDate,
  getConflictDayNumber
} from '@/lib/timeline-date';
import { IconCalendar } from '@tabler/icons-react';

export default function HistoricalDateBanner() {
  const timelineDate = useFireStore((s) => s.timelineDate);
  const todayIso = useFireStore((s) => s.todayIso);
  const timelineHydrated = useFireStore((s) => s.timelineHydrated);
  const setTimelineDate = useFireStore((s) => s.setTimelineDate);

  if (!timelineHydrated || timelineDate >= todayIso) {
    return null;
  }

  return (
    <div
      role='status'
      className='flex flex-wrap items-center justify-between gap-2 rounded-lg border border-blue-500/30 bg-blue-500/10 px-3.5 py-2 text-xs text-blue-900 dark:text-blue-200'
    >
      <div className='flex items-center gap-2'>
        <IconCalendar className='h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400' />
        <span>
          Viewing inherited historical date:{' '}
          <strong>{formatUtcTimelineDate(timelineDate)}</strong> (Day{' '}
          {getConflictDayNumber(timelineDate).toLocaleString()}).
        </span>
      </div>
      <button
        type='button'
        onClick={() => setTimelineDate(todayIso, 'scrubber')}
        className='cursor-pointer rounded border border-blue-500/40 bg-blue-500/15 px-2.5 py-1 font-semibold text-blue-900 transition-colors hover:bg-blue-500/25 dark:text-blue-100'
      >
        Return to Today ({todayIso})
      </button>
    </div>
  );
}
