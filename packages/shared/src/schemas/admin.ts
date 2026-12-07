/** Owner admin (Phase 4.2, D-36): doctors, weekly hours, staff accounts, clinic settings. */
import { z } from 'zod';
import { ClinicNameSchema, ClinicPhoneSchema, PASSWORD_MIN } from './clinic';
import { StaffRole } from './enums';

/** Blank text → null (clears the field); undefined stays undefined (leave as is). */
const nullableText = (max: number) =>
  z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
    z.string().trim().max(max, `At most ${max} characters`).nullable().optional(),
  );

const PersonName = z.string().trim().min(2, 'Enter a name').max(100, 'At most 100 characters');
const Password = z
  .string()
  .min(PASSWORD_MIN, `At least ${PASSWORD_MIN} characters`)
  .max(200, 'At most 200 characters');
const Email = z.string().trim().toLowerCase().pipe(z.email('Enter a valid email'));

// ── Doctors ───────────────────────────────────────────────────────────────────

export const DAILY_LIMIT_MAX = 500;
export const CONSULT_MINUTES_MAX = 120;

const DailyTokenLimit = z.coerce
  .number({ message: 'Enter a number' })
  .int('Whole numbers only')
  .min(1, 'At least 1')
  .max(DAILY_LIMIT_MAX, `At most ${DAILY_LIMIT_MAX}`);
const AvgConsultMinutes = z.coerce
  .number({ message: 'Enter a number' })
  .int('Whole numbers only')
  .min(1, 'At least 1 minute')
  .max(CONSULT_MINUTES_MAX, `At most ${CONSULT_MINUTES_MAX} minutes`);

/** POST /doctors. */
export const DoctorInput = z.object({
  name: PersonName,
  specialty: nullableText(100),
  dailyTokenLimit: DailyTokenLimit.default(60),
  avgConsultMinutes: AvgConsultMinutes.default(8),
});
export type DoctorInput = z.infer<typeof DoctorInput>;

/** PATCH /doctors/:id — any subset; `isActive` false hides the doctor from patients. */
export const DoctorUpdateInput = z.object({
  name: PersonName.optional(),
  specialty: nullableText(100),
  dailyTokenLimit: DailyTokenLimit.optional(),
  avgConsultMinutes: AvgConsultMinutes.optional(),
  isActive: z.boolean().optional(),
});
export type DoctorUpdateInput = z.infer<typeof DoctorUpdateInput>;

// ── Weekly hours ──────────────────────────────────────────────────────────────

export const MAX_SESSIONS_PER_DAY = 2;
export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

const Time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM (24-hour)');

export const DoctorSession = z
  .object({ weekday: z.number().int().min(0).max(6), startTime: Time, endTime: Time })
  .refine((s) => s.startTime < s.endTime, {
    message: 'Start must be before end',
    path: ['endTime'],
  });
export type DoctorSession = z.infer<typeof DoctorSession>;

/**
 * PUT /doctors/:id/hours — replaces the whole week (D-36). Per weekday at most 2 sessions,
 * not overlapping (13:00–13:00 touching is fine); sessions don't cross midnight.
 */
export const DoctorHoursInput = z
  .object({ hours: z.array(DoctorSession).max(7 * MAX_SESSIONS_PER_DAY) })
  .superRefine(({ hours }, ctx) => {
    for (let day = 0; day < 7; day++) {
      const sessions = hours
        .map((s, index) => ({ ...s, index }))
        .filter((s) => s.weekday === day)
        .sort((a, b) => a.startTime.localeCompare(b.startTime));
      if (sessions.length > MAX_SESSIONS_PER_DAY) {
        ctx.addIssue({
          code: 'custom',
          message: `${WEEKDAYS[day]}: at most ${MAX_SESSIONS_PER_DAY} sessions`,
          path: ['hours', sessions[MAX_SESSIONS_PER_DAY]!.index],
        });
      }
      for (let i = 1; i < sessions.length; i++) {
        if (sessions[i]!.startTime < sessions[i - 1]!.endTime) {
          ctx.addIssue({
            code: 'custom',
            message: `${WEEKDAYS[day]}: sessions overlap`,
            path: ['hours', sessions[i]!.index],
          });
        }
      }
    }
  });
export type DoctorHoursInput = z.infer<typeof DoctorHoursInput>;

export interface DoctorHoursResponse {
  doctor: { id: string; name: string };
  /** Sorted by weekday, then start time. */
  hours: DoctorSession[];
}

// ── Staff accounts ────────────────────────────────────────────────────────────

/** POST /staff. A DOCTOR account must be linked to a doctor of this clinic without one. */
export const StaffInput = z
  .object({
    name: PersonName,
    email: Email,
    password: Password,
    role: StaffRole,
    doctorId: z.uuid().nullable().optional(),
  })
  .refine((s) => s.role !== 'DOCTOR' || !!s.doctorId, {
    message: 'Choose which doctor this account is for',
    path: ['doctorId'],
  });
export type StaffInput = z.infer<typeof StaffInput>;

/** PATCH /staff/:id. The owner can't change their own role or deactivate themself (D-36). */
export const StaffUpdateInput = z.object({
  name: PersonName.optional(),
  role: StaffRole.optional(),
  doctorId: z.uuid().nullable().optional(),
  isActive: z.boolean().optional(),
});
export type StaffUpdateInput = z.infer<typeof StaffUpdateInput>;

/** POST /staff/:id/password — the owner sets a new password; older sessions end (D-36). */
export const ResetPasswordInput = z.object({ password: Password });
export type ResetPasswordInput = z.infer<typeof ResetPasswordInput>;

export interface StaffMember {
  id: string;
  name: string;
  email: string;
  role: StaffRole;
  doctorId: string | null;
  doctorName: string | null;
  isActive: boolean;
}

export interface StaffListResponse {
  staff: StaffMember[];
}

// ── Clinic settings ───────────────────────────────────────────────────────────

/** A real IANA zone ("Asia/Kolkata"). Works the same in Node and browsers. */
export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz.includes('/') || tz === 'UTC';
  } catch {
    return false;
  }
}

/** PATCH /clinics/me. The slug can't change: it's printed on the poster (D-36). */
export const UpdateClinicInput = z.object({
  name: ClinicNameSchema.optional(),
  address: nullableText(300),
  phone: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
    ClinicPhoneSchema.nullable().optional(),
  ),
  timezone: z.string().trim().refine(isValidTimeZone, 'Choose a valid time zone').optional(),
});
export type UpdateClinicInput = z.infer<typeof UpdateClinicInput>;
