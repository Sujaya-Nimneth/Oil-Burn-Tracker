'use client';

import { useMemo, useState } from 'react';
import { useFireStore } from '@/stores/fire-store';
import { selectRegionalFeaturesUpTo } from '@/features/emissions/lib/emissions-selector';
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Legend
} from 'recharts';

const FACILITY_COLORS: Record<string, string> = {
  refinery: '#ef4444',
  lng_terminal: '#3b82f6',
  pipeline: '#f59e0b',
  storage: '#8b5cf6',
  oil_field: '#10b981',
  gas_field: '#14b8a6',
  port: '#06b6d4',
  unknown: '#6b7280'
};

export default function EmissionsTimeline() {
  const fireData = useFireStore((s) => s.fireData);
  const fireDataStatus = useFireStore((s) => s.fireDataStatus);
  const loading = useFireStore((s) => s.loading);
  const timelineDate = useFireStore((s) => s.timelineDate);
  const [scope, setScope] = useState<'all' | 'tracked'>('all');

  const regional = useMemo(
    () =>
      selectRegionalFeaturesUpTo(
        fireData.features,
        timelineDate,
        scope === 'tracked'
      ),
    [fireData.features, timelineDate, scope]
  );

  const { data, allTypes } = useMemo(() => {
    const dateMap = new Map<string, Record<string, number>>();
    const typeSet = new Set<string>();

    for (const f of regional.features) {
      const date = f.properties.acq_date;
      if (!date) continue;

      const type = f.properties.matchedFacility?.facilityType || 'unknown';
      const co2 = f.properties.estimatedCO2TonsDay || 0;

      let entry = dateMap.get(date);
      if (!entry) {
        entry = {};
        dateMap.set(date, entry);
      }
      entry[type] = (entry[type] || 0) + co2;
      typeSet.add(type);
    }

    const sortedData = Array.from(dateMap.entries())
      .map(([date, types]) => ({
        date,
        ...types
      }))
      .sort((a, b) => a.date.localeCompare(b.date));

    return {
      data: sortedData,
      allTypes: Array.from(typeSet)
    };
  }, [regional.features]);

  const scopeControls = (
    <div className='mb-3 flex flex-wrap items-center justify-between gap-2 text-xs'>
      <div
        role='group'
        aria-label='Detection scope'
        className='inline-flex rounded-md border p-0.5'
      >
        <button
          type='button'
          onClick={() => setScope('all')}
          className={`cursor-pointer rounded px-2.5 py-1 font-medium transition-colors ${
            scope === 'all'
              ? 'bg-primary text-primary-foreground'
              : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          All regional detections ({regional.totalUpToDate})
        </button>
        <button
          type='button'
          onClick={() => setScope('tracked')}
          className={`cursor-pointer rounded px-2.5 py-1 font-medium transition-colors ${
            scope === 'tracked'
              ? 'bg-primary text-primary-foreground'
              : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          Tracked facilities ({regional.matchedCount})
        </button>
      </div>
      <span className='text-muted-foreground'>
        {scope === 'all' && regional.unmatchedCount > 0
          ? `Includes ${regional.unmatchedCount} unmatched regional fire detections outside curated energy facilities (up to ${timelineDate}).`
          : `Showing ${regional.matchedCount} detections matched to curated energy facilities (up to ${timelineDate}).`}
      </span>
    </div>
  );

  if (data.length === 0) {
    return (
      <div>
        {regional.totalUpToDate > 0 && scopeControls}
        <div className='text-muted-foreground flex h-64 items-center justify-center'>
          <p>
            {loading
              ? 'Loading live satellite fire data...'
              : fireDataStatus === 'unavailable' || fireDataStatus === 'error'
                ? 'Satellite fire feed is currently unavailable.'
                : '0 satellite thermal detections reported up to the selected date.'}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div>
      {scopeControls}
      <ResponsiveContainer width='100%' height={400}>
        <AreaChart
          data={data}
          margin={{ top: 10, right: 30, left: 10, bottom: 0 }}
        >
          <CartesianGrid
            strokeDasharray='3 3'
            stroke='var(--border)'
            opacity={0.7}
          />
          <XAxis
            dataKey='date'
            stroke='var(--muted-foreground)'
            tick={{ fill: 'var(--muted-foreground)', fontSize: 12 }}
          />
          <YAxis
            stroke='var(--muted-foreground)'
            tick={{ fill: 'var(--muted-foreground)', fontSize: 12 }}
            tickFormatter={(v: number) =>
              v >= 1000 ? `${(v / 1000).toFixed(0)}k` : String(Math.round(v))
            }
            label={{
              value: 'CO₂ (tons/day)',
              angle: -90,
              position: 'insideLeft',
              style: { fill: 'var(--muted-foreground)', fontSize: 12 }
            }}
          />
          <Tooltip
            contentStyle={{
              backgroundColor: 'var(--popover)',
              color: 'var(--popover-foreground)',
              border: '1px solid var(--border)',
              borderRadius: '8px'
            }}
            labelStyle={{ color: 'var(--popover-foreground)', fontWeight: 600 }}
            formatter={(value) => {
              const num = typeof value === 'number' ? value : Number(value);
              return Number.isFinite(num)
                ? `${Math.round(num).toLocaleString()} t/day`
                : String(value ?? '');
            }}
          />
          <Legend />
          {allTypes.map((type) => (
            <Area
              key={type}
              type='monotone'
              dataKey={type}
              stackId='1'
              stroke={FACILITY_COLORS[type] || '#6b7280'}
              fill={FACILITY_COLORS[type] || '#6b7280'}
              fillOpacity={0.45}
              name={type.replace('_', ' ')}
            />
          ))}
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
