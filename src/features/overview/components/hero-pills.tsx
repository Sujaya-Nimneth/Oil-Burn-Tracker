'use client';

import { useMemo } from 'react';
import Link from 'next/link';
import { useFireStore } from '@/stores/fire-store';
import { useEventsStore } from '@/stores/events-store';
import {
  getCasualtiesUpTo,
  getVisibleFacilityIds
} from '@/features/timeline/data/conflict-events';
import { getConsumerImpactUpTo } from '@/features/impact/data/consumer-impact';
import {
  formatCO2,
  getCapacityCO2Estimates
} from '@/features/emissions/utils/emissions-model';
import { selectFacilityFireSummary } from '@/features/emissions/lib/emissions-selector';
import { curatedFires } from '@/features/fires/data/curated-fires';
import { IconFlame, IconReceipt, IconSkull } from '@tabler/icons-react';

export default function HeroPills() {
  const fireData = useFireStore((s) => s.fireData);
  const fireDataStatus = useFireStore((s) => s.fireDataStatus);
  const timelineDate = useFireStore((s) => s.timelineDate);
  const events = useEventsStore((s) => s.events);
  const eventsWithTelemetry = useEventsStore((s) => s.eventsWithTelemetry);
  const casualtyAnchors = useEventsStore((s) => s.casualtyAnchors);

  const fireSummary = useMemo(
    () => selectFacilityFireSummary(fireData.features, timelineDate),
    [fireData.features, timelineDate]
  );
  const facilityStats = fireSummary.byFacility;
  const satelliteCO2 = fireSummary.totalSatelliteCO2TonsDay;

  // Capacity-based fallback for burning facilities without satellite match (synced to timelineDate)
  const capacityCO2 = useMemo(() => {
    const hitFacilityIds = getVisibleFacilityIds(events, timelineDate);
    return getCapacityCO2Estimates(curatedFires, {
      timelineDate,
      hitFacilityIds,
      facilityStats
    }).reduce((sum, estimate) => sum + estimate.co2, 0);
  }, [facilityStats, events, timelineDate]);

  const displayCO2 = satelliteCO2 > 0 ? satelliteCO2 : capacityCO2;
  const casualties = useMemo(
    () => getCasualtiesUpTo(eventsWithTelemetry, casualtyAnchors, timelineDate),
    [eventsWithTelemetry, casualtyAnchors, timelineDate]
  );
  const impact = useMemo(
    () => getConsumerImpactUpTo(timelineDate),
    [timelineDate]
  );
  const co2Label =
    satelliteCO2 > 0
      ? capacityCO2 > 0
        ? `t/day CO₂ (${fireDataStatus === 'live' ? 'live' : 'snapshot'} + est.)`
        : `t/day CO₂ (${fireDataStatus === 'live' ? 'live' : 'snapshot'})`
      : capacityCO2 > 0
        ? 't/day CO₂ (capacity est.)'
        : 't/day CO₂';

  const co2Tooltip =
    satelliteCO2 > 0 && capacityCO2 > 0
      ? `${formatCO2(satelliteCO2)} t/day observed via satellite + ${formatCO2(capacityCO2)} t/day modeled capacity estimate`
      : satelliteCO2 > 0
        ? `${formatCO2(satelliteCO2)} t/day observed via NASA FIRMS satellite FRP`
        : capacityCO2 > 0
          ? `${formatCO2(capacityCO2)} t/day modeled capacity estimate (no matched satellite fires)`
          : 'No satellite fire detections in current window';

  return (
    <div className='flex min-w-0 flex-1 items-center gap-3 md:gap-4'>
      {/* CO2 */}
      <div className='flex min-w-0 items-center gap-1.5' title={co2Tooltip}>
        <IconFlame className='h-5 w-5 shrink-0 text-orange-600' />
        <div className='min-w-0'>
          <div className='text-base leading-none font-black text-orange-700 tabular-nums md:text-lg dark:text-orange-500'>
            {displayCO2 > 0 ? formatCO2(displayCO2) : '0'}
          </div>
          <div className='mt-0.5 hidden text-[10px] leading-none text-gray-500 md:block'>
            {co2Label}
          </div>
        </div>
      </div>

      <div className='h-7 w-px shrink-0 bg-gray-300 dark:bg-zinc-800' />

      {/* Energy cost */}
      <div className='flex min-w-0 items-center gap-1.5'>
        <IconReceipt className='h-5 w-5 shrink-0 text-green-700 dark:text-green-500' />
        <div className='min-w-0'>
          <div className='text-base leading-none font-black text-green-800 tabular-nums md:text-lg dark:text-green-400'>
            +${impact.totalMonthlyExtra}
          </div>
          <div className='mt-0.5 hidden text-[10px] leading-none text-gray-500 md:block'>
            /mo per household
          </div>
        </div>
      </div>

      <div className='h-7 w-px shrink-0 bg-gray-300 dark:bg-zinc-800' />

      {/* Human cost — documented vs estimated split visible across desktop & mobile */}
      <Link
        href='/dashboard/lost'
        className='group flex min-w-0 items-center gap-1.5'
        title={`${casualties.documentedKilled.toLocaleString()} documented · ${casualties.estimatedKilled.toLocaleString()} estimated (OBT model)${casualties.overlappingEstimatedKilled > 0 ? ` · ${casualties.overlappingEstimatedKilled.toLocaleString()} overlapping model estimate excluded` : ''}`}
      >
        <IconSkull className='h-5 w-5 shrink-0 animate-pulse text-red-600' />
        <div className='min-w-0'>
          <div className='text-base leading-none font-black text-red-600 tabular-nums underline decoration-red-500/60 decoration-2 underline-offset-2 transition-colors group-hover:decoration-red-400 md:text-lg dark:text-red-500'>
            {casualties.totalKilled.toLocaleString()}+ people
          </div>
          <div className='mt-0.5 text-[10px] leading-tight text-gray-500 tabular-nums dark:text-zinc-400'>
            {casualties.documentedKilled.toLocaleString()} doc ·{' '}
            {casualties.estimatedKilled.toLocaleString()} est
          </div>
        </div>
      </Link>
    </div>
  );
}
