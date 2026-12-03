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
