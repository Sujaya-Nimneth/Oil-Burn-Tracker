'use client';

import { useEffect } from 'react';
import { useFireStore } from '@/stores/fire-store';

/**
 * Hydrates the selected timeline date and UTC "today" bound once per session
 * on mount without eagerly fetching timeline JSON datasets on routes that do
 * not need them (such as About, Fires, Impact, or Emissions Timeline).
 */
export default function TimelineDataLoader() {
  const hydrateTimelineDate = useFireStore((s) => s.hydrateTimelineDate);

  useEffect(() => {
    hydrateTimelineDate();
  }, [hydrateTimelineDate]);

  return null;
}
