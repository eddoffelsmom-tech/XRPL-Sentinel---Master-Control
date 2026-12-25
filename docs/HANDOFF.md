# XRPL Sentinel — Gate 3 Safe Handoff

## Branch and workspace

Continue on `pass/xrpl-integration-20261222`. `main` is untouched; the integration is ready for human PR review, but no PR is open. The integration workspace is `base/`; the side-by-side `group-a`, `group-b`, `group-c`, and `group-d` trees are references and must not be deleted or copied wholesale.

## Run the application

From the repository root:

```sh
cd base
npm install
npm run dev -- -p 3001
```

PostgreSQL must be running and `DATABASE_URL` must point to an existing database before starting the app. Push the Drizzle schema from `base/` using `npx drizzle-kit push` with that same `DATABASE_URL`. For example, configure `DATABASE_URL` in the local environment; do not commit credentials. For a safe practice session, set `SENTINEL_FEED_MODE=sim`. After dependencies are installed, `npm run typecheck`, `npm run lint`, and the focused Vitest command are appropriate checks. Do not report checks as passing if they were not run.

The dashboard obtains its state through the authenticated, read-only `/api/state` route. Do not import gateway, signers, or XRPL client code from `src/app/**`. The kill-switch route only engages the switch; release is a host-side operation using `node scripts/sentinel-release-kill.mjs` from `base/`.

## Execution and data boundaries

- **Dry-run only.** `DryRunSigner` remains the gateway default. Live signing and live autotrade are not enabled. Autotrade publishes a dry-run plan only and cannot send; recipes is a static catalog; maker placement is permanently disabled and any paper data is read-only.
- The 10 registered organs are watchdog, notifier, radar, autotrade, recipes, portfolio, maker, scanner, learner, and briefing. Portfolio, scanner, learner, briefing, recipes, autotrade, and maker retain their read-only/deferred boundaries; no live execution path is enabled.
- The read-only dashboard path is `/api/state`; no new action or export routes are part of this pass.
- `sentinel_trade_log` is append-only. Preserve the bootstrap/database trigger rejecting UPDATE and DELETE.
- Use the redacting logger inside `src/lib/sentinel/**`; never use `console.*` there or log credentials/seeds.
