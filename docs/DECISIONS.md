# Decisions & Edge Cases

Default answers so implementation is never blocked. Change after talking to the pilot clinic — and update this file (keep the D-number, add "Changed on <date>: …").

## Architectural decisions (fixes to the PRD)

| ID | Decision | Why |
|---|---|---|
| D-01 | Call-next / skip / recall / done / undo all lock `queue_days` row with `FOR UPDATE` and check `expectedVersion`. No `SKIP LOCKED`. | `SKIP LOCKED` on tokens lets 2 concurrent call-next requests call 2 different patients. Row lock serializes; version check turns the losing request into `409 STALE_STATE` instead of a second advance. |
| D-02 | Recall: SKIPPED → WAITING with `recalledAt=now()`. Call-next order: `is_priority DESC, recalled_at ASC NULLS LAST, token_no ASC`. | Keeps the invariant "max one CALLED per queue"; recalled patient goes next as the PRD wants. |
| D-03 | Same phone + same doctor + same normalized name (trim, lowercase) with an active token (WAITING/CALLED/SKIPPED) → return that token (200, `existing: true`). Different name → new token, max **3 active tokens per phone per clinic per day**. | Resolves the PRD conflict between "return existing" and "family members". |
| D-04 | Events store `fromStatus`, `toStatus`, `meta` (JSON: e.g. previous CALLED token id). Undo reverses the latest staff event on that queue if < 30 s old and the queue version is still `eventVersion`. Only one level of undo. | Undo must know what to restore. |
| D-05 | Two rooms per queue: public (numbers/counts) and staff (names, masked phones). | Privacy NFR. |
| D-06 | Phones normalized to E.164 India (`+91XXXXXXXXXX`) on input; validated with a Zod regex `^[6-9]\d{9}$` after stripping `+91`/`0`. | One canonical form for dedupe and rate limiting. |
| D-07 | `startedAt = calledAt` (set together). Consultation time = `doneAt − startedAt`. | PRD note; no separate "start" button. |
| D-08 | Priority (emergency) walk-ins get a normal `tokenNo` (no gap for others) but `isPriority=true`; TV shows "E" instead of the number. | PRD. |
| D-09 | Patient's token UUID is the only credential for viewing/cancelling it. | No patient accounts; UUID v4 is unguessable. |
| D-10 | QueueDay created lazily (`INSERT … ON CONFLICT DO NOTHING`) by the first token or the first time staff open today's panel. No cron. | PRD. |
| D-11 | Stale queue days (date < clinicToday) are closed on first touch: WAITING/SKIPPED → CANCELLED, CALLED → DONE, status CLOSED, events `QUEUE_CLOSED`. | Reports stay clean without a cron. |
| D-12 | Rate limits: Phase 1–3 `express-rate-limit` memory store; Phase 4 Redis store. Token create: 10/IP/hour. OTP send: 3/phone/hour (DB count on `otp_requests`), 10/IP/hour. | PRD; DB count survives restarts. |
| D-13 | API is reached via Next.js rewrite `/api/*` → server, so cookies are first-party. Socket connects directly to the server URL. | Avoids SameSite=None cross-site cookie pain. |
| D-14 | Timestamps stored UTC; `QueueDay.date` is clinic-local date stored as `@db.Date`. | PRD note. |
| D-15 | Scoping errors: a doctor/queue/token in another clinic (or missing) → `404 NOT_FOUND`. DOCTOR staff acting on a colleague's queue in the same clinic → `403 FORBIDDEN`. Helpers in `backend/src/middleware/scopeClinic.ts`. | 404 hides which ids exist in other clinics; inside one clinic there is nothing to hide, and 403 tells the doctor why. |
| D-16 | Queue action order after the lock: (1) already done (Done on DONE, Pause on PAUSED, Skip on SKIPPED, Close on CLOSED) → `200` + current snapshot, **no version check, no bump**; (2) version check → `409 STALE_STATE`; (3) state checks (`QUEUE_PAUSED`, `QUEUE_CLOSED`, `INVALID_STATE`); (4) apply, write events, version + 1. Call next with nobody called and nobody waiting changes nothing and keeps the version. | A double tap after a slow response is harmless instead of a confusing 409. |
| D-17 | Undo: all events of one action share `queueVersion` = the version it produced, and carry `meta.action` + `meta.prevQueue`. Undo is allowed only while that version is still current, the action is < 30 s old, it was a staff action and not itself an Undo; otherwise `409 UNDO_EXPIRED`. Undo reverts each token event (clearing the timestamp it set; Recall restores `prevRecalledAt`), restores queue status/currentTokenNo, writes `UNDONE` events and is a **new** version (never a rewind). Close day is undoable. Token creation is not (no undo for issuing). | One level, no history stack; a new version keeps every client's version check simple. |
| D-18 | Token page `message` (first match wins): DONE → "Consultation done. Get well soon."; earlier day → "This token was for an earlier day."; CALLED → "It's your turn. Please go in."; SKIPPED → "You missed your turn. Please speak to the reception desk."; CANCELLED → "Clinic closed for today." if the queue is CLOSED, else "This token was cancelled."; WAITING → doctor inactive "Doctor unavailable today, please contact the clinic.", queue CLOSED "Clinic closed for today.", PAUSED "Doctor on a short break." (+ " You're next." at 0 ahead), 0 ahead "You're next.", else null. | One place for the wording; the page shows it as-is. |
| D-19 | Socket `join` always acks. `{ ok: true }`, or `{ ok: false, error }` with: `BAD_REQUEST` (fails the Zod schema), `NOT_FOUND` (unknown queue/clinic, or a staff room in another clinic), `UNAUTHORIZED` (staff room without a valid session cookie), `FORBIDDEN` (DOCTOR joining a colleague's staff room), `INTERNAL` (unexpected server error, logged). Public queue and display rooms need no login (public data only; display joins by clinic slug). The session cookie is checked once, at the handshake: a staff socket stays in its rooms until it disconnects (≤ 12 h session); logout does not drop open sockets. | Same answers as REST (D-15). Handshake-only auth keeps no per-staff socket registry (rule 9); the exposure is bounded by the session length. |
| D-20 | `broadcastQueue` runs after the transaction commits and is not awaited by the response. It reads the queue fresh; a failure is logged and the request still succeeds. Broadcasts may arrive out of order — clients drop snapshots whose `version` is lower than theirs, and re-fetch over REST on (re)connect. | Sockets are hints, REST is truth (ARCHITECTURE "Real-time"); a socket hiccup must never undo or fail a committed queue change. |
| D-21 | Staff sockets authenticate with a **socket ticket**: `GET /auth/socket-ticket` (through `/api`, so the session cookie is first-party) returns a JWT valid 60 s, issuer `clinicq-socket`; the client sends it as `auth.ticket` on every connection attempt (re-fetched on reconnect). Tickets and session tokens are not interchangeable (different issuers). The server still accepts the session cookie when no ticket is sent (same-site setups such as localhost). | In production the frontend (Vercel) and server (Render) are different sites, so the cookie set through the rewrite never reaches the socket's handshake. A short TTL keeps a leaked ticket nearly useless. |
| D-22 | Connection banner: connected → nothing; dropped → yellow "Reconnecting…"; still down after **10 s**, or the browser reports no network → red "Offline" (the panel disables its action buttons). Back online → reconnect, re-join, re-fetch over REST. Before the first connect nothing is shown (a first connect that never succeeds turns red after 10 s). In dev, a `localhost` socket URL is swapped for the page's host so a phone on the same Wi-Fi reaches the server. | Brief blips shouldn't block the receptionist; a longer outage must, because the panel would act on stale data. |
| D-23 | Patient cancel `DELETE /public/tokens/:id` (F10): the UUID is the credential (D-09). Locks the `queue_days` row, **no `expectedVersion`** (the patient isn't running the queue). WAITING / SKIPPED → CANCELLED (`cancelledAt`, event `CANCELLED` with `actorStaffId = null`, `meta.action = 'PATIENT_CANCEL'`, version + 1, broadcast after commit); already CANCELLED → 200, nothing changes; CALLED / DONE → 409 `INVALID_STATE`. Not undoable by staff, and — because it bumps the version — it ends the staff Undo window of the previous action (D-17). | Keeps D-17 simple (any queue change ends Undo); a cancel inside the 30 s window is rare and staff can fix it by hand. Idempotent so a double tap or retry is harmless. |
| D-24 | Page JS budgets count **the page's own code only**: gzipped JS a route loads beyond the chunks every page shares (React + Next.js runtime, ~134 KB gz on Next 16.5 / React 19.3). Lazy chunks (e.g. socket.io-client after first paint) count too, listed separately. Measured on a production build (`next build` no longer prints sizes): load the route from `next start` and sum the JS `encodedBodySize` per chunk, minus the shared ones. | The shared runtime alone is over 100 KB, so a whole-page budget is unmeetable for every route; what the page adds is what we control. |
| D-25 | Panel keyboard shortcuts: `N` call next, `S` skip, `D` done, `U` undo (case-insensitive). A key runs its action only when the matching button is visible and enabled (same rules: not while busy or Offline, Call next not while PAUSED/CLOSED, Undo desk roles only); ignored while focus is in an input/textarea/select/contenteditable, with Ctrl/Alt/Cmd, and on key repeat. No confirmation — S/D act on the currently CALLED token, and Undo (30 s) covers mistakes. Buttons show the key and carry `aria-keyshortcuts`. | Shortcuts can never do something a click couldn't; typing a walk-in name must never skip a patient. |
| D-26 | `GET /public/clinics/:slug/display` returns `{ clinic: {name, slug}, doctors: [{ id, name, snapshot: PublicQueueSnapshot \| null }] }`: every **active** doctor (by name), with today's public snapshot or `null` while today's queue doesn't exist. Reading it never creates queue days (D-10); the first token's broadcast to `clinic:{id}:display` fills the column in. A CLOSED queue stays on screen as "Closed for today". | Every doctor gets a stable column from the morning; the TV is read-only and public, so it mustn't create rows. |
| D-27 | TV sound: on `token:called`, a two-tone chime synthesized with the Web Audio API (no audio file), then ~1.3 s later an `en-IN` voice says "Token 12, Dr. Rao" — for a priority token "Emergency patient, Dr. Rao" (the screen shows "E", D-08). Voice on by default, off with `?voice=off`. On load the page tries to start audio; the "Click to enable sound" button appears only if the browser blocks it. Kiosk TVs should run Chrome with `--autoplay-policy=no-user-gesture-required` so the 6-hourly reload never needs a click. | No binary asset or licensing question; sound survives the auto-reload on a properly set-up TV; quiet clinics can turn the voice off without code. |
| D-28 | Doctor view `/doctor`: any staff role. A DOCTOR sees only their own queue; OWNER/RECEPTIONIST pick a doctor (remembered in this device's localStorage, for a tablet shared in the consultation room). One action only: **Next** = the same `POST /queues/:id/next` with `expectedVersion` (current CALLED → DONE, next → CALLED); Skip, Recall, Undo, Pause, Close and walk-ins stay on the panel. Next is off while busy or Offline, while PAUSED ("Paused by reception"), CLOSED, and when nobody is CALLED and nobody WAITING. `N` is its shortcut (D-25 rules). 409 STALE_STATE applies the fresh snapshot and shows the same toast as the panel. | One primary action per screen; a doctor mid-consultation shouldn't have to read a list. Mistakes are fixed at the desk with Undo (30 s). |
| D-29 | QR poster `/admin/poster`: any staff role (the QR holds only the public link). The QR encodes `${NEXT_PUBLIC_WEB_URL}/c/${slug}`; if that is localhost but the page was opened by LAN address, the page's own origin is used instead, so a dev print opens on a phone. The link is printed under the QR. Slug comes from `StaffProfile.clinicSlug` (login and `/auth/me`). QR is SVG, error correction M; A4 with `@page { size: A4; margin: 0 }`; screen shows a preview and a Print button. | Reception reprints torn posters; a QR pointing at localhost is the classic first-demo failure. |
| D-30 | Notifications: first send at once, then retries after 1 s, 5 s, 30 s (4 tries), then log `NOTIFY_FAILED`. Every attempt re-reads the token and sends only while it is WAITING with an address (no phone / `redacted` → skipped). Jobs carry ids (`{ type, tokenId, attempt }`), never text. Notifiers return `{ ok: false }` instead of throwing and never put secrets in errors. Console notifier: full phone + text in dev, masked phone + kind only in production. `NOTIFIER=telegram` needs `TELEGRAM_BOT_TOKEN`; `NOTIFIER=msg91` fails env validation until it exists. Templates use DLT `{#var#}`, fit 160 chars with worst-case values; names cut to 30 chars, links never. | One retry schedule for all providers; a cancelled patient never gets a late message; startup errors beat silently dropped alerts. |
| D-31 | "Almost your turn": a WAITING token gets one message once it has **≤ 2** people ahead (CALLED counts as ahead) and `notified_at` is empty — not "exactly 2", because the trigger reads the committed state after the fact and two quick changes can jump someone from 3 ahead to 1. The trigger runs after **every** committed queue change (`afterQueueChange` = broadcast + trigger, used by every mutating route), never while the queue is PAUSED or CLOSED (Resume runs it). Claim = conditional `updateMany … WHERE notified_at IS NULL AND status = 'WAITING'` + `NOTIFIED` event (no `queueVersion`, no actor, so Undo ignores it) in one transaction, then enqueue (D-30). Joining with ≤ 2 ahead sets `notified_at` at creation, no message, no event. Text: "Token {n}, {doctor}: almost your turn. Please come near the room. {link}". | Exactly-once without locking the queue; no patient silently missed; no "come now" during a break. |
| D-32 | OTP (3.3): codes go to the phone number itself, so with `NOTIFIER=telegram` they are printed by the console notifier (dev); env validation refuses Telegram + required OTP in production. A failed send answers 503 `OTP_SEND_FAILED` and deletes the request row, so it doesn't count toward 3/phone/hour. A verified ticket (`clinicq-otp` issuer, 10 min) is reusable: one code can take tokens for several names on that phone, still capped by D-03. `REQUIRE_OTP` defaults to on in production, off elsewhere; production needs 32+ char `OTP_PEPPER` and `OTP_TICKET_SECRET` (elsewhere: a dev pepper and JWT_SECRET). Attempts are counted with a conditional increment before comparing (timing-safe), so parallel guesses can't exceed 5. | A provider outage shouldn't lock patients out; parents shouldn't need a code per child; misconfiguration fails at startup. |
| D-33 | "Find my token" (`/c/[slug]/find`) always needs a verified phone (OTP ticket), even when `REQUIRE_OTP` is off: it lists names tied to a phone number, so without the code anyone could look up a stranger's tokens (rule 7). Lists today's active tokens (`ACTIVE_TOKEN_STATUSES`: WAITING, CALLED, SKIPPED) at that clinic, across its doctors. The OTP SMS says "verification code" so one template serves both uses. | Privacy over convenience; one DLT template to register. |
| D-34 | Telegram alerts (3.5): updates by **long polling** (`getUpdates`, after `deleteWebhook`) — works on localhost and one Render instance, no public URL; only one process may poll. Bot username comes from `getMe` (no extra env). `/start <tokenId>` links today's active token to the private chat (`notify_channel = TELEGRAM`, `notify_address = chat id`); if the patient is already ≤ 2 ahead the bot replies with the almost-turn text at once (their one alert is used or was skipped at creation); CALLED / SKIPPED get their status; finished, cancelled or old tokens are refused. `/stop` unlinks every token of that chat. Group chats are ignored. With `NOTIFIER=telegram`, unlinked tokens get no alert. The token page shows "Get alerts on Telegram" while WAITING and the bot runs. Telegram's Bot API is free. | Free, no DLT paperwork, demo-able today; polling avoids tunnels and webhook secrets. |

## Taking a token

| Situation | Behaviour | Error code |
|---|---|---|
| Daily limit reached | Reject: "Today's tokens are full. Please visit tomorrow or call the clinic." Walk-ins by staff may exceed (panel shows a warning). | `QUEUE_FULL` 409 |
| Outside hours | Allowed from 60 min before a session starts until session end. After last session: reject with next opening time in `details.nextOpenAt`. | `OUTSIDE_HOURS` 409 |
| Doctor inactive / absent today | Hidden on `/c/:slug`. Absence = staff closes today's queue (status CLOSED) before opening. Existing tokens see "Doctor unavailable today, please contact the clinic." | `DOCTOR_UNAVAILABLE` 409 |
| Duplicate (D-03) | Return existing token, 200, `existing: true`. | — |
| > 3 active tokens on phone | Reject. | `PHONE_LIMIT` 409 |
| Queue PAUSED | Token still issued; page shows "Doctor on a short break". | — |
| Queue CLOSED | No new tokens; remaining WAITING → CANCELLED; patients see "Clinic closed for today." | `QUEUE_CLOSED` 409 |
| Lost link | "Find my token" on clinic page: phone → OTP → list active tokens (Phase 3). | — |

## Running the queue

| Situation | Behaviour |
|---|---|
| Call next, nobody WAITING | Current CALLED → DONE, `currentTokenNo` unchanged, response `nextToken: null`, panel says "No one waiting." |
| Call next while PAUSED | 409 `QUEUE_PAUSED`. Resume first. |
| Skip | Only the CALLED token can be skipped (no-show). → SKIPPED, `skippedAt`. Queue stays without a CALLED token until Call next. |
| Recall | SKIPPED → WAITING with `recalledAt` (D-02). |
| Done | Only on CALLED. Idempotent: DONE on DONE returns 200 no-op. |
| Double tap / two receptionists | Buttons disabled while in flight; server version check → 409 → client applies returned fresh state, shows toast "Queue was updated on another device". |
| Undo | Within 30 s, last staff action only (D-04). |
| Emergency | Priority walk-in (D-08). |
| Pause / Resume | Status toggles, events `QUEUE_PAUSED` / `QUEUE_RESUMED`. CALLED token stays CALLED. |
| Close day | Staff action: status CLOSED, apply D-11 cleanup now. |

## Wait times & notifications

| Situation | Behaviour |
|---|---|
| < 3 consultations done today | Use `doctor.avgConsultMinutes`. |
| Outlier consultation | Exclude durations > 3× median. |
| Rolling average | Up to the 10 latest DONE tokens today (`doneAt − startedAt`), never below 1 min. Shown as `avgConsultMinutes` (rounded) in every snapshot. |
| Doctor not started (no one called yet today, i.e. `currentTokenNo = 0`, before session start) | wait = minutes until session start + ahead × avg. |
| Display | Range, rounded to 5 min: "15–20 min". 0 ahead and CALLED → "It's your turn". 0 ahead → "You're next". |
| Notification fails | 3 retries (1 s, 5 s, 30 s). Log `NOTIFY_FAILED`. Patient page is the main signal. |
| Joined with ≤ 2 ahead | Mark `notifiedAt` at creation (no message). |
| Cancelled / skipped after notify | No more messages. |
| Recall / priority changes position | Trigger recalculates "≤ 2 ahead" after every change (D-31); `notifiedAt` prevents repeats. |

## Data & abuse

| Situation | Behaviour |
|---|---|
| Spam tokens | OTP (Phase 3) + rate limits (D-12). |
| Retention | Nightly (Phase 4 job): `patient_phone` → `'redacted'` for tokens older than 90 days. Counts unaffected. |
| Reception offline | Red "Offline" banner, buttons disabled, re-fetch on reconnect. F16 stretch: queued retries. |
| Server restart | Nothing in memory; clients reconnect + re-fetch. |

## Open questions for the pilot clinic

- [ ] Separate queue per doctor, or one shared queue? (Current: per doctor.)
- [ ] Recalled patients go next, or after 1–2 others? (Current: next. If "after N", add `recall_after` setting and order by a computed position.)
- [ ] SMS or WhatsApp? (Affects Phase 3 provider + DLT registration.)
- [ ] Priority for elderly / follow-ups? (Could reuse `isPriority` or add a `priorityReason`.)
- [ ] Do they want the doctor's name or room number on the TV?
- [ ] How many sessions per day (morning/evening)? Are tokens shared across sessions or reset?
