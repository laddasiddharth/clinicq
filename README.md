# ClinicQ

**A real-time queue and token system for small clinics.** Patients scan a QR code at the door, take a token on their own phone and watch their place in line update live. Reception runs the queue from a laptop. A TV in the waiting room shows the current token and chimes when the next patient is called.

Nobody installs an app and patients don't need accounts. One codebase serves any number of clinics.

## Live demo

**[clinicq-nu.vercel.app](https://clinicq-nu.vercel.app)**: try it with three browser tabs (or a phone and a laptop) side by side.

| Try                       | Link                                                                      | Login                              |
| ------------------------- | ------------------------------------------------------------------------- | ---------------------------------- |
| Take a token (patient)    | [/c/demo-clinic](https://clinicq-nu.vercel.app/c/demo-clinic)             | none                               |
| Run the queue (reception) | [/login](https://clinicq-nu.vercel.app/login) → Reception panel           | `reception@demo.test` / `demo1234` |
| Waiting-room TV           | [/display/demo-clinic](https://clinicq-nu.vercel.app/display/demo-clinic) | none                               |

Take a token, press **Call next** on the panel, and watch the token page and the TV change within a second. Other logins: `dr.rao@demo.test` (doctor view) and `owner@demo.test` (admin and reports), same password. The demo clinic resets every night at 02:30 IST and its accounts can't be changed. The backend runs on Render's free plan, so the first request after 15 idle minutes can take about a minute while it wakes up.

| Patient's phone                                                                                        | Reception panel                                                                                  | Waiting-room TV                                                                                   |
| ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| ![A patient's token page showing their number and place in line](frontend/public/landing/patient.webp) | ![The reception panel with the queue and its action buttons](frontend/public/landing/panel.webp) | ![The TV display showing the current token for each doctor](frontend/public/landing/display.webp) |

The screenshots come from the built-in demo clinic (`npm -w e2e run screenshots`).

---

## Contents

- [Live demo](#live-demo)
- [Why](#why)
- [What it does](#what-it-does)
- [Architecture](#architecture)
- [The concurrency problem (and how it's solved)](#the-concurrency-problem-and-how-its-solved)
- [Real-time updates](#real-time-updates)
- [Privacy and security](#privacy-and-security)
- [Tech stack](#tech-stack)
- [Repository layout](#repository-layout)
- [Running it locally](#running-it-locally)
- [Testing](#testing)
- [Deploying](#deploying)
- [Pilot results](#pilot-results)
- [Performance](#performance)
- [Documentation](#documentation)

---

## Why

In most small clinics, the queue is a paper register at the desk and a crowded waiting room. Patients can't tell how long they'll wait, so they don't dare leave. They keep asking the receptionist "how many before me?", and a patient who steps out for ten minutes can miss their turn.

ClinicQ fixes this with what the clinic already has: patients' phones, one laptop at the desk and, if there is one, a TV.

- **Patients** take a token from a QR poster, then see their number, how many people are ahead and an estimated wait. The page updates by itself. They get a Telegram message when only two people are ahead of them, so they can wait outside and come back in time.
- **Reception** works from one screen with buttons for Call next, Skip, Recall, Done, Pause and Undo, plus keyboard shortcuts. Walk-ins and emergencies get a token without a phone.
- **The doctor** can call the next patient from a tablet in the consultation room.
- **The owner** sets up doctors, hours and staff accounts, and sees reports: patients per day, wait times, consultation times and no-shows.

Two things make it hard: it must **never call two patients at once**, even when two people press Call next in the same instant, and it must stay **live on cheap phones on a slow network**.

## What it does

| #   | Feature                                                                    | Where                         |
| --- | -------------------------------------------------------------------------- | ----------------------------- |
| F1  | Clinic signup and setup: doctors, weekly hours, staff accounts             | `/register`, `/admin`         |
| F2  | A separate queue per doctor per day, numbered from 1                       | backend                       |
| F3  | Take a token from a QR code (name and phone)                               | `/c/[slug]`                   |
| F4  | Walk-ins at the desk, including priority (emergency) tokens                | `/panel`                      |
| F5  | Live token page: place in line, people ahead, estimated wait               | `/t/[tokenId]`                |
| F6  | Call next, Skip, Recall, Done, Pause and Undo (30 s window)                | `/panel`, `/doctor`           |
| F7  | Waiting-room TV with a chime and a spoken announcement                     | `/display/[clinicSlug]`       |
| F8  | Wait estimate from today's real consultation times                         | `backend/src/lib/estimate.ts` |
| F9  | "Almost your turn" alert when ≤ 2 people are ahead (Telegram)              | backend notifications         |
| F10 | Patient can cancel their own token                                         | `/t/[tokenId]`                |
| F11 | Phone verification by OTP (built and tested; off in the pilot, D-41)       | `/c/[slug]`                   |
| F12 | Book for later today or tomorrow                                           | `/c/[slug]`                   |
| F13 | Owner reports with CSV export                                              | `/reports`                    |
| F14 | Multi-tenant: many clinics, strict isolation between them                  | everywhere                    |
| F15 | Telugu and Hindi on the patient pages and TV                               | next-intl                     |
| F16 | Offline-tolerant panel: Call next, Done and Skip queue up and replay later | `/panel`, `/doctor`           |

Other details:

- **Same-phone rules (D-03):** the same phone, doctor and name gets the existing token back, not a duplicate. A family can hold up to 3 active tokens per phone per day.
- **Recall (D-02):** a skipped patient who comes back goes in next, without ever having two CALLED tokens.
- **End of day:** queues of past days close themselves; leftover WAITING tokens are cancelled (D-11, D-38).
- **Data retention:** phone numbers older than 90 days are redacted every night (D-38).
- **"Now serving"** on the patient's page and the TV is the patient with the doctor right now; between patients both show "—". After a doctor's last session the TV says "Closed for today".
- **Big actions ask first:** Close day, Absent today and deactivating a doctor or a staff account open a confirmation inside the page (keyboard shortcuts pause while it is open), so they also work in browsers that block pop-ups.
- **Full days show up front (D-52):** when a doctor's tokens for today are used up, the patient page says so before the form and offers only tomorrow, if it has numbers left. Doctors who can't be booked right now stay listed under "Other doctors" with the reason and when they're next in.
- **Honest wait estimates (D-52):** very short visits (a rushed run of Call next taps) don't count, and the average never drops below half of the doctor's usual consultation time, so a patient is never told "under 5 min" by mistake.
- **The public demo sends no SMS (D-52):** its seeded phone numbers look real, so phone alerts are skipped there. Telegram alerts that a visitor links themself still arrive.
- **Each role lands on its own screen (D-51):** doctors go to the doctor view, reception and owners to the panel, with links between the screens they may use. Only failed logins count toward the login limit.

## Architecture

```mermaid
flowchart TB
    subgraph Clients
        P["Patient phone<br/>/c/[slug], /t/[tokenId]"]
        R["Reception laptop<br/>/panel"]
        D["Doctor tablet<br/>/doctor"]
        TV["Waiting-room TV<br/>/display/[clinicSlug]"]
    end

    subgraph Vercel
        N["Next.js 16 (App Router)<br/>server-rendered patient pages<br/>rewrites /api/* to the backend"]
    end

    subgraph Render
        API["Express 5 REST API<br/>routes → services → one DB transaction"]
        IO["Socket.IO<br/>server → client only"]
        JOBS["Jobs (node-cron)<br/>close stale queues, retention, demo reset"]
        BOT["Telegram bot<br/>'almost your turn' alerts"]
    end

    DB[("PostgreSQL on Neon<br/>Prisma 6")]
    REDIS[("Redis (optional)<br/>only for 2+ backend instances")]

    P & R & D & TV -- "HTTPS: pages + /api" --> N
    N -- "/api/* rewrite (first-party cookies)" --> API
    P & R & D & TV -. "WebSocket: live snapshots" .-> IO
    API --> DB
    JOBS --> DB
    API -- "after commit: broadcast" --> IO
    API -- "after commit: notify" --> BOT
    IO -.-> REDIS
```

**How one queue action flows:**

1. The browser sends a REST request, e.g. `POST /queues/:id/next { expectedVersion }`, through the Next.js `/api` rewrite so the session cookie stays first-party (D-13).
2. Middleware checks the JWT, re-reads the staff row (a deactivated account stops working at once), checks the role and scopes the queue to the staff member's clinic.
3. The service does all the work inside **one database transaction** (see the next section) and writes an `events` row for every status change.
4. **After commit**, the backend broadcasts a fresh snapshot to the queue's socket rooms and checks who should get an "almost your turn" message. Neither runs inside the transaction, and neither can fail the request.
5. The response carries the same staff snapshot, so the device that pressed the button updates at once, without waiting for the socket.

**Ground rules the code follows** (the full list of ten is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#ground-rules)):

- Every queue change goes through REST, inside one transaction, then a broadcast. Sockets only carry server → client updates.
- There is no in-memory state that matters: a server restart loses nothing, and clients re-fetch over REST when they reconnect.
- "Today" means the clinic's local date (`clinicToday(tz)`); the server runs in UTC.
- Every request body and query is checked by a Zod schema from `@clinicq/shared`, and the frontend forms use the same schemas.

More detail, including the ground rules, token numbering, the wait-estimate formula and the day boundary, is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## The concurrency problem (and how it's solved)

This is the most interesting part of the system.

**The problem.** A receptionist double-taps Call next on a slow connection. Or the receptionist and the doctor both press it in the same second. The system must call **exactly one** patient: not two, and not skip someone.

**The obvious answer is wrong.** The original spec said to pick the next token with `SELECT … FROM tokens … FOR UPDATE SKIP LOCKED`. That is the right tool for a job queue, where many workers should each take a _different_ job. Here it is exactly the bug: request A locks token #5, request B **skips** the locked row and takes token #6, and two patients are called at once (D-01).

**What ClinicQ does instead: a row lock on the queue plus a version number.**

```sql
BEGIN;
SELECT * FROM queue_days WHERE id = $1 FOR UPDATE;       -- 1. serialize every action on this queue
-- 2. if queue_days.version <> expectedVersion → ROLLBACK, 409 STALE_STATE (+ fresh snapshot)
UPDATE tokens SET status = 'DONE', done_at = now()
 WHERE queue_day_id = $1 AND status = 'CALLED';         -- 3. finish the current patient
SELECT id FROM tokens WHERE queue_day_id = $1 AND status = 'WAITING'
 ORDER BY is_priority DESC, recalled_at ASC NULLS LAST, token_no ASC
 LIMIT 1;                                               -- 4. pick the next one
UPDATE tokens SET status = 'CALLED', called_at = now() WHERE id = $next;
UPDATE queue_days SET current_token_no = $no, version = version + 1 WHERE id = $1;
INSERT INTO events (...);                               -- 5. from/to status, for Undo and reports
COMMIT;
```

```mermaid
sequenceDiagram
    participant A as Reception (version 7)
    participant B as Doctor (version 7)
    participant DB as Postgres
    A->>DB: BEGIN, then SELECT queue_days … FOR UPDATE
    B->>DB: BEGIN, then SELECT queue_days … FOR UPDATE
    Note over B,DB: B waits for A's lock
    A->>DB: version 7 = 7 ✓, call token 5, version → 8, COMMIT
    DB-->>B: lock granted, reads version 8
    B->>DB: 8 ≠ 7 → ROLLBACK
    DB-->>B: 409 STALE_STATE + fresh snapshot
    Note over A,B: Exactly one patient called. B's screen now shows token 5 in the room.
```

Two separate mechanisms each do one job:

- **The row lock** (`FOR UPDATE` on `queue_days`) makes actions on one queue run one at a time. Different doctors' queues never block each other.
- **The version check** (`expectedVersion`, rule 3) turns "the queue changed since you looked at it" into a clean `409 STALE_STATE`. The request carries the version the user was looking at when they pressed the button. The losing request doesn't run against a state its user never saw; it gets the fresh snapshot back, and the screen updates. Every mutation bumps `version`.

**Why both?** The lock alone would make B wait and then _also_ call a patient, calling #6 right after #5 even though nobody meant to press twice. The version check alone has a race between reading and writing the version. Together, the actions run one at a time _and_ every action means what its user saw.

**Related choices that fall out of this:**

- **Idempotent repeats (D-16):** pressing Done on a token that is already DONE returns `200` with the current state and doesn't bump the version, so a retried request is harmless.
- **Undo (D-04, D-17):** every event stores `fromStatus`, `toStatus` and the previous queue state. Undo reverses the last staff action if it is under 30 s old and nothing has happened since.
- **Token numbering:** `UPDATE queue_days SET last_token_no = last_token_no + 1 … RETURNING` takes the same row lock, and a unique `(queue_day_id, token_no)` index is the safety net.
- **Offline replay (D-50):** an action queued while the panel was offline is replayed with the `expectedVersion` it was decided on. If someone else changed the queue in the meantime, the replay gets a `409` and nobody is called by surprise; the receptionist sees what happened and decides again.

**It's tested against a real Postgres.** [queues.test.ts](backend/src/modules/queues/queues.test.ts) fires **20 parallel Call next requests** with the same version and asserts that exactly 1 returns 200, the other 19 return `409 STALE_STATE`, exactly one token is CALLED and exactly one `CALLED` event exists. A second test runs the same race at the service level, without HTTP in between, so the 20 transactions really overlap. With `FOR UPDATE` removed, about 17 of the 20 "succeed".

## Real-time updates

Each queue has **two Socket.IO rooms** (D-05), because patients' browsers must never receive other patients' names:

| Room                        | Who joins                      | What it gets                                               |
| --------------------------- | ------------------------------ | ---------------------------------------------------------- |
| `queue:{queueDayId}`        | patients, TV                   | public snapshot: token numbers and counts only, no names   |
| `queue:{queueDayId}:staff`  | signed-in staff of that clinic | staff snapshot: the full list with names and masked phones |
| `clinic:{clinicId}:display` | TV                             | lets one TV show every doctor of the clinic                |

- **Sockets are hints; REST is the truth.** On every connect and reconnect, the client re-fetches over REST. Snapshots carry the queue `version`, and clients drop any that are older than what they already have, so out-of-order broadcasts are harmless (D-20).
- **Staff sockets use a 60-second ticket** from `GET /auth/socket-ticket`, because the session cookie never reaches the socket server across the Vercel and Render domains (D-21).
- **Connection banner (D-22):** a yellow "Reconnecting…" when the socket drops, and a red "Offline" after 10 s or when the browser reports no network.
- **Offline panel (D-50):** while Offline, Call next, Done and Skip still work. Each one is saved in an IndexedDB outbox, the panel shows the predicted queue with the unsent actions marked, and they are replayed in order once the connection is back. Outbox actions expire after 15 minutes.
- **Scale-out (D-39):** with `REDIS_URL` set, several backend instances share rooms and rate limits through Redis. The pilot runs one instance and no Redis. `npm -w backend run scaleout` runs two instances behind a round-robin proxy: a phone listening on one instance sees Call next pressed on the other, and the login limit counts tries across both.
- **The TV** plays a two-tone chime made with the Web Audio API (no audio file), then speaks "Token 12, Dr. Rao" (D-27).

## Privacy and security

- **Clinic isolation:** every staff query filters by the signed-in staff member's clinic, through the helpers in [scopeClinic.ts](backend/src/middleware/scopeClinic.ts). A `clinicId` in a request body is never trusted. Ids from another clinic answer `404`, not `403`, so they can't be probed (D-15), and isolation tests prove it.
- **No full phone numbers in public payloads:** they are masked (`98xxxxx123`), and public rooms carry counts and token numbers only.
- **Patients have no accounts:** the token's random UUID in `/t/[tokenId]` is the credential for viewing and cancelling it (D-09). "Find my token" always needs a verified phone (D-33). Token and staff pages are sent with `X-Robots-Tag: noindex` and listed in `robots.txt`, so a posted link doesn't end up in search results.
- **OTPs** are stored only as hashes and never logged. Rate limits cover token creation, OTP sends and signup (D-12, D-35).
- **Staff sessions:** a JWT in an `httpOnly` cookie, valid for 12 hours (one shift). The backend re-reads the staff row on every request, so a password reset or a deactivated account takes effect at once (D-36).
- **Browser headers:** both apps send `nosniff`, a strict referrer policy and a no-framing rule (`X-Frame-Options: DENY` on the frontend, Helmet's CSP on the backend), so the staff panel can't be embedded in another site.
- **Behind the `/api` rewrite:** the real visitor IP is only trusted when Vercel's proxy sends it with a shared secret (D-43).
- **Error tracking (Sentry)** reports errors only, and phone numbers, token ids and JWTs are scrubbed before anything leaves (D-45).

## Tech stack

| Layer     | Choice                                                                    |
| --------- | ------------------------------------------------------------------------- |
| Frontend  | Next.js 16.5 (App Router, `cacheComponents`), React 19, Tailwind CSS 4    |
| Languages | next-intl with messages precompiled at build time: English, Telugu, Hindi |
| Backend   | Node 22+, Express 5, Socket.IO 4, TypeScript (strict)                     |
| Database  | PostgreSQL (Neon in production), Prisma 6                                 |
| Shared    | `@clinicq/shared`: Zod 4 schemas, enums, socket event types, pure utils   |
| Messaging | Telegram bot (long polling); console notifier in development              |
| Tests     | Vitest + Supertest against a real Postgres; Playwright end to end         |
| Hosting   | Vercel (frontend), Render (backend), Neon (database), Sentry (errors)     |
| CI        | GitHub Actions: lint, typecheck, unit and DB tests, e2e                   |

No UI component library: Tailwind only. The patient pages use the system font stack and no images, so the first load stays small on slow phones.

## Repository layout

An npm workspaces monorepo:

```
clinicq/
├── packages/shared/     # @clinicq/shared: Zod schemas, enums, socket event types, utils
├── backend/             # Express + Socket.IO + Prisma
│   ├── prisma/          # schema.prisma, migrations, seed.ts
│   └── src/
│       ├── modules/     # auth, clinics, doctors, staff, queues, tokens, otp, reports, public
│       ├── middleware/  # auth, requireRole, scopeClinic, rateLimit, demoLock, error
│       ├── realtime/    # Socket.IO server, rooms, broadcast
│       ├── notifications/  # Notifier interface: console, telegram, test outbox; triggers
│       ├── jobs/        # stale-queue sweep, retention, demo reset (advisory locks)
│       ├── demo/        # the public demo clinic
│       └── lib/         # clinic time zone, wait estimate, masking, errors
├── frontend/            # Next.js
│   ├── messages/        # en.json, te.json, hi.json
│   └── src/app/
│       ├── (public)/c/[slug]/      # take a token
│       ├── (public)/t/[tokenId]/   # my token (live)
│       ├── display/[clinicSlug]/   # waiting-room TV
│       ├── (staff)/panel/          # reception
│       ├── (staff)/doctor/         # doctor's tablet
│       ├── (staff)/admin/          # setup, QR poster, desk card
│       └── (staff)/reports/        # owner reports
├── e2e/                 # Playwright test and landing screenshots
├── docs/                # architecture, API, decisions, deploy, pilot
└── render.yaml          # Render blueprint for the backend
```

## Running it locally

**You need:** Node 22 or newer (npm 11), PostgreSQL (a local install, `docker compose up -d` using [docker-compose.yml](docker-compose.yml), or a free Neon project) and, for the end-to-end test, Google Chrome.

**1. Install**

```
npm install
```

npm 11 runs install scripts only for packages approved in the root `package.json` (Prisma and esbuild), which is enough.

**2. Configure**

```
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env.local
```

In `backend/.env`, set at least:

- `DATABASE_URL` and `DIRECT_URL`: your development database. With Neon, use the pooled URL for the first and the direct URL for the second.
- `DATABASE_URL_TEST`: a **separate** database for tests. It is emptied before every DB test; leave it blank to skip those tests.
- `JWT_SECRET`: 32 or more random characters, e.g. `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
- `SEED_PASSWORD`: the password the seed gives the staff accounts.

Every other variable has a comment in [backend/.env.example](backend/.env.example). The frontend defaults work as they are for local development.

**3. Create and seed the database**

```
npm -w backend run db:migrate
npm -w backend run db:test:migrate
npm -w backend run db:seed
```

The seed creates the demo clinic (`demo-clinic`), with doctors, hours and some of today's tokens, and three staff logins: `owner@demo.test`, `reception@demo.test` and `dr.rao@demo.test`, all with your `SEED_PASSWORD`. `npm -w backend run db:seed:demo` builds the _public_ demo instead: password `demo1234`, with account changes locked (D-49).

**4. Run**

```
npm run dev
```

This starts the backend on <http://localhost:4000> and the frontend on <http://localhost:3000>. Then try:

| URL                                         | What                                                  |
| ------------------------------------------- | ----------------------------------------------------- |
| <http://localhost:3000>                     | landing page                                          |
| <http://localhost:3000/c/demo-clinic>       | take a token, as a patient                            |
| <http://localhost:3000/login>               | staff login → `/panel`, `/doctor`, `/admin`           |
| <http://localhost:3000/display/demo-clinic> | waiting-room TV (with sound if the browser allows it) |

Open the patient page on your phone, the panel on your laptop and the TV page in a third window, then press Call next: all three update within a second. In development, OTP codes and notifications are printed in the backend console (`NOTIFIER=console`).

**Other commands**

```
npm run lint && npm run typecheck && npm test   # what CI runs, before e2e
npm run build                                   # backend → backend/dist, frontend → .next
npm -w backend test -- queues                   # one module's tests
npm -w backend run db:studio                    # browse the database
npm -w frontend run analyze                     # bundle analyzer
npm run format                                  # Prettier
```

## Testing

| Suite      | What it covers                                                                                                                                                  |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `shared`   | Zod schemas, phone normalization, pure utilities                                                                                                                |
| `backend`  | every route and service against a real Postgres: queue actions, concurrency, undo, tenant isolation, OTP, notifications and retries, jobs, reports, rate limits |
| `frontend` | outbox prediction and replay, formatting, translations (every key and placeholder present in `en`, `te` and `hi`)                                               |
| `e2e`      | the whole path in Chrome, below                                                                                                                                 |

At the time of writing that is 36 shared, 309 backend and 442 frontend tests, plus the end-to-end test. 4 of the backend tests are the Redis scale-out ones; they are skipped unless `REDIS_URL_TEST` is set (for example `docker run -d -p 6380:6379 redis:7-alpine` and `REDIS_URL_TEST=redis://localhost:6380`).

- Backend tests use Vitest and Supertest over real HTTP against `DATABASE_URL_TEST`; `beforeEach` truncates the tables. Concurrency tests fire real parallel requests with `Promise.all`.
- DB tests are skipped when `DATABASE_URL_TEST` is empty; CI always runs them with a Postgres service container.

### End-to-end test

`npm run e2e` drives the whole path in Chrome: a patient takes a token with an OTP, a receptionist in a second browser calls them, and the patient's page shows "It's your turn" without a reload, then "done". It runs the built apps (`npm run build` first, `npm run dev` stopped) against `DATABASE_URL_TEST`, which it empties. OTP codes are read from a test-only outbox that the backend serves only when `NODE_ENV=test` (D-48). CI runs it on every push.

## Deploying

The frontend and backend deploy independently:

- **Backend → Render** with [render.yaml](render.yaml). Build `npm ci && npm -w backend run build`, start `npm -w backend run db:deploy && npm -w backend start` (migrations first). Health checks are `/health` (process) and `/health/db` (database) (D-42).
- **Frontend → Vercel**, root directory `frontend`. Set `API_ORIGIN`, `NEXT_PUBLIC_SOCKET_URL` and `NEXT_PUBLIC_WEB_URL`.
- **Database → Neon**: the pooled URL for the app, the direct URL for migrations.

The step-by-step guide, including the things that break deploys, is [docs/DEPLOY.md](docs/DEPLOY.md). It starts on Render's free plan, which sleeps after 15 idle minutes and takes about a minute to wake. Before real patients use it, move to the always-on Starter plan (D-44).

**The public demo:** with `DEMO_RESET=true`, the backend builds the demo clinic at boot and rebuilds it every night at 02:30 IST. Anyone can try the reception panel with the demo logins, but account and clinic settings can't be changed (`403 DEMO_LOCKED`).

## Pilot results

> **Pending.** The pilot at a real clinic has not run yet, so there are no real numbers here. This section will be filled in from the pilot log, not estimated.

How the pilot runs, what gets measured each day and what counts as success are in [docs/PILOT.md](docs/PILOT.md). The daily numbers go in [docs/PILOT_LOG.md](docs/PILOT_LOG.md). After at least a week of real use, this section will hold the numbers from the runbook's "Day 7" table:

| Number                                    | Result  |
| ----------------------------------------- | ------- |
| Patients served (7 days)                  | pending |
| Average wait                              | pending |
| Average estimate error                    | pending |
| No-show rate                              | pending |
| Patients who left the room after an alert | pending |
| Lighthouse on the deployed app            | pending |
| What the doctor said                      | pending |

It will also list what annoyed the receptionist, and the fixes shipped during the week.

## Performance

Target: Lighthouse 90+ on the two patient pages, mobile, Slow 4G.

**Baseline, 2026-12-08**: before the performance pass. Lighthouse 13.7.0, mobile form factor, production builds (`npm run build`, `next start` + `node dist/index.js`) on localhost against the seeded demo clinic.

| Page                              | Performance | Accessibility | Best practices | SEO | FCP   | LCP   | TBT    | CLS |
| --------------------------------- | ----------- | ------------- | -------------- | --- | ----- | ----- | ------ | --- |
| `/c/demo-clinic` (take a token)   | 99          | 100           | 100            | 100 | 0.8 s | 2.2 s | 40 ms  | 0   |
| `/t/<tokenId>` (my token)         | 100         | 100           | 100            | 100 | 0.8 s | 0.8 s | 70 ms  | 0   |
| `/c/demo-clinic`, real throttling | 97          |               |                |     | 1.4 s | 1.8 s | 170 ms | 0   |
| `/t/<tokenId>`, real throttling   | 97          |               |                |     | 1.5 s | 1.9 s | 180 ms | 0   |

- The first two rows are the median of 3 runs with Lighthouse's default simulated throttling (Slow 4G: 150 ms RTT, 1.6 Mbps, 4× CPU slowdown). `/c` LCP varied between 0.8 s and 2.3 s across runs; the LCP element is the same text in every run and the server answered in under 12 ms, so the spread is the simulator's estimate, not the page.
- The "real throttling" rows are one run each with `--throttling-method=devtools`, which actually slows the network and CPU instead of estimating.
- JavaScript transferred: `/c` 179 KB, `/t` 160 KB in 9 files each (compressed); total page weight 199 KB and 181 KB.
- **Localhost flatters the server**: there is no network hop to Render or Neon, and the database is awake. Re-measure against the deployed app on day 7 of the pilot.

**After the performance pass, 2026-12-08**: same setup, after the changes listed below.

| Page                              | Performance | Accessibility | Best practices | SEO | FCP   | LCP   | TBT    | CLS |
| --------------------------------- | ----------- | ------------- | -------------- | --- | ----- | ----- | ------ | --- |
| `/c/demo-clinic` (take a token)   | 99          | 100           | 100            | 100 | 0.8 s | 2.3 s | 30 ms  | 0   |
| `/t/<tokenId>` (my token)         | 99          | 100           | 100            | 100 | 0.8 s | 2.1 s | 60 ms  | 0   |
| `/c/demo-clinic`, real throttling | 97          |               |                |     | 1.4 s | 1.8 s | 170 ms | 0   |
| `/t/<tokenId>`, real throttling   | 97          |               |                |     | 1.5 s | 1.9 s | 160 ms | 0   |

The pages were already well under budget, so the performance pass changed little that localhost can show. LCP moved between 0.8 s and 2.3 s from run to run, as in the baseline; it's the simulator. What the pass changed:

- **Fonts and images**: system font stack only, no web fonts, no images. The default Next.js `favicon.ico` became a 279-byte `icon.svg`. ESLint fails on `next/font`, `next/image` and `<img>`.
- **Socket client**: `socket.io-client` loads through a dynamic `import()` once the page has rendered (12.6 KB gz chunk, in no route's first load).
- **Clinic page cache**: `GET /public/clinics/:slug` is cached 30 s per backend process and dropped when one of the clinic's queues changes (D-46), so a QR rush shares one set of DB queries.

### Bundle (gzipped JS on first load, Turbopack build)

| Route                   | First load | Page's own (beyond the 135.6 KB every route shares)  |
| ----------------------- | ---------- | ---------------------------------------------------- |
| `/t/[tokenId]`          | 143.2 KB   | 7.6 KB                                               |
| `/c/[slug]`             | 175.3 KB   | 39.7 KB: 32.6 KB of it is zod, for the form (rule 8) |
| `/display/[clinicSlug]` | 139.7 KB   | 4.1 KB                                               |

**After adding languages (D-47)**: next-intl and the messages add about 4–5 KB gz per patient route, with ICU messages precompiled at build time (without precompiling it was ~13 KB): `/t` 147.5 KB, `/c` 180.1 KB, `/display` 143.7 KB first load. Lighthouse in Telugu, median of 3: `/c` 100 (TBT 60 ms), `/t` 97 (TBT 130 ms, LCP 2.3 s); accessibility, best practices and SEO 100 on both.

Explore it with `npm -w frontend run analyze` (Next.js's Turbopack analyzer; `@next/bundle-analyzer` only works with webpack builds). `-- --output` writes the results, including `route-bundle-stats.json`, to `frontend/.next/diagnostics/` instead of opening the viewer.

Reproduce (Chrome installed, both apps running in production mode, `npm -w backend run db:seed` done):

```
npx lighthouse@13.7.0 http://localhost:3000/c/demo-clinic --form-factor=mobile --chrome-flags="--headless=new" --view
```

For `/t/<tokenId>`, take any `WAITING` token id from today's seeded tokens.

## Documentation

| File                                         | What's in it                                                          |
| -------------------------------------------- | --------------------------------------------------------------------- |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | ground rules, system diagram, request lifecycle, numbering, real-time |
| [docs/DECISIONS.md](docs/DECISIONS.md)       | D-01 to D-52: every behaviour decision and why                        |
| [docs/API.md](docs/API.md)                   | REST endpoints, socket events, error codes                            |
| [docs/DEPLOY.md](docs/DEPLOY.md)             | Neon, Render, Vercel, monitoring                                      |
| [docs/PILOT.md](docs/PILOT.md)               | pilot runbook                                                         |
| [docs/PILOT_LOG.md](docs/PILOT_LOG.md)       | daily pilot log                                                       |
