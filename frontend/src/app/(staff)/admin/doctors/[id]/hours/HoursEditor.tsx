'use client';

import {
  DoctorHoursInput,
  type DoctorHoursResponse,
  type DoctorSession,
  MAX_SESSIONS_PER_DAY,
  WEEKDAYS,
} from '@clinicq/shared';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Alert, Button } from '@/components/ui';
import { api, ApiError } from '@/lib/api';

type Slot = { startTime: string; endTime: string };
type Week = Slot[][]; // index = weekday (0 = Sunday)

/** Monday first: the usual clinic week in India. */
const DISPLAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function toWeek(hours: DoctorSession[]): Week {
  const week: Week = [[], [], [], [], [], [], []];
  for (const h of hours) week[h.weekday]!.push({ startTime: h.startTime, endTime: h.endTime });
  return week;
}

/** Sessions in a fixed order, so a validation issue's index maps back to its row. */
function flatten(week: Week): (DoctorSession & { slot: number })[] {
  return DISPLAY_ORDER.flatMap((weekday) =>
    week[weekday]!.map((s, slot) => ({ weekday, slot, ...s })),
  );
}

function TimeInput({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <label htmlFor={id} className="flex items-center gap-2 text-base">
      <span className="sr-only">{label}</span>
      <input
        id={id}
        aria-label={label}
        type="time"
        step={300}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="min-h-12 rounded-xl border border-slate-300 px-3 text-lg outline-none focus:border-teal-700 focus:ring-2 focus:ring-teal-700/20"
      />
    </label>
  );
}

/**
 * /admin/doctors/[id]/hours (Phase 4.2, D-36): up to 2 sessions a day, start before end, no
 * overlap. Saving replaces the whole week. Patients can take tokens from 60 min before a session.
 */
export function HoursEditor({ doctorId }: { doctorId: string }) {
  const router = useRouter();
  const [doctorName, setDoctorName] = useState<string | null>(null);
  const [week, setWeek] = useState<Week | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'info' | 'error'; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api<DoctorHoursResponse>(`/doctors/${encodeURIComponent(doctorId)}/hours`)
      .then((res) => {
        if (cancelled) return;
        setDoctorName(res.doctor.name);
        setWeek(toWeek(res.hours));
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) router.replace('/login');
        else if (err instanceof ApiError && err.status === 403)
          setLoadError('Only the clinic owner can change opening hours.');
        else if (err instanceof ApiError && err.status === 404) setLoadError('Doctor not found.');
        else setLoadError(err instanceof ApiError ? err.message : 'Could not load hours.');
      });
    return () => {
      cancelled = true;
    };
  }, [doctorId, router]);

  if (loadError) {
    return (
      <main className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-6">
        <Alert>{loadError}</Alert>
        <Link href="/admin/doctors" className="text-lg font-semibold text-teal-700 underline">
          Back to doctors
        </Link>
      </main>
    );
  }
  if (!week) return <main className="p-6 text-lg text-slate-500">Loading…</main>;

  const update = (fn: (w: Week) => void) => {
    setWeek((w) => {
      const next = w!.map((day) => day.map((s) => ({ ...s })));
      fn(next);
      return next;
    });
    setNotice(null);
  };

  const copyMondayToWeekdays = () =>
    update((w) => {
      for (const day of [2, 3, 4, 5, 6]) w[day] = w[1]!.map((s) => ({ ...s }));
    });

  async function save() {
    if (saving || !week) return;
    const flat = flatten(week);
    const parsed = DoctorHoursInput.safeParse({
      hours: flat.map(({ weekday, startTime, endTime }) => ({ weekday, startTime, endTime })),
    });
    if (!parsed.success) {
      const next: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const index = issue.path[1];
        const s = typeof index === 'number' ? flat[index] : undefined;
        const key = s ? `${s.weekday}.${s.slot}` : '_';
        next[key] ??= issue.message;
      }
      setErrors(next);
      setNotice({ tone: 'error', text: 'Please fix the highlighted sessions.' });
      return;
    }
    setErrors({});
    setSaving(true);
    try {
      const res = await api<DoctorHoursResponse>(`/doctors/${encodeURIComponent(doctorId)}/hours`, {
        method: 'PUT',
        body: parsed.data,
      });
      setWeek(toWeek(res.hours));
      setNotice({ tone: 'info', text: 'Hours saved.' });
    } catch (err) {
      setNotice({ tone: 'error', text: err instanceof ApiError ? err.message : 'Could not save.' });
    } finally {
      setSaving(false);
    }
  }

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-6 p-6">
      <div>
        <Link href="/admin/doctors" className="text-base font-semibold text-teal-700 underline">
          ← Doctors
        </Link>
        <h1 className="mt-2 text-3xl font-bold">{doctorName}: opening hours</h1>
        <p className="mt-1 text-lg text-slate-600">
          Up to {MAX_SESSIONS_PER_DAY} sessions a day. Patients can take tokens from an hour before
          each session starts.
        </p>
      </div>

      <ul className="flex flex-col divide-y divide-slate-200 rounded-xl border border-slate-200">
        {DISPLAY_ORDER.map((day) => {
          const sessions = week[day]!;
          return (
            <li key={day} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start">
              <h2 className="w-32 shrink-0 pt-3 text-lg font-semibold">{DAY_NAMES[day]}</h2>
              <div className="flex flex-1 flex-col gap-3">
                {sessions.length === 0 && <p className="pt-3 text-lg text-slate-500">Closed</p>}
                {sessions.map((s, slot) => {
                  const error = errors[`${day}.${slot}`];
                  const id = `h-${day}-${slot}`;
                  return (
                    <div key={slot} className="flex flex-col gap-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <TimeInput
                          id={`${id}-start`}
                          label={`${DAY_NAMES[day]} session ${slot + 1} start`}
                          value={s.startTime}
                          onChange={(v) => update((w) => void (w[day]![slot]!.startTime = v))}
                        />
                        <span aria-hidden className="text-lg">
                          to
                        </span>
                        <TimeInput
                          id={`${id}-end`}
                          label={`${DAY_NAMES[day]} session ${slot + 1} end`}
                          value={s.endTime}
                          onChange={(v) => update((w) => void (w[day]![slot]!.endTime = v))}
                        />
                        <Button
                          variant="secondary"
                          aria-label={`Remove ${DAY_NAMES[day]} session ${slot + 1}`}
                          onClick={() => update((w) => void w[day]!.splice(slot, 1))}
                        >
                          Remove
                        </Button>
                      </div>
                      {error && (
                        <p role="alert" className="text-base text-rose-700">
                          {error}
                        </p>
                      )}
                    </div>
                  );
                })}
                {sessions.length < MAX_SESSIONS_PER_DAY && (
                  <div>
                    <Button
                      variant="secondary"
                      aria-label={`Add a session on ${DAY_NAMES[day]}`}
                      onClick={() =>
                        update(
                          (w) =>
                            void w[day]!.push(
                              sessions.length === 0
                                ? { startTime: '09:00', endTime: '13:00' }
                                : { startTime: '17:00', endTime: '20:00' },
                            ),
                        )
                      }
                    >
                      {sessions.length === 0 ? 'Add session' : 'Add evening session'}
                    </Button>
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ul>

      <div className="flex flex-wrap gap-3">
        <Button onClick={() => void save()} disabled={saving}>
          {saving ? 'Saving…' : 'Save hours'}
        </Button>
        <Button variant="secondary" onClick={copyMondayToWeekdays} disabled={saving}>
          Copy Monday to Tue–Sat
        </Button>
      </div>
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      <p className="text-base text-slate-500">
        Times are clinic time. Days: {DISPLAY_ORDER.map((d) => WEEKDAYS[d]).join(', ')}.
      </p>
    </main>
  );
}
