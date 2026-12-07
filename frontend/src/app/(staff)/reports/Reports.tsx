'use client';

import {
  type ClinicMeResponse,
  REPORT_MAX_DAYS,
  ReportsQuery,
  type ReportsResponse,
  type StaffDoctor,
} from '@clinicq/shared';
import dynamic from 'next/dynamic';
import { useEffect, useState } from 'react';
import { Alert, Button } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useMe } from '../admin/useMe';
import { addDays, minutes, shortDate, todayIn } from './reportFormat';

/** Recharts loads only after the page is up (D-24, D-37). */
const ReportCharts = dynamic(() => import('./ReportCharts'), {
  ssr: false,
  loading: () => <div className="h-72 rounded-xl border border-slate-200 bg-slate-50" />,
});

const PRESETS = [7, 30, 90] as const;

function Tile({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="flex flex-col gap-1 rounded-xl border border-slate-200 p-4">
      <p className="text-base font-medium text-slate-600">{label}</p>
      <p className="text-3xl font-bold tabular-nums text-slate-900">{value}</p>
      {hint && <p className="text-sm text-slate-500">{hint}</p>}
    </div>
  );
}

/** Per-day rows as CSV, built in the browser from the report: aggregates only (D-37). */
function downloadCsv(report: ReportsResponse, doctorName: string | null) {
  const header = 'date,served,no_shows,cancelled,avg_wait_min,avg_consult_min';
  const rows = report.days.map((d) =>
    [d.date, d.served, d.noShows, d.cancelled, d.avgWaitMin ?? '', d.avgConsultMin ?? ''].join(','),
  );
  const blob = new Blob([[header, ...rows].join('\n') + '\n'], { type: 'text/csv' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const who = doctorName ? `-${doctorName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}` : '';
  a.href = url;
  a.download = `clinicq-report${who}-${report.range.from}-to-${report.range.to}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

const fieldClass =
  'min-h-12 rounded-xl border border-slate-300 bg-white px-3 text-lg outline-none focus:border-teal-700 focus:ring-2 focus:ring-teal-700/20';

/** /reports (Phase 4.4, F13, D-37): the owner's numbers for a date range and doctor. */
export function Reports() {
  const { me, error: meError } = useMe();
  const [today, setToday] = useState<string | null>(null);
  const [doctors, setDoctors] = useState<StaffDoctor[]>([]);
  const [range, setRange] = useState<{ from: string; to: string; doctorId: string } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** Last answer, tagged with the filters it was for; `loading` = filters moved on since. */
  const [result, setResult] = useState<{
    key: string;
    report?: ReportsResponse;
    error?: string;
  } | null>(null);

  const parsed = range ? ReportsQuery.safeParse(range) : null;
  const query = parsed?.success ? parsed.data : null;
  const invalid =
    parsed && !parsed.success ? (parsed.error.issues[0]?.message ?? 'Check the dates.') : null;
  const key = query ? JSON.stringify(query) : null;
  const loading = key !== null && result?.key !== key;
  const report = result?.report ?? null;
  const error = invalid ?? loadError ?? (result?.key === key ? (result?.error ?? null) : null);

  // Clinic time zone decides "today"; default range = last 30 days ending today.
  useEffect(() => {
    if (!me || me.role !== 'OWNER') return;
    let cancelled = false;
    Promise.all([api<ClinicMeResponse>('/clinics/me'), api<{ doctors: StaffDoctor[] }>('/doctors')])
      .then(([clinic, list]) => {
        if (cancelled) return;
        const t = todayIn(clinic.clinic.timezone);
        setToday(t);
        setDoctors(list.doctors);
        setRange({ from: addDays(t, -29), to: t, doctorId: '' });
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(err instanceof ApiError ? err.message : 'Could not load.');
      });
    return () => {
      cancelled = true;
    };
  }, [me]);

  useEffect(() => {
    if (!query || !key) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ from: query.from, to: query.to });
    if (query.doctorId) params.set('doctorId', query.doctorId);
    api<ReportsResponse>(`/clinics/me/reports?${params.toString()}`, { signal: controller.signal })
      .then((res) => setResult({ key, report: res }))
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setResult({
          key,
          error: err instanceof ApiError ? err.message : 'Could not load the report.',
        });
      });
    return () => controller.abort();
    // `key` stands for `query`: refetch only when the filters change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  if (meError) {
    return (
      <main className="mx-auto w-full max-w-5xl p-6">
        <Alert>{meError}</Alert>
      </main>
    );
  }
  if (me && me.role !== 'OWNER') {
    return (
      <main className="mx-auto w-full max-w-5xl p-6">
        <Alert tone="info">Reports are for the clinic owner.</Alert>
      </main>
    );
  }
  if (!me || !range || !today) {
    return error ? (
      <main className="mx-auto w-full max-w-5xl p-6">
        <Alert>{error}</Alert>
      </main>
    ) : (
      <main className="p-6 text-lg text-slate-500">Loading…</main>
    );
  }

  const doctorName = doctors.find((d) => d.id === range.doctorId)?.name ?? null;
  const t = report?.totals;
  const isPreset = (days: number) =>
    range.to === today && range.from === addDays(today, -(days - 1));

  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-6 p-6">
      <div>
        <p className="text-sm font-semibold uppercase tracking-wide text-teal-700">
          {me.clinicName}
        </p>
        <h1 className="text-3xl font-bold">Reports</h1>
      </div>

      {/* Filters: one row above the charts. */}
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => e.preventDefault()}
        aria-label="Report filters"
      >
        <div className="flex gap-1" role="group" aria-label="Quick ranges">
          {PRESETS.map((days) => (
            <button
              key={days}
              type="button"
              aria-pressed={isPreset(days)}
              onClick={() =>
                setRange((r) => ({ ...r!, from: addDays(today, -(days - 1)), to: today }))
              }
              className="min-h-12 rounded-xl border border-slate-300 px-4 text-lg font-semibold hover:border-teal-700 aria-pressed:border-teal-700 aria-pressed:bg-teal-50 aria-pressed:text-teal-800"
            >
              {days} days
            </button>
          ))}
        </div>
        <label className="flex flex-col gap-1">
          <span className="font-medium">From</span>
          <input
            type="date"
            className={fieldClass}
            value={range.from}
            min={addDays(today, -(REPORT_MAX_DAYS * 3))}
            max={range.to}
            onChange={(e) => e.target.value && setRange((r) => ({ ...r!, from: e.target.value }))}
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-medium">To</span>
          <input
            type="date"
            className={fieldClass}
            value={range.to}
            min={range.from}
            max={today}
            onChange={(e) => e.target.value && setRange((r) => ({ ...r!, to: e.target.value }))}
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-medium">Doctor</span>
          <select
            className={fieldClass}
            value={range.doctorId}
            onChange={(e) => setRange((r) => ({ ...r!, doctorId: e.target.value }))}
          >
            <option value="">All doctors</option>
            {doctors.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
                {d.isActive ? '' : ' (inactive)'}
              </option>
            ))}
          </select>
        </label>
        <Button
          variant="secondary"
          disabled={!report || loading}
          onClick={() => report && downloadCsv(report, doctorName)}
        >
          Download CSV
        </Button>
      </form>

      {error && <Alert>{error}</Alert>}

      {report && t && (
        <div
          className={`flex flex-col gap-6 transition-opacity ${loading ? 'opacity-60' : ''}`}
          aria-busy={loading}
        >
          <section aria-label="Totals" className="grid grid-cols-2 gap-3 md:grid-cols-5">
            <Tile label="Patients seen" value={String(t.served)} />
            <Tile label="Average wait" value={minutes(t.avgWaitMin)} hint="token to call" />
            <Tile label="Average consultation" value={minutes(t.avgConsultMin)} />
            <Tile
              label="No-shows"
              value={t.noShowRate === null ? '—' : `${Math.round(t.noShowRate * 100)}%`}
              hint={`${t.noShows} of ${t.served + t.noShows} called`}
            />
            <Tile
              label="Estimate off by"
              value={minutes(t.estimateErrorMin)}
              hint="average, vs actual wait"
            />
          </section>

          <ReportCharts report={report} />

          <details className="rounded-xl border border-slate-200 p-4">
            <summary className="cursor-pointer text-lg font-semibold">Show as a table</summary>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-left text-base tabular-nums">
                <thead className="text-slate-600">
                  <tr>
                    <th className="py-2 pr-4 font-medium">Date</th>
                    <th className="py-2 pr-4 font-medium">Seen</th>
                    <th className="py-2 pr-4 font-medium">No-shows</th>
                    <th className="py-2 pr-4 font-medium">Cancelled</th>
                    <th className="py-2 pr-4 font-medium">Avg wait</th>
                    <th className="py-2 font-medium">Avg consult</th>
                  </tr>
                </thead>
                <tbody>
                  {report.days.map((d) => (
                    <tr key={d.date} className="border-t border-slate-100">
                      <td className="py-2 pr-4">{shortDate(d.date)}</td>
                      <td className="py-2 pr-4">{d.served}</td>
                      <td className="py-2 pr-4">{d.noShows}</td>
                      <td className="py-2 pr-4">{d.cancelled}</td>
                      <td className="py-2 pr-4">{minutes(d.avgWaitMin)}</td>
                      <td className="py-2">{minutes(d.avgConsultMin)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </div>
      )}
    </main>
  );
}
