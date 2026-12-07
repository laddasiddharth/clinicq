'use client';

import type { ReportsResponse } from '@clinicq/shared';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { hourLabel, shortDate } from './reportFormat';

/**
 * The two report charts (Phase 4.4). Loaded with next/dynamic so Recharts stays out of the
 * page's first JS (D-24, D-37). Single series each: one hue (teal-600, passes the dataviz
 * validator; teal-700 reads grey as a fill), no legend, thin bars with a 4px rounded top,
 * horizontal grid only, values on hover.
 */
const BAR = '#0d9488';
const GRID = '#e2e8f0'; // slate-200
const AXIS_TEXT = '#64748b'; // slate-500

/** Tooltip in the app's text inks (never the bar colour), values on hover only. */
const tooltipProps = {
  cursor: { fill: '#f1f5f9' },
  separator: '',
  contentStyle: {
    borderRadius: 8,
    border: '1px solid #e2e8f0',
    fontSize: 16,
    boxShadow: '0 1px 2px rgb(0 0 0 / 0.05)',
  },
  labelStyle: { color: '#0f172a', fontWeight: 600 },
  itemStyle: { color: '#334155' },
} as const;

function ChartFrame({ title, children }: { title: string; children: React.ReactElement }) {
  return (
    <figure className="flex flex-col gap-2 rounded-xl border border-slate-200 p-4">
      <figcaption className="text-lg font-semibold">{title}</figcaption>
      <div className="h-64 w-full">
        <ResponsiveContainer width="100%" height="100%">
          {children}
        </ResponsiveContainer>
      </div>
    </figure>
  );
}

const axisProps = {
  tick: { fill: AXIS_TEXT, fontSize: 14 },
  tickLine: false,
  axisLine: { stroke: GRID },
} as const;

export default function ReportCharts({ report }: { report: ReportsResponse }) {
  // Hours with tokens, widened to at least 8 am – 8 pm so a quiet range still reads as a day.
  const busy = report.peakHours.filter((h) => h.tokens > 0).map((h) => h.hour);
  const first = Math.min(8, ...busy);
  const last = Math.max(20, ...busy);
  const hours = report.peakHours.filter((h) => h.hour >= first && h.hour <= last);

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <ChartFrame title="Patients seen per day">
        <BarChart data={report.days} margin={{ top: 8, right: 8, bottom: 0, left: -16 }}>
          <CartesianGrid vertical={false} stroke={GRID} />
          <XAxis dataKey="date" tickFormatter={shortDate} minTickGap={16} {...axisProps} />
          <YAxis allowDecimals={false} {...axisProps} axisLine={false} />
          <Tooltip
            {...tooltipProps}
            labelFormatter={(l) => shortDate(String(l))}
            formatter={(v) => [`${String(v)} seen`, '']}
          />
          <Bar
            dataKey="served"
            fill={BAR}
            radius={[4, 4, 0, 0]}
            maxBarSize={24}
            isAnimationActive={false}
          />
        </BarChart>
      </ChartFrame>
      <ChartFrame title="Tokens by hour of the day">
        <BarChart data={hours} margin={{ top: 8, right: 8, bottom: 0, left: -16 }}>
          <CartesianGrid vertical={false} stroke={GRID} />
          <XAxis dataKey="hour" tickFormatter={hourLabel} minTickGap={8} {...axisProps} />
          <YAxis allowDecimals={false} {...axisProps} axisLine={false} />
          <Tooltip
            {...tooltipProps}
            labelFormatter={(l) => hourLabel(Number(l))}
            formatter={(v) => [`${String(v)} tokens`, '']}
          />
          <Bar
            dataKey="tokens"
            fill={BAR}
            radius={[4, 4, 0, 0]}
            maxBarSize={24}
            isAnimationActive={false}
          />
        </BarChart>
      </ChartFrame>
    </div>
  );
}
