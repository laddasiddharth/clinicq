# ClinicQ

Real-time clinic queue and token system. Patients scan a QR code, take a token and watch their live position on their phone; reception runs the queue from a panel; a TV in the waiting room shows the current token.

The full README (screenshots, architecture, concurrency approach, pilot results) comes in Phase 5.8. Development setup and commands are in [CLAUDE.md](CLAUDE.md); deploying is in [docs/DEPLOY.md](docs/DEPLOY.md).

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

Reproduce (Chrome installed, both apps running in production mode, `npm -w backend run db:seed` done):

```
npx lighthouse@13.7.0 http://localhost:3000/c/demo-clinic --form-factor=mobile --chrome-flags="--headless=new" --view
```

For `/t/<tokenId>`, take any `WAITING` token id from today's seeded tokens.
