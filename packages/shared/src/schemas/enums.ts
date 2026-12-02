import { z } from 'zod';

export const StaffRole = z.enum(['OWNER', 'RECEPTIONIST', 'DOCTOR']);
export type StaffRole = z.infer<typeof StaffRole>;

export const QueueStatus = z.enum(['OPEN', 'PAUSED', 'CLOSED']);
export type QueueStatus = z.infer<typeof QueueStatus>;

export const TokenStatus = z.enum(['WAITING', 'CALLED', 'DONE', 'SKIPPED', 'CANCELLED']);
export type TokenStatus = z.infer<typeof TokenStatus>;

export const TokenSource = z.enum(['QR', 'WALKIN', 'BOOKED']);
export type TokenSource = z.infer<typeof TokenSource>;

/** Tokens that still hold a place in today's queue (D-03). */
export const ACTIVE_TOKEN_STATUSES: readonly TokenStatus[] = ['WAITING', 'CALLED', 'SKIPPED'];
