# ClinicQ

Real-time clinic queue and token system. Patients scan a QR code, take a token and watch their live position on their phone; reception runs the queue from a panel; a TV in the waiting room shows the current token.

## End-to-end test

`npm run e2e` drives the whole path in Chrome: a patient takes a token with an OTP, a receptionist in a second browser calls them, and the patient's page shows "It's your turn" without a reload, then "done". It runs the built apps (`npm run build` first, `npm run dev` stopped) against `DATABASE_URL_TEST`, which it empties. CI runs it on every push (D-48).

The full README (screenshots, architecture, concurrency approach, pilot results) comes in Phase 5.8. Development setup and commands are in [CLAUDE.md](CLAUDE.md); deploying is in [docs/DEPLOY.md](docs/DEPLOY.md); running a pilot at a clinic is in [docs/PILOT.md](docs/PILOT.md).

## Performance

Target (Phase 5.2): Lighthouse 90+ on the two patient pages, mobile, Slow 4G.

**Baseline, 2026-12-08**: before any 5.2 work. Lighthouse 13.7.0, mobile form factor, production builds (`npm run build`, `next start` + `node dist/index.js`) on localhost against the seeded demo clinic.

| Page                              | Performance | Accessibility | Best practices | SEO | FCP   | LCP   | TBT    | CLS |
| --------------------------------- | ----------- | ------------- | -------------- | --- | ----- | ----- | ------ | --- |
| `/c/demo-clinic` (take a token)   | 99          | 100           | 100            | 100 | 0.8 s | 2.2 s | 40 ms  | 0   |
| `/t/<tokenId>` (my token)         | 100         | 100           | 100            | 100 | 0.8 s | 0.8 s | 70 ms  | 0   |
| `/c/demo-clinic`, real throttling | 97          |               |                |     | 1.4 s | 1.8 s | 170 ms | 0   |
| `/t/<tokenId>`, real throttling   | 97          |               |                |     | 1.5 s | 1.9 s | 180 ms | 0   |

- The first two rows are the median of 3 runs with Lighthouse's default simulated throttling (Slow 4G: 150 ms RTT, 1.6 Mbps, 4× CPU slowdown). `/c` LCP varied between 0.8 s and 2.3 s across runs; the LCP element is the same text in every run and the server answered in under 12 ms, so the spread is the simulator's estimate, not the page.
- The "real throttling" rows are one run each with `--throttling-method=devtools`, which actually slows the network and CPU instead of estimating.
- JavaScript transferred: `/c` 179 KB, `/t` 160 KB in 9 files each (compressed); total page weight 199 KB and 181 KB.
- **Localhost flatters the server**: there is no network hop to Render or Neon, and the database is awake. Re-measure against the deployed app during the pilot (Phase 5.7, day 7).

**After 5.2, 2026-12-08**: same setup, after the 5.2 tasks below.

| Page                              | Performance | Accessibility | Best practices | SEO | FCP   | LCP   | TBT    | CLS |
| --------------------------------- | ----------- | ------------- | -------------- | --- | ----- | ----- | ------ | --- |
| `/c/demo-clinic` (take a token)   | 99          | 100           | 100            | 100 | 0.8 s | 2.3 s | 30 ms  | 0   |
| `/t/<tokenId>` (my token)         | 99          | 100           | 100            | 100 | 0.8 s | 2.1 s | 60 ms  | 0   |
| `/c/demo-clinic`, real throttling | 97          |               |                |     | 1.4 s | 1.8 s | 170 ms | 0   |
| `/t/<tokenId>`, real throttling   | 97          |               |                |     | 1.5 s | 1.9 s | 160 ms | 0   |

The pages were already well under budget, so 5.2 changed little that localhost can show. LCP moved between 0.8 s and 2.3 s from run to run, as in the baseline; it's the simulator. What 5.2 did:

- **Fonts and images**: system font stack only, no web fonts, no images. The default Next.js `favicon.ico` became a 279-byte `icon.svg`. ESLint fails on `next/font`, `next/image` and `<img>`.
- **Socket client**: `socket.io-client` loads through a dynamic `import()` once the page has rendered (12.6 KB gz chunk, in no route's first load).
- **Clinic page cache**: `GET /public/clinics/:slug` is cached 30 s per backend process and dropped when one of the clinic's queues changes (D-46), so a QR rush shares one set of DB queries.

### Bundle (gzipped JS on first load, Turbopack build)

| Route                   | First load | Page's own (beyond the 135.6 KB every route shares)  |
| ----------------------- | ---------- | ---------------------------------------------------- |
| `/t/[tokenId]`          | 143.2 KB   | 7.6 KB                                               |
| `/c/[slug]`             | 175.3 KB   | 39.7 KB: 32.6 KB of it is zod, for the form (rule 8) |
| `/display/[clinicSlug]` | 139.7 KB   | 4.1 KB                                               |

**After 5.3 (languages, D-47)**: next-intl and the messages add about 4–5 KB gz per patient route, with ICU messages precompiled at build time (without precompiling it was ~13 KB): `/t` 147.5 KB, `/c` 180.1 KB, `/display` 143.7 KB first load. Lighthouse in Telugu, median of 3: `/c` 100 (TBT 60 ms), `/t` 97 (TBT 130 ms, LCP 2.3 s); accessibility, best practices and SEO 100 on both.

Explore it with `npm -w frontend run analyze` (Next.js's Turbopack analyzer; `@next/bundle-analyzer` only works with webpack builds). `-- --output` writes the results, including `route-bundle-stats.json`, to `frontend/.next/diagnostics/` instead of opening the viewer.

Reproduce (Chrome installed, both apps running in production mode, `npm -w backend run db:seed` done):

```
npx lighthouse@13.7.0 http://localhost:3000/c/demo-clinic --form-factor=mobile --chrome-flags="--headless=new" --view
```

For `/t/<tokenId>`, take any `WAITING` token id from today's seeded tokens.
