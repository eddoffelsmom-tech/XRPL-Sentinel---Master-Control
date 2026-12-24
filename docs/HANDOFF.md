# XRPL Sentinel — Gate 3 Safe Handoff

## Branch and workspace

Continue on `pass/xrpl-integration-20261222`. Keep changes on that branch; do not commit to `main` or open a pull request unless explicitly requested. The integration workspace is `base/`; the side-by-side `group-a`, `group-b`, `group-c`, and `group-d` trees are references and must not be deleted or copied wholesale.

## Run the application

From the repository root:

```sh
cd base
npm install
npm run dev
```

Configure the PostgreSQL connection required by `base/src/db` before starting the app. For a safe practice session, set `SENTINEL_FEED_MODE=sim`. After dependencies are installed, `npm run typecheck`, `npm run lint`, and `npm test` (or the Vitest command supported by the package scripts) are the appropriate checks. Do not report checks as passing if they were not run.

The dashboard obtains its state through the authenticated, read-only `/api/state` route. Do not import gateway, signers, or XRPL client code from `src/app/**`. The kill-switch route only engages the switch; release is a host-side operation using `node scripts/sentinel-release-kill.mjs` from `base/`.

## Execution and data boundaries

- **Dry-run only.** `DryRunSigner` remains the gateway default. Live signing, autotrade, and live maker are not enabled.
- Autotrade, recipes, portfolio, maker, scanner, learner, and briefing remain deferred/disabled registry stubs in this safe pass. Do not replace them with runnable execution paths without a separate reviewed change.
- The read-only dashboard path is `/api/state`; no new action or export routes are part of this pass.
- `sentinel_trade_log` is append-only. Preserve the bootstrap/database trigger rejecting UPDATE and DELETE.
- Use the redacting logger inside `src/lib/sentinel/**`; never use `console.*` there or log credentials/seeds.
