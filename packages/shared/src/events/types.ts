import type { QueueStatus, TokenSource, TokenStatus } from '../schemas/enums';
import type { JoinAck, JoinRoomInput } from '../schemas/queue';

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

/** The token page's status line (`TokenView.message`), by meaning (D-47). */
export type TokenMessageCode =
  | 'DONE'
  | 'PAST'
  | 'BOOKING_CANCELLED'
  | 'DOCTOR_UNAVAILABLE'
  | 'DOCTOR_UNAVAILABLE_TODAY'
  | 'YOUR_TURN'
  | 'MISSED'
  | 'CANCELLED'
  | 'CLINIC_CLOSED'
  | 'BREAK'
  | 'BREAK_NEXT'
  | 'NEXT';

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
    /** The token with the doctor now ("Now serving"); null between patients, as on the TV. */
    currentTokenNo: number | null;
  };
  /** The queue's clinic-local date, yyyy-MM-dd. */
  date: string;
  /** Booked for a later day (D-40): no position or estimate until that day. */
  isFuture: boolean;
  /** ISO start of the doctor's first session on that day, for a future token; else null. */
  startsAt: string | null;
  peopleAhead: number;
  estimate: WaitEstimate | null;
  /** The status line in English; null when there's nothing to say. */
  message: string | null;
  /** Which status line `message` is, so the page can show it in the patient's language (D-47). */
  messageCode: TokenMessageCode | null;
  /** Telegram alerts (D-34): deep link when the clinic runs the bot, and whether it's linked. */
  alerts: { telegramUrl: string | null; telegramLinked: boolean };
}

/** POST /public/clinics/:slug/find-tokens: today's and tomorrow's active tokens for the phone. */
export interface FindTokensResponse {
  tokens: TokenView[];
}

/** GET /doctors (staff). */
export interface StaffDoctor {
  id: string;
  name: string;
  specialty: string | null;
  isActive: boolean;
  dailyTokenLimit: number;
  avgConsultMinutes: number;
  /** At least one weekly session set (admin checklist, 4.2). */
  hasHours: boolean;
  /** Today's queue status, or null while today's queue doesn't exist yet. */
  todayStatus: QueueStatus | null;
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
  /** ISO start of the doctor's first session tomorrow; null = no session, so no booking (D-40). */
  tomorrowStartsAt: string | null;
  /** Today's / tomorrow's queue has reached the daily token limit: no QR tokens (D-52). */
  todayFull: boolean;
  tomorrowFull: boolean;
}

export interface PublicClinicResponse {
  clinic: { name: string; address: string | null; slug: string };
  doctors: PublicDoctor[];
  /** Taking a token needs a phone code first (REQUIRE_OTP). */
  otpRequired: boolean;
  /** This server can send phone codes; without them "Find my token" is hidden (D-41). */
  otpAvailable: boolean;
}

export interface ApiErrorBody {
  error: { code: string; message: string; details?: unknown };
}

export type JoinRequest = JoinRoomInput;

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
  join: (req: JoinRequest, ack?: (res: JoinAck) => void) => void;
  leave: (req: JoinRequest) => void;
}

/** GET /public/clinics/:slug/display — the waiting-room TV (D-26). Public data only. */
export interface PublicDisplayResponse {
  clinic: { name: string; slug: string };
  /**
   * Every active doctor, by name. `snapshot` is null until today's queue exists (D-10).
   * `doneForToday`: no session left today (or no hours), as of this response.
   */
  doctors: {
    id: string;
    name: string;
    snapshot: PublicQueueSnapshot | null;
    doneForToday: boolean;
  }[];
}
