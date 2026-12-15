'use client';

import { useCallback, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import MapControls from '@/features/map/components/map-controls';
import FacilityDrawer from '@/features/fires/components/facility-drawer';
import TimelineScrubber from '@/features/timeline/components/timeline-scrubber';
import EventFeed from '@/features/timeline/components/event-feed';
import HeroPills from '@/features/overview/components/hero-pills';
import DeepDivePanel from '@/features/overview/components/deep-dive-panel';
import MobileTabs from '@/features/overview/components/mobile-tabs';
import DatasetStatusBanner from '@/components/layout/dataset-status-banner';
import { useFireData } from '@/features/map/hooks/use-fire-data';
import { useFireStore } from '@/stores/fire-store';
import { useEventsStore, useTimelineData } from '@/stores/events-store';
import {
  getCasualtiesUpTo,
  getFacilityImpactStateUpTo
} from '@/features/timeline/data/conflict-events';
import { getSupplyDisruptionUpTo } from '@/features/fires/data/curated-fires';
import { getWarCostUpTo } from '@/features/timeline/data/war-costs';
import { getConsumerImpactUpTo } from '@/features/impact/data/consumer-impact';
import { useIsMobile } from '@/hooks/use-mobile';
import { formatBillions } from '@/lib/format';
import {
  IconSkull,
  IconBomb,
  IconAlertTriangle,
  IconReceipt,
  IconX,
  IconChevronUp,
  IconMap
} from '@tabler/icons-react';

const FireMap = dynamic(() => import('@/features/map/components/fire-map'), {
  ssr: false,
  loading: () => (
    <div className='flex h-full items-center justify-center bg-black/50'>
      <p className='text-muted-foreground animate-pulse'>Loading map...</p>
    </div>
  )
});

const DISRUPTION_COLORS: Record<string, string> = {
  normal: 'text-green-600 dark:text-green-400',
  mild: 'text-yellow-600 dark:text-yellow-400',
  severe: 'text-orange-600 dark:text-orange-400',
  crisis: 'text-red-600 dark:text-red-400',
  catastrophe: 'text-red-700 dark:text-red-500'
};

// ── Floating stats for map mode (collapsible; defaults collapsed on mobile) ──
function FloatingStats({ isMobile }: { isMobile: boolean }) {
  const timelineDate = useFireStore((s) => s.timelineDate);
  const events = useEventsStore((s) => s.events);
  const eventsWithTelemetry = useEventsStore((s) => s.eventsWithTelemetry);
  const casualtyAnchors = useEventsStore((s) => s.casualtyAnchors);
  const [userCollapsed, setUserCollapsed] = useState<boolean | null>(null);
  const collapsed = userCollapsed ?? isMobile;
  const setCollapsed = (next: boolean) => setUserCollapsed(next);

  const summary = useMemo(() => {
    const facilityImpact = getFacilityImpactStateUpTo(events, timelineDate);
    const supply = getSupplyDisruptionUpTo(facilityImpact, timelineDate);
    const casualties = getCasualtiesUpTo(
      eventsWithTelemetry,
      casualtyAnchors,
      timelineDate
    );
    const cost = getWarCostUpTo(timelineDate);
    const impact = getConsumerImpactUpTo(timelineDate);
    return { supply, casualties, cost, impact };
  }, [events, eventsWithTelemetry, casualtyAnchors, timelineDate]);

  const { supply, casualties, cost, impact } = summary;
  const disruptionColor =
    DISRUPTION_COLORS[supply.level] || DISRUPTION_COLORS.normal;

  if (collapsed) {
    return (
      <button
        type='button'
        onClick={() => setCollapsed(false)}
        aria-label='Expand deep dive stats panel'
        className='absolute top-3 right-3 z-10 w-[200px] cursor-pointer rounded-xl border border-gray-300 bg-white/80 px-3 py-2 text-left shadow-2xl backdrop-blur-md dark:border-zinc-700/80 dark:bg-black/70'
      >
        <div className='mb-1 flex items-center gap-2'>
          <IconSkull className='h-4 w-4 text-red-600 dark:text-red-500' />
          <span className='text-base font-black text-red-600 tabular-nums dark:text-red-500'>
            {casualties.totalKilled.toLocaleString()}+
          </span>
          <span className='text-[10px] text-gray-500 dark:text-zinc-400'>
            killed
          </span>
        </div>
        <div className='mb-1 flex items-center gap-2'>
          <IconBomb className='h-3.5 w-3.5 text-gray-900 dark:text-white' />
          <span className='text-sm font-black text-gray-900 tabular-nums dark:text-white'>
            {formatBillions(cost.totalBillions)}
          </span>
          <span className='text-[10px] text-gray-500 dark:text-zinc-400'>
            war cost
          </span>
        </div>
        <div className='mb-1 flex items-center gap-2'>
          <IconAlertTriangle className={`h-3.5 w-3.5 ${disruptionColor}`} />
          <span
            className={`text-sm font-black tabular-nums ${disruptionColor}`}
          >
            {supply.productionPct.toFixed(1)}%
          </span>
          <span className='text-[10px] text-gray-500 dark:text-zinc-400'>
            offline
          </span>
        </div>
        <div className='flex items-center gap-2'>
          <IconReceipt className='h-3.5 w-3.5 text-orange-600 dark:text-orange-400' />
          <span className='text-sm font-black text-orange-600 tabular-nums dark:text-orange-400'>
            +${impact.totalMonthlyExtra}
          </span>
          <span className='text-[10px] text-gray-500 dark:text-zinc-400'>
            /mo
          </span>
        </div>
      </button>
    );
  }

  return (
    <div
      className='absolute top-14 right-3 left-3 z-10 flex max-h-[calc(100%-72px)] flex-col overflow-hidden rounded-xl border border-gray-300 bg-white/75 shadow-2xl backdrop-blur-md md:top-3 md:left-auto md:max-h-[calc(100%-140px)] md:w-[340px] dark:border-zinc-700/80 dark:bg-black/70'
      onClick={(e) => {
        const target = e.target as HTMLElement;
        if (target.closest('a') || target.closest('button[data-collapse]')) {
          setCollapsed(true);
        }
      }}
    >
      <button
        type='button'
        onClick={() => setCollapsed(true)}
        aria-label='Collapse stats panel'
        className='absolute top-1.5 right-1.5 z-20 cursor-pointer rounded-full p-1 text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-800 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-200'
      >
        <IconX className='h-3.5 w-3.5' />
      </button>
      <div className='flex-1 overflow-y-auto'>
        <DeepDivePanel />
      </div>
      <button
        type='button'
        onClick={() => setCollapsed(true)}
        aria-label='Minimize stats panel'
        className='flex w-full cursor-pointer items-center justify-center gap-1 border-t border-gray-200 px-3 py-1 text-[11px] text-gray-500 transition-colors hover:text-gray-800 dark:border-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200'
      >
        <IconChevronUp className='h-3.5 w-3.5' />
      </button>
    </div>
  );
}

export default function OverviewPage() {
  const mapMode = useFireStore((s) => s.mapMode);
  const setMapMode = useFireStore((s) => s.setMapMode);
  const isMobile = useIsMobile();
  const setMapCenter = useFireStore((s) => s.setMapCenter);
  const setMapZoom = useFireStore((s) => s.setMapZoom);
  const setPendingFlyTo = useFireStore((s) => s.setPendingFlyTo);
  useTimelineData([
    'autoEvents',
    'dailyStats',
    'casualtyAnchors',
    'dailyCounts'
  ]);
  useFireData();

  const handleFlyTo = useCallback(
    (lat: number, lng: number, zoom?: number) => {
      const targetZoom = zoom || 10;
      setMapCenter([lng, lat]);
      setMapZoom(targetZoom);
      setPendingFlyTo({ lat, lng, zoom: targetZoom });
      setMapMode(true);
    },
    [setMapCenter, setMapZoom, setPendingFlyTo, setMapMode]
  );

  // ── MAP MODE ──
  if (mapMode) {
    return (
      <div className='relative flex min-h-0 w-full flex-1 flex-col'>
        <div className='relative min-h-0 flex-1'>
          <FireMap />
          <button
            type='button'
            onClick={() => setMapMode(false)}
            className='absolute top-3 left-14 z-10 flex cursor-pointer items-center gap-2 rounded-xl border border-gray-300 bg-white/95 px-3 py-2 shadow-2xl backdrop-blur-md transition-colors hover:bg-gray-50 dark:border-zinc-700/80 dark:bg-black/90 dark:hover:bg-zinc-900'
          >
            <span className='text-xs font-bold text-gray-700 dark:text-zinc-300'>
              ← Feed
            </span>
          </button>
          <FloatingStats isMobile={isMobile} />
          <div className='pointer-events-none absolute right-3 bottom-3 left-3 z-10 flex justify-center'>
            <div className='pointer-events-auto max-w-xl'>
              <DatasetStatusBanner compact />
            </div>
          </div>
          <MapControls onFlyTo={handleFlyTo} />
        </div>
        <div className='z-20 shrink-0'>
          <TimelineScrubber />
        </div>
        <FacilityDrawer />
      </div>
    );
  }

  // ── FEED MODE (default) ──
  return (
    <div className='relative flex min-h-0 w-full flex-1 flex-col bg-gray-50 dark:bg-zinc-950'>
      {/* Hero row: three pillars + map button */}
      <div className='z-10 flex shrink-0 items-center border-b border-gray-200 bg-white px-3 py-1.5 md:py-2 dark:border-zinc-800 dark:bg-zinc-950'>
        <HeroPills />
        <button
          type='button'
          onClick={() => setMapMode(true)}
          className='ml-2 hidden shrink-0 cursor-pointer items-center gap-1 rounded-md border border-gray-300 bg-gray-100 px-2 py-1 text-[11px] font-bold text-gray-600 transition-colors hover:bg-gray-200 md:flex dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800'
        >
          <IconMap className='h-3 w-3' />
          Map
        </button>
      </div>

      <DatasetStatusBanner compact />

      {/* Render only active viewport layout to avoid double-mounting event feed */}
      {isMobile ? (
        <div className='flex min-h-0 flex-1 flex-col'>
          <MobileTabs
            onFlyTo={handleFlyTo}
            onMapMode={() => setMapMode(true)}
          />
        </div>
      ) : (
        <div className='flex min-h-0 flex-1'>
          <div className='w-[340px] shrink-0 border-r border-gray-200 bg-white dark:border-zinc-800 dark:bg-zinc-950/90'>
            <DeepDivePanel onMapMode={() => setMapMode(true)} />
          </div>
          <div className='min-w-0 flex-1'>
            <EventFeed onFlyTo={handleFlyTo} fullPage />
          </div>
        </div>
      )}

      {/* Timeline scrubber — clean flex footer (never overlaps feed or panel) */}
      <div className='z-20 shrink-0'>
        <TimelineScrubber />
      </div>
    </div>
  );
}
