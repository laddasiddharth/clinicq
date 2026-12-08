# Architecture

## Ground rules

The code comments cite these as "rule N".

1. **All queue mutations go through REST, inside one DB transaction, then broadcast.** Sockets are server→client only; queue changes are never accepted over a socket.
2. **Serialize per queue with a row lock on `queue_days`** (`SELECT … FOR UPDATE`), not `SKIP LOCKED` on tokens, which lets two concurrent "call next" requests each grab a different token (D-01).
3. **Optimistic concurrency:** every staff queue action sends `expectedVersion`; after taking the lock the server compares it with `queue_days.version` and returns `409 STALE_STATE` with the fresh state on a mismatch. Every mutation increments `version`.
4. **Every state change writes an `events` row** with `fromStatus`/`toStatus` (for Undo and reports).
5. **Tenant isolation:** every staff query filters by `req.staff.clinicId`, through the helpers in `backend/src/middleware/scopeClinic.ts`. A `clinicId` from the request body is never trusted.
6. **"Today" is the clinic's local date** (`clinicToday(tz)`, `clinicNow(tz)` in `lib/time.ts`); the server runs in UTC.
7. **Public payloads never contain full phone numbers or other patients' names.** Phones are masked with `lib/mask.ts` (`98xxxxx123`); public socket rooms get counts and token numbers only.
8. **Every request body and query is validated with a Zod schema from `@clinicq/shared`**, and the frontend forms reuse the same schemas.
9. **No in-memory state that matters.** A server restart loses nothing; clients re-fetch on reconnect.
10. **OTPs are never stored in plain text** (hashes only), and OTPs and full phone numbers are never logged outside the console notifier in development.

## System diagram

```
 Patient phone          Receptionist laptop        Waiting-room TV
 (Next.js /t/:id)       (Next.js /panel)           (Next.js /display/:slug)
      │  REST (fetch)          │ REST + cookie            │
      │  socket (public room)  │ socket (staff room)      │ socket (public room)
      ▼                        ▼                          ▼
 ┌──────────────────────────────────────────────────────────────┐
 │  Next.js on Vercel  — rewrites /api/* → server (first-party  │
 │  cookies), SSR patient pages                                 │
 └──────────────────────────────────────────────────────────────┘
                          │
                          ▼
 ┌──────────────────────────────────────────────────────────────┐
 │  Express + Socket.IO on Render/Railway (TypeScript)          │
 │  routes → services → prisma.$transaction → broadcast()       │
 │  notifications/ (Notifier: console → MSG91/Telegram)         │
 └──────────────────────────────────────────────────────────────┘
          │                                  │ (optional, D-39)
          ▼                                  ▼
   Neon PostgreSQL (Prisma)         Upstash Redis — socket.io adapter,
                                    rate-limit store
```

## Request lifecycle for a queue action

```
POST /queues/:queueDayId/next  { expectedVersion }
 1. auth middleware → verify JWT, re-read staff row (active, password fingerprint) → req.staff {id, clinicId, role} (D-36)
 2. requireRole(OWNER, RECEPTIONIST, DOCTOR*)  (*doctor: own queue only)
 3. assertQueueDayInClinic(queueDayId, clinicId)
 4. prisma.$transaction(async tx => {
      SELECT * FROM queue_days WHERE id = $1 FOR UPDATE;      -- serialize
      if (version != expectedVersion) throw 409 STALE_STATE;
      if (status != 'OPEN') throw 409 QUEUE_PAUSED;
      UPDATE tokens SET status='DONE', done_at=now() WHERE queue_day_id=$1 AND status='CALLED';
      SELECT id, token_no FROM tokens WHERE queue_day_id=$1 AND status='WAITING'
        ORDER BY is_priority DESC, recalled_at ASC NULLS LAST, token_no ASC LIMIT 1;
      UPDATE tokens SET status='CALLED', called_at=now(), started_at=now() WHERE id=$next;
      UPDATE queue_days SET current_token_no=$no, version=version+1 WHERE id=$1;
      INSERT events (...)  -- DONE for previous, CALLED for next
    })
 5. after commit: broadcastQueue(queueDayId)  → computes snapshot, emits to both rooms
 6. after commit: notifications.checkAlmostTurn(queueDayId)  (Phase 3, fire-and-forget)
 7. respond 200 with staff snapshot (same shape as the staff socket payload)
```

Broadcast and notifications happen **after** commit — never inside the transaction.

## Token numbering

```
INSERT INTO queue_days (id, doctor_id, date, ...) VALUES (...)
  ON CONFLICT (doctor_id, date) DO NOTHING;           -- lazy daily queue (D-10)
UPDATE queue_days SET last_token_no = last_token_no + 1, version = version + 1
  WHERE doctor_id=$1 AND date=$2 RETURNING id, last_token_no, status;
-- check status/limit; if over limit throw (transaction rolls back the increment)
INSERT INTO tokens (...token_no = last_token_no...)
```

The `UPDATE … RETURNING` takes the row lock; the unique `(queue_day_id, token_no)` is the safety net.

## Wait estimate (`backend/src/lib/estimate.ts`, pure function, unit-tested)

```
input: peopleAhead, lastDurations[] (minutes, up to 10 most recent done today),
       defaultAvg, queueStatus, sessionStartsInMin
avg = lastDurations.length < 3 ? defaultAvg
    : mean(lastDurations.filter(d => d <= 3 * median(lastDurations)))
base = sessionStartsInMin>0 ? sessionStartsInMin : 0
low  = base + peopleAhead * avg * 0.85     → round down to 5
high = base + peopleAhead * avg * 1.15     → round up to 5 (min width 5)
paused → same numbers, flag `paused: true` (UI shows "Doctor on a short break")
```

"People ahead" for token T = WAITING tokens that would be called before T using the call-next ordering, + 1 if someone is currently CALLED.

## Real-time

| Room                        | Who joins                          | Payload                                                                 |
| --------------------------- | ---------------------------------- | ----------------------------------------------------------------------- |
| `queue:{queueDayId}`        | patients, TV                       | `queue:updated` `PublicQueueSnapshot` (no names/phones), `token:called` |
| `queue:{queueDayId}:staff`  | authenticated staff of that clinic | `queue:staff-updated` `StaffQueueSnapshot` (full list, masked phones)   |
| `clinic:{clinicId}:display` | TV                                 | lets one TV show all doctors of a clinic                                |

- Client emits only `join` / `leave` with a room key; the server validates (staff rooms need a staff identity from the handshake: a 60 s socket ticket, or the session cookie on same-site setups — D-21).
- On `connect` (incl. reconnect) client re-fetches via REST; socket events are hints, REST is truth.
- Snapshots carry `version`; clients ignore events with `version <` what they have.
- Several instances (D-39): with `REDIS_URL` set, `@socket.io/redis-adapter` shares rooms between them and rate limits share one Redis store. Without stickiness (Render) clients stay on WebSocket; only one instance polls Telegram (`TELEGRAM_POLLING`). `npm -w backend run scaleout` reproduces it locally.

## Auth

- Staff: `POST /auth/login` → JWT (12 h expiry — one clinic shift) in `httpOnly; Secure; SameSite=Lax` cookie via the Next.js rewrite proxy. Payload `{ sub, clinicId, role, doctorId?, pwv }`; `pwv` fingerprints the password hash, and `requireAuth` re-reads the staff row on every request, so deactivation, role changes and password resets apply at once (D-36).
- Patients: no account. The token's UUID in `/t/:tokenId` is the bearer capability. Cancel requires it. OTP (Phase 3) proves phone ownership at creation / for "Find my token".

## Notifications (Phase 3)

```ts
interface Notifier {
  readonly channel: 'console' | 'telegram' | 'msg91';
  // never throws: failures are { ok: false, error }
  send(
    to: string,
    message: string,
    kind?: 'ALMOST_TURN' | 'OTP',
  ): Promise<{ ok: boolean; providerId?: string; error?: string }>;
}
```

Implementations: `ConsoleNotifier` (dev default), `TelegramNotifier` (free), `Msg91Notifier` (DLT template). Selected by `NOTIFIER` env. Trigger after every committed queue change (`afterQueueChange`, D-31): find WAITING tokens with ≤ 2 ahead and `notified_at IS NULL` (skipped while PAUSED/CLOSED) → set `notified_at` in a conditional `UPDATE … WHERE notified_at IS NULL RETURNING` (claims it once) → send → on failure retry 3× after 1 s / 5 s / 30 s, re-checking the token each time (in-process `notifications/retry.ts`, job-shaped for QueueForge later; D-30). Tests swap the notifier with `setNotifier(spy)`.

Telegram (3.5, D-34): with `NOTIFIER=telegram` the backend long-polls the bot (`notifications/telegram.bot.ts`; one process only). The token page links to `t.me/<bot>?start=<tokenId>`; "/start <tokenId>" stores the chat id in `tokens.notify_channel/notify_address`, "/stop" clears it. Alerts go to that chat; tokens without a linked chat get none. OTP codes can't use Telegram (D-32).

## Day boundary (D-10, D-11)

- QueueDay created lazily on first token (or first staff open) for `clinicToday(tz)`.
- Cleanup: on the first request touching a doctor on a new date, close any older OPEN/PAUSED queue days (WAITING → CANCELLED, CALLED → DONE, status → CLOSED). Plus a `node-cron` sweep every 5 min that closes past days in each clinic's time zone, and nightly phone/OTP retention, each under an advisory lock (D-38, `backend/src/jobs/`).

## Deploy (Phase 5)

| Piece  | Where                               | Notes                                                                                                                                   |
| ------ | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| web    | Vercel                              | `NEXT_PUBLIC_SOCKET_URL` = server URL; rewrites `/api/:path*` → server; `proxy.ts` forwards the visitor's IP with `PROXY_SECRET` (D-43) |
| server | Render (web service, `render.yaml`) | websockets on, health check `/health`; uptime monitor on `/health/db` (D-42). Steps: [DEPLOY.md](DEPLOY.md)                             |
| db     | Neon (Singapore, `prod` branch)     | pooled + direct URLs; Free plan sleeps after 5 idle min, so nothing polls it every 5 min (D-38)                                         |
| redis  | Upstash                             | only with 2+ backend instances (D-39); not used in the pilot                                                                            |
| errors | Sentry                              | both apps, scrubbed, off without a DSN (D-45)                                                                                           |
| uptime | UptimeRobot / Better Stack          | `/health` every 5 min, `/health/db` every 30 min                                                                                        |
| CI     | GitHub Actions                      | lint, typecheck, test (Postgres service container)                                                                                      |
