# Pilot runbook (Phase 5.7)

One clinic, seven days, real patients. The goal is numbers to show (patients served, estimate error, how many patients stepped out after an alert) and a list of what annoyed the receptionist. Log every evening in [PILOT_LOG.md](PILOT_LOG.md).

Production runs as in [DEPLOY.md](DEPLOY.md): Telegram alerts, no phone codes (D-41), the paid always-on Render instance (D-44), uptime monitor and Sentry on.

## Before Day 0 (at home)

- [ ] Production is up: `/health/db` green in the uptime monitor; the landing page loads; the demo clinic works.
- [ ] The Telegram bot answers `/start` from your own phone (open any token page → "Get alerts on Telegram").
- [ ] Register the clinic at `/register` with the **owner's** email (or yours, and add the owner as a second OWNER).
- [ ] Admin → **Doctors**: each doctor, with the average consultation minutes the doctor gives you (it drives the first estimates of each day). Daily limit only if they really have one.
- [ ] Admin → **Doctors → Hours**: the real sessions, morning and evening. Check today's weekday.
- [ ] Admin → **Staff**: one RECEPTIONIST account per person at the desk (not shared), and a DOCTOR account per doctor who wants the doctor view.
- [ ] Admin → **QR poster**: print 2–3 (entrance, reception desk, waiting-room wall). A4, colour not needed.
- [ ] Admin → **Desk card**: print one for the reception desk; write your phone number on the "Stuck? Call" line.
- [ ] Take a few paper token pads anyway (fallback).
- [ ] On your phone, take a token at the real clinic link and cancel it: the whole patient path works on mobile data.

## Day 0: install (about an hour, before the clinic opens)

**TV / display.** Any TV with a browser, an old Android phone on a stand, or a cheap tablet.

1. Open `https://<your-domain>/display/<slug>?lang=te` (or `hi`, or `en`). The language is remembered on that device for a year (D-47).
2. Full screen (F11, or "Add to home screen" on a phone). Turn off sleep / screen timeout.
3. Tap the screen once so the browser allows sound. Call next from the panel and check the TV announces it. Telugu or Hindi announcements need that language's voice on the device; without one it speaks English.
4. Sound on, volume up, cable charging.

**Reception computer.** Open `/panel`, log in with the receptionist's own account, bookmark it. If two people share the desk, both can be logged in on two devices: the version check stops them calling two patients at once.

**Doctor (optional).** `/doctor` on a tablet or the doctor's phone: one big Next button. Skip it if the doctor won't use it; reception can do everything.

**Training (15 minutes, with the desk card in hand).** Practise in the **demo clinic** (`/c/demo-clinic`, logins on the landing page), not the real one: Close day and Absent today can't be tried on a real queue without spoiling it, and the demo resets every night (D-49).

1. _(2 min)_ What the patient sees: scan the poster on your phone, take a token, show the live page.
2. _(3 min)_ **N** Call next (the one being seen is done automatically), **D** Done, **S** Skip, **Recall**, **U** Undo within 30 s. Let them press each one.
3. _(3 min)_ Walk-in without a phone, and a Priority walk-in (TV shows "E").
4. _(2 min)_ Pause for a break and Resume; Close day at the end; Absent today if a doctor doesn't come.
5. _(3 min)_ Pull the network cable or turn off Wi-Fi: red **Offline**; Call next still works and shows "not sent yet"; reconnect and watch it go. Then the case where it is **not** sent: read the list again.
6. _(2 min)_ Their questions. Show where the desk card is.

## Days 1–3: alongside paper

Paper stays the backup; ClinicQ is the queue.

- Every patient gets a ClinicQ number: scanning the poster, or added by reception as a walk-in (no smartphone, or in a hurry).
- Reception writes that number on a paper slip for patients who want one. If ClinicQ fails, carry on from the slips in number order and note the time in the log.
- Call patients by the panel, not the paper pile.
- Watch for a few minutes each hour: does anyone hold up their phone at the desk? Does anyone leave the room and come back?
- From Day 4, paper only on request.

## Every evening (15 minutes)

1. **Reports** (owner login) → today → **Download CSV**. Keep the files together, one per day.
2. Ask the receptionist: _"What was annoying today?"_ Write down their words, not your fix.
3. Pick **one** thing to fix tonight. Small, testable, deployed before the clinic opens. Everything else goes to a list.
4. Add a row to [PILOT_LOG.md](PILOT_LOG.md): date, patients served, issues, the fix.
5. Glance at Sentry and the uptime monitor for anything red during clinic hours.

Never deploy during clinic hours: a deploy restarts the backend, and every screen reconnects (nothing is lost, rule 9, but it shows "Reconnecting…").

## Day 7: numbers

| Number                             | Where it comes from                                                                                                                                                 |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Patients served                    | Reports, range = the 7 pilot days, **Patients seen**                                                                                                                |
| Average wait                       | Same page, **Average wait**                                                                                                                                         |
| Average estimate error             | Same page, **Estimate off by** (mean \|estimate when the token was taken − actual wait\|, D-37)                                                                     |
| No-show rate                       | Same page, **No-shows**                                                                                                                                             |
| % who left the room after an alert | Observed or asked (below)                                                                                                                                           |
| Lighthouse                         | `npx lighthouse@13.7.0 https://<your-domain>/c/<slug> --form-factor=mobile` and the same for one `/t/<tokenId>`; record in the README next to the localhost numbers |
| Doctor quote                       | Ask: _"Would you keep using it? What changed for you?"_ Write it down word for word, with permission to quote.                                                      |

**Leaving after an alert.** Over two or three busy hours, tally patients who got a Telegram alert (they show the message, or say so): how many were outside or away when it came and came back in time, versus stayed in the room. A simple paper tally at the desk is enough. Report it as "X of Y patients with alerts stepped out".

**Estimate error caveat.** Until three consultations are done each day, estimates use the doctor's configured average (DECISIONS, "Wait times & notifications"); if the error is high, compare that setting with Reports' **Average consultation** and correct it.

## When something breaks

| What                                 | Do                                                                                                |
| ------------------------------------ | ------------------------------------------------------------------------------------------------- |
| Panel red "Offline" for minutes      | Keep using Call next / Done / Skip (D-50); check the clinic's internet. If it lasts, paper slips. |
| Every screen "Reconnecting…" at once | Backend restarting or down: uptime monitor, Render logs.                                          |
| "…was not sent" notice               | Expected after a drop if the queue changed. Read the list, act again.                             |
| Patient's page doesn't update        | Pull down to refresh; it re-fetches. If many patients: check the TV too, then the backend.        |
| TV silent                            | Tap the screen once (browsers need a tap before sound), check volume.                             |
| Wrong doctor hours                   | Admin → Doctors → Hours; takes effect immediately.                                                |
| Receptionist locked out              | Owner: Admin → Staff → Reset password.                                                            |
