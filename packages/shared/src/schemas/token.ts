import { z } from 'zod';
import { PhoneSchema } from './phone';

export const PatientName = z
  .string()
  .trim()
  .min(2, 'Please enter a name')
  .max(60, 'Name is too long')
  .transform((s) => s.replace(/\s+/g, ' '));

/** Patient takes a token from the QR page. otpTicket becomes required in Phase 3. */
export const CreateTokenInput = z.object({
  patientName: PatientName,
  patientPhone: PhoneSchema,
  otpTicket: z.string().optional(),
});
export type CreateTokenInput = z.infer<typeof CreateTokenInput>;

/** Receptionist adds a walk-in; phone optional, priority for emergencies (D-08). */
export const WalkInInput = z.object({
  patientName: PatientName,
  patientPhone: PhoneSchema.optional(),
  isPriority: z.boolean().default(false),
});
export type WalkInInput = z.infer<typeof WalkInInput>;

/** Normalized name used for duplicate detection (D-03). */
export const normalizeName = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();
