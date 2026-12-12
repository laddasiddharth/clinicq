# API Contract

Base: server `http://localhost:4000`, reached from the web app as `/api/*` (Next.js rewrite).
All bodies are JSON and validated by Zod schemas in `packages/shared/src/schemas/`. Schema name in **bold**.
Errors: `{ "error": { "code": "QUEUE_FULL", "message": "…", "details"?: {} } }`. `message` is English; patient pages show their own text by `code` + `details` (D-47).

## Shared types (`packages/shared/src/events/`)

```ts
type TokenStatus = 'WAITING' | 'CALLED' | 'DONE' | 'SKIPPED' | 'CANCELLED';
type QueueStatus = 'OPEN' | 'PAUSED' | 'CLOSED';

interface WaitEstimate { lowMin: number; highMin: number; avgConsultMinutes: number; paused: boolean }

interface PublicQueueSnapshot {          // public room + TV
  queueDayId: string; doctorId: string; doctorName: string;
  status: QueueStatus; version: number;
  current: { tokenNo: number; isPriority: boolean } | null;
  next: { tokenNo: number; isPriority: boolean }[];   // up to 3
  waitingCount: number; avgConsultMinutes: number;
}

interface StaffQueueSnapshot extends PublicQueueSnapshot {
  tokens: { id: string; tokenNo: number; patientName: string; phoneMasked: string;
            source: 'QR'|'WALKIN'|'BOOKED'; status: TokenStatus; isPriority: boolean;
            createdAt: string; calledAt: string|null; recalledAt: string|null }[];
  undoable: { eventId: string; label: string; expiresAt: string } | null;
}

interface TokenView {                    // GET /public/tokens/:id
  id: string; tokenNo: number; isPriority: boolean; status: TokenStatus;
  patientName: string;                   // only this token's own name
  doctor: { id: string; name: string }; clinic: { name: string; slug: string };
  queue: { queueDayId: string; status: QueueStatus; version: number; currentTokenNo: number | null }; // the CALLED token ("Now serving"), null between patients
  date: string;                          // the queue's clinic-local date, yyyy-MM-dd
  isFuture: boolean;                     // booked for a later day (D-40): no position/estimate yet
  startsAt: string | null;               // first session start that day (ISO), future tokens only
  peopleAhead: number; estimate: WaitEstimate | null;
  message: string | null;                // English: "Doctor on a short break", "Clinic closed for today", …
  messageCode: TokenMessageCode | null;  // the same message as a code (BREAK, CLINIC_CLOSED, YOUR_TURN, …): pages translate it (D-47)
  alerts: { telegramUrl: string | null;   // t.me/<bot>?start=<id> while the bot runs (D-34)
            telegramLinked: boolean };
}
```

## Health (no auth, D-42)

| Method | Path | Response |
|---|---|---|
| GET | `/health` | 200 `{ ok: true }` — the process is up. Never touches the database. Render's health check |
| GET | `/health/db` | 200 `{ ok: true, db: 'up' }` after `SELECT 1`; 503 `DB_UNAVAILABLE` when the ping fails or takes over 2 s (the cause is logged, not returned). `Cache-Control: no-store`. The uptime monitor's check |

## Test only (NOTIFIER=test, which needs NODE_ENV=test; D-48)

| Method | Path | Response |
|---|---|---|
| GET | `/test/outbox?to=<phone>` (**OutboxQuery**) | 200 `{ messages: { to, message, kind, sentAt }[] }`, oldest first: what the test notifier "sent" to that number (OTP codes included). `Cache-Control: no-store`. 400 bad phone. The route does not exist on any other server (404) |

## Auth

`StaffProfile = { id, name, email, role, clinicId, clinicName, clinicSlug, doctorId }` (`packages/shared/src/schemas/auth.ts`).

| Method | Path | Body | Response |
|---|---|---|---|
| POST | `/auth/login` | **LoginInput** `{ email, password }` | 200 **AuthResponse** `{ staff: StaffProfile }` + httpOnly cookie (12 h). 401 `UNAUTHORIZED` (same message for unknown email / wrong password / deactivated), 429 `RATE_LIMITED` after 10 failed tries per IP per 15 min (successful logins don't count, D-51) |
| POST | `/auth/logout` | — | 204 |
| GET | `/auth/me` | — | 200 `{ staff: StaffProfile }`; 401 if no/invalid cookie or the account was deactivated |
| GET | `/auth/socket-ticket` | — | 200 **SocketTicketResponse** `{ ticket, expiresInSec: 60 }` (`Cache-Control: no-store`) for the socket handshake (D-21); 401 without a session |

## Public (no auth)

| Method | Path | Body / query | Response |
|---|---|---|---|
| GET | `/public/clinics/:slug` | — | **PublicClinicResponse** `{ clinic: {name, address, slug}, doctors: [{id, name, specialty, isOpenNow, closedReason, nextOpenAt, waitingCount, tomorrowStartsAt, todayFull, tomorrowFull}], otpRequired, otpAvailable }`. `otpAvailable` = this server can send phone codes (SMS; in dev the console) — false hides "Find my token" (D-41). `otpRequired` = REQUIRE_OTP. Inactive doctors and doctors whose queue was closed today are left out. `isOpenNow` = taking tokens (60 min before a session until it ends); `closedReason` TOO_EARLY / CLOSED / NO_HOURS; `nextOpenAt` = next session start (ISO); `tomorrowStartsAt` = first session start tomorrow (ISO), null = no session, so no booking (D-40). `todayFull` / `tomorrowFull` = that day's queue has reached the daily token limit, so QR tokens would get `QUEUE_FULL` (D-52). Cached up to 30 s per backend process, dropped when one of the clinic's queues changes (D-46). 404 unknown slug |
| POST | `/public/doctors/:doctorId/tokens` | **CreateTokenInput** `{ patientName, patientPhone, otpTicket?, day?, lang? }` — `day` `'today'` (default) / `'tomorrow'` (D-40); `lang` `en` (default) / `te` / `hi`, the page's language, stored on the token for Telegram alerts (D-47) | 201 **IssueTokenResponse** `{ token: { id, tokenNo, isPriority, status, queueDayId }, existing: false }`; 200 with `existing: true` for a duplicate (D-03). The page then loads `GET /public/tokens/:id`. Booking ahead (D-40): `today` before the session opens for tokens, or `tomorrow`, gives a token with source BOOKED and the next number of that day's queue (tomorrow's is created ahead); limits and duplicates count per day. Errors (409): `OUTSIDE_HOURS` (`details.reason` CLOSED / NO_HOURS + times; NO_SESSION = no session tomorrow), `QUEUE_FULL`, `QUEUE_CLOSED`, `PHONE_LIMIT`, `DOCTOR_UNAVAILABLE`; 401 `OTP_REQUIRED` (REQUIRE_OTP and no ticket), 401 `OTP_INVALID` (ticket expired, forged, or for another phone); 404 unknown doctor; 429 after 10 per IP per hour. A valid ticket sets `phoneVerified`; one ticket can take several tokens until it expires (D-32) |
| GET | `/public/tokens/:id` | — | `TokenView`. `estimate` only while WAITING today (none for a future booking: `isFuture`, `startsAt`, D-40); `peopleAhead` counts the CALLED patient + WAITING tokens called first; `message` per D-18. 404 unknown or malformed id |
| DELETE | `/public/tokens/:id` | — | 200 `TokenView` (status CANCELLED). WAITING/SKIPPED → CANCELLED; already CANCELLED → 200 (no change); CALLED/DONE → 409 `INVALID_STATE`; 404 unknown or malformed id. No `expectedVersion` (D-23). |
| GET | `/public/queues/:queueDayId` | — | `PublicQueueSnapshot` |
| GET | `/public/clinics/:slug/display` | — | **PublicDisplayResponse** `{ clinic: {name, slug}, doctors: [{ id, name, snapshot: PublicQueueSnapshot \| null, doneForToday }] }` — every active doctor by name; `snapshot` null until today's queue exists; `doneForToday` = no session left today or no hours (the TV shows "Closed for today"); never creates queue days (D-26). 404 unknown slug |
| POST | `/public/otp/send` | **OtpSendInput** `{ phone }` | 202 **OtpSendResponse** `{ requestId, expiresInSec: 300, resendAfterSec: 30 }`. 429 `RATE_LIMITED` after 3 per phone or 10 per IP per hour (DB counts, D-12); 503 `OTP_SEND_FAILED` (not counted, D-32); 503 `OTP_UNAVAILABLE` in production without an SMS notifier (D-41); 400 invalid phone |
| POST | `/public/otp/verify` | **OtpVerifyInput** `{ requestId, code }` | 200 **OtpVerifyResponse** `{ otpTicket, expiresInSec: 600 }` (JWT, issuer `clinicq-otp`, `{phone}`). 400 `OTP_INVALID` with `details.reason` NOT_FOUND / WRONG_CODE (+ `attemptsLeft`) / EXPIRED / USED / TOO_MANY_ATTEMPTS (5 tries) |
| POST | `/public/clinics/:slug/find-tokens` | **FindTokensInput** `{ otpTicket }` | 200 **FindTokensResponse** `{ tokens: TokenView[] }`: today's WAITING / CALLED / SKIPPED tokens for the ticket's phone at this clinic, then tomorrow's bookings (D-40), oldest first (may be empty). Always needs a ticket, whatever REQUIRE_OTP says (D-33). 401 `OTP_INVALID`; 400 no ticket; 404 unknown slug |

## Staff (cookie auth; all scoped to `req.staff.clinicId`)

| Method | Path | Roles | Body | Response |
|---|---|---|---|---|
| GET | `/doctors` | all | — | `{ doctors: StaffDoctor[] }` (`id, name, specialty, isActive, dailyTokenLimit, avgConsultMinutes, hasHours, todayStatus`), my clinic only, active and inactive. `hasHours` / `todayStatus` (today's `QueueStatus` or null) |
| GET | `/doctors/:id/today` | all | — | `StaffQueueSnapshot` (creates today's queue if needed) |
| POST | `/doctors/:id/tokens` | OWNER, RECEPTIONIST | **WalkInInput** `{ patientName, patientPhone?, isPriority? }` | 201 **WalkInResponse** `{ token, existing, overLimit }` (skips hours + daily limit; `overLimit` warns the panel). + `snapshot: StaffQueueSnapshot`. 409 `QUEUE_CLOSED` / `DOCTOR_UNAVAILABLE` / `PHONE_LIMIT` |
| POST | `/queues/:queueDayId/next` | OWNER, RECEPTIONIST, DOCTOR(own) | **QueueActionInput** `{ expectedVersion }` | 200 `StaffQueueSnapshot` / 409 `STALE_STATE` with `details.snapshot` |
| POST | `/tokens/:id/skip` | same | `{ expectedVersion }` | same |
| POST | `/tokens/:id/recall` | same | `{ expectedVersion }` | same |
| POST | `/tokens/:id/done` | same | `{ expectedVersion }` | same |
| POST | `/queues/:queueDayId/pause` / `/resume` / `/close` | OWNER, RECEPTIONIST | `{ expectedVersion }` | same |
| POST | `/queues/:queueDayId/undo` | OWNER, RECEPTIONIST | **UndoInput** `{ eventId, expectedVersion }` (`eventId` from `snapshot.undoable`) | same; 409 `UNDO_EXPIRED` |

Queue action errors (all 409 unless noted): `STALE_STATE` (`details.snapshot` = fresh `StaffQueueSnapshot`), `QUEUE_PAUSED` (call next), `QUEUE_CLOSED`, `INVALID_STATE` (skip/done a token that isn't CALLED, recall one that isn't SKIPPED). 403 role / DOCTOR on a colleague's queue, 404 other clinic. Repeating an action that is already done returns 200 without a version check (D-16).

## Owner

In the public demo clinic (`clinics.is_demo`, D-49) every `POST`/`PATCH`/`DELETE` under `/staff` and `PATCH /clinics/me` returns 403 `DEMO_LOCKED`; reads, doctors, hours and queue actions work.

| Method | Path | Body | Notes |
|---|---|---|---|
| POST | `/clinics` | **RegisterClinicInput** `{ clinic: {name, slug?, address?, phone?}, owner: {name, email, password} }` (blank optional fields = not given) | public, 5/hour/IP; creates clinic + OWNER, logs in: 201 **RegisterClinicResponse** = `AuthResponse` + session cookie. 409 `SLUG_TAKEN` (a slug you chose is used), 409 `EMAIL_TAKEN`, 429 `RATE_LIMITED` (D-35) |
| GET | `/clinics/me` | — | **ClinicMeResponse** `{ clinic: {id, name, slug, address, phone, timezone}, setup: {doctors, doctorsWithHours} }` (active doctors; feeds the /admin checklist). Any staff role |
| PATCH | `/clinics/me` | **UpdateClinicInput** `{ name?, address?, phone?, timezone? }` (blank address/phone = clear; timezone IANA) | OWNER. 200 `ClinicMeResponse`. Slug can't change (D-36) |
| POST | `/doctors` | **DoctorInput** `{ name, specialty?, dailyTokenLimit? (1–500, default 60), avgConsultMinutes? (1–120, default 8) }` | OWNER. 201 `{ doctor: StaffDoctor }` |
| PATCH | `/doctors/:id` | **DoctorUpdateInput** (any of the above + `isActive`) | OWNER. 200 `{ doctor }` |
| DELETE | `/doctors/:id` | — | OWNER. Soft delete: `isActive=false`, history kept. 200 `{ doctor }` |
| GET | `/doctors/:id/hours` | — | OWNER. **DoctorHoursResponse** `{ doctor: {id, name}, hours: [{weekday, startTime, endTime}] }` sorted by weekday, start |
| PUT | `/doctors/:id/hours` | **DoctorHoursInput** `{ hours: [{weekday 0–6, startTime, endTime}] }` | OWNER. Replaces the whole week. HH:MM, start < end, ≤ 2 per weekday, no overlap (touching ok) (D-36). 200 `DoctorHoursResponse` |
| POST | `/doctors/:id/absent` | — | OWNER, RECEPTIONIST. "Absent today": creates today's queue if needed and closes it (WAITING/SKIPPED → CANCELLED, `meta.reason='absent'`; patients see "Doctor unavailable today…"). No `expectedVersion`; repeat = 200 no-op. 409 `INVALID_STATE` once a patient was called today. Undoable for 30 s (label "Absent today"). 200 `StaffQueueSnapshot` (D-36) |
| GET | `/staff` | — | OWNER. **StaffListResponse** `{ staff: StaffMember[] }` (`id, name, email, role, doctorId, doctorName, isActive`) |
| POST | `/staff` | **StaffInput** `{ name, email, password, role, doctorId? }` | OWNER. DOCTOR needs `doctorId` of this clinic (404 otherwise) with no account yet (409 `DOCTOR_LINKED`); other roles drop it. 409 `EMAIL_TAKEN`. 201 `{ member }` |
| PATCH | `/staff/:id` | **StaffUpdateInput** `{ name?, role?, doctorId?, isActive? }` | OWNER. Takes effect on open sessions at once. Own role / own deactivation → 403. 200 `{ member }` |
| DELETE | `/staff/:id` | — | OWNER. Deactivate (never deleted). Not yourself (403). 200 `{ member }` |
| POST | `/staff/:id/password` | **ResetPasswordInput** `{ password }` (8–200) | OWNER, not yourself (403). Ends every older session of that account. 204 |
| GET | `/clinics/me/reports?from=YYYY-MM-DD&to=YYYY-MM-DD&doctorId?` | **ReportsQuery** | OWNER. **ReportsResponse**, see below. 400 reversed range, > 366 days, `to` after clinic today, bad date; 404 doctor of another clinic (D-37) |

Reports response (**ReportsResponse**, D-37):
```ts
{ range: { from: string; to: string; doctorId: string | null };
  days: { date: string; served: number; noShows: number; cancelled: number;
          avgWaitMin: number | null; avgConsultMin: number | null }[];   // every date, oldest first
  peakHours: { hour: number; tokens: number }[];   // 0–23, clinic-local hour of createdAt
  totals: { served; noShows; cancelled; noShowRate: number | null /* 0–1 */;
            avgWaitMin; avgConsultMin; estimateErrorMin } }       // minutes: 1 decimal or null
```
- Day = the queue's clinic-local date. served = DONE; no-show = skipped and never done (still SKIPPED, or CANCELLED by day-end cleanup D-11); cancelled = CANCELLED and never skipped. `noShowRate` = noShows / (served + noShows).
- wait = `calledAt − createdAt` (every called token); consult = `doneAt − startedAt`. Totals average over tokens, not days.
- `estimateErrorMin`: mean |`estimated_wait_min` (midpoint stored at creation) − actual wait| over called tokens with an estimate. This is your resume metric.
- Aggregates only: no names, phones or token ids. The page's CSV is built in the browser from `days`.

## Socket.IO

Connect: `io(NEXT_PUBLIC_SOCKET_URL, { transports: ['websocket', 'polling'], withCredentials: true, auth })` — `frontend/src/lib/socket.ts`. Staff pages pass `auth: { ticket }` from `GET /auth/socket-ticket`, fetched before every connection attempt (D-21); without a ticket the server falls back to the session cookie.

| Direction | Event | Payload |
|---|---|---|
| C→S | `join` | **JoinRoomInput** `{ room: 'queue', queueDayId }` · `{ room: 'staff', queueDayId }` (cookie checked) · `{ room: 'display', clinicSlug }`. Ack **JoinAck** `{ ok: true }` or `{ ok: false, error: 'BAD_REQUEST' \| 'NOT_FOUND' \| 'UNAUTHORIZED' \| 'FORBIDDEN' \| 'INTERNAL' }` (D-19) |
| C→S | `leave` | same (no ack) |
| S→C | `queue:updated` | `PublicQueueSnapshot` → `queue:{id}` and `clinic:{clinicId}:display` |
| S→C | `queue:staff-updated` | `StaffQueueSnapshot` → `queue:{id}:staff` |
| S→C | `token:called` | `{ queueDayId, tokenNo, isPriority, doctorName }` (TV chime) → `queue:{id}` and `clinic:{clinicId}:display` |

Sent after commit by every queue mutation: token issue (QR and walk-in; not for a duplicate), call next, skip, recall, done, pause, resume, close, undo — and patient cancel. Not awaited by the response; a failed broadcast is logged only (D-20).

Client rules: on `connect` → re-join rooms → REST re-fetch. Ignore payloads whose `version` < local.
