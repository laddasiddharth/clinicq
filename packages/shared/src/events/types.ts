import type { QueueStatus, TokenSource, TokenStatus } from '../schemas/enums';

export interface WaitEstimate {
  lowMin: number;
  highMin: number;
  avgConsultMinutes: number;
  paused: boolean;
}

export interface QueueTokenRef {
  tokenNo: number;
  isPriority: boolean;
}

/** Sent to the public room and the TV. Never contains names or phones (D-05). */
export interface PublicQueueSnapshot {
  queueDayId: string;
  doctorId: string;
  doctorName: string;
  status: QueueStatus;
  version: number;
  current: QueueTokenRef | null;
  next: QueueTokenRef[];
  waitingCount: number;
  avgConsultMinutes: number;
}

export interface StaffTokenRow {
  id: string;
  tokenNo: number;
  patientName: string;
  phoneMasked: string;
  source: TokenSource;
  status: TokenStatus;
  isPriority: boolean;
  createdAt: string;
  calledAt: string | null;
  recalledAt: string | null;
}

export interface StaffQueueSnapshot extends PublicQueueSnapshot {
  tokens: StaffTokenRow[];
  undoable: { eventId: string; label: string; expiresAt: string } | null;
}

export interface TokenView {
  id: string;
  tokenNo: number;
  isPriority: boolean;
  status: TokenStatus;
  patientName: string;
  doctor: { id: string; name: string };
  clinic: { name: string; slug: string };
  queue: {
    queueDayId: string;
    status: QueueStatus;
    version: number;
    currentTokenNo: number | null;
  };
  peopleAhead: number;
  estimate: WaitEstimate | null;
  message: string | null;
}

/** GET /doctors (staff). */
export interface StaffDoctor {
  id: string;
  name: string;
  specialty: string | null;
  isActive: boolean;
  dailyTokenLimit: number;
  avgConsultMinutes: number;
}

/** GET /public/clinics/:slug — the page a patient lands on after scanning the QR. */
export interface PublicDoctor {
  id: string;
  name: string;
  specialty: string | null;
  /** Taking tokens right now (from 60 min before a session until it ends). */
  isOpenNow: boolean;
  /** When not open: why. TOO_EARLY = later today, CLOSED = done for today, NO_HOURS = no online tokens. */
  closedReason: 'TOO_EARLY' | 'CLOSED' | 'NO_HOURS' | null;
  /** ISO start of the next session when not open (null when open or NO_HOURS). */
  nextOpenAt: string | null;
  /** WAITING tokens in today's queue. */
  waitingCount: number;
}

export interface PublicClinicResponse {
  clinic: { name: string; address: string | null; slug: string };
  doctors: PublicDoctor[];
}

export interface ApiErrorBody {
  error: { code: string; message: string; details?: unknown };
}

export type JoinRequest =
  | { room: 'queue'; queueDayId: string }
  | { room: 'staff'; queueDayId: string }
  | { room: 'display'; clinicSlug: string };

export interface ServerToClientEvents {
  'queue:updated': (snapshot: PublicQueueSnapshot) => void;
  'queue:staff-updated': (snapshot: StaffQueueSnapshot) => void;
  'token:called': (payload: {
    queueDayId: string;
    tokenNo: number;
    isPriority: boolean;
    doctorName: string;
  }) => void;
}

export interface ClientToServerEvents {
  join: (req: JoinRequest, ack?: (res: { ok: boolean; error?: string }) => void) => void;
  leave: (req: JoinRequest) => void;
}
