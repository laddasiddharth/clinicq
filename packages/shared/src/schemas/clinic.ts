import { z } from 'zod';
import { SLUG_MAX, SLUG_MIN, SLUG_PATTERN } from '../utils/slug';
import type { AuthResponse } from './auth';

/** Optional form text: blank → undefined, so an empty input means "not given". */
const optionalText = <T extends z.ZodType>(schema: T) =>
  z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    schema.optional(),
  );

export const SlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(SLUG_MIN, `At least ${SLUG_MIN} characters`)
  .max(SLUG_MAX, `At most ${SLUG_MAX} characters`)
  .regex(SLUG_PATTERN, 'Use lowercase letters, digits and single hyphens');

/** A clinic's contact number: landlines allowed, so looser than PhoneSchema (mobile only). */
export const ClinicPhoneSchema = z
  .string()
  .trim()
  .regex(/^\+?[\d\s-]{6,20}$/, 'Enter a valid phone number');

export const ClinicNameSchema = z
  .string()
  .trim()
  .min(2, 'Enter the clinic name')
  .max(100, 'At most 100 characters');

export const PASSWORD_MIN = 8;

/** POST /clinics (D-35). */
export const RegisterClinicInput = z.object({
  clinic: z.object({
    name: ClinicNameSchema,
    slug: optionalText(SlugSchema),
    address: optionalText(z.string().trim().max(300, 'At most 300 characters')),
    phone: optionalText(ClinicPhoneSchema),
  }),
  owner: z.object({
    name: z.string().trim().min(2, 'Enter your name').max(100, 'At most 100 characters'),
    email: z.string().trim().toLowerCase().pipe(z.email('Enter a valid email')),
    password: z
      .string()
      .min(PASSWORD_MIN, `At least ${PASSWORD_MIN} characters`)
      .max(200, 'At most 200 characters'),
  }),
});
export type RegisterClinicInput = z.infer<typeof RegisterClinicInput>;

/** 201 from POST /clinics: the new owner, already logged in. */
export type RegisterClinicResponse = AuthResponse;

/** GET /clinics/me: my clinic plus what the /admin onboarding checklist needs. */
export interface ClinicMeResponse {
  clinic: {
    id: string;
    name: string;
    slug: string;
    address: string | null;
    phone: string | null;
    timezone: string;
  };
  setup: {
    /** Active doctors. */
    doctors: number;
    /** Active doctors with at least one weekly session. */
    doctorsWithHours: number;
  };
}
