# XRPL Integration Checkpoint — Gate 3 Safe Pass

- **Branch:** `pass/xrpl-integration-20261222`
- **Previous integration tip SHA:** `e67575bf0942db7fd48db5940750040d8cd9c50e` (before this UI polish pass)
- **Gate 1:** completed in commit `90f96d1`.
- **Gate 2 implementation commit:** `fea38bfaaa1369b743a87592816f285ebe88fe90`.
- **Gate 2 checkpoint inventory commit:** `9b1d51e58a0c21f3616887363a1b5bef6e63392b`.
- **Gate 2 validation-status commit:** `54c91cb142c620be210ffbf3f04c20d8f3cea4b8`.
- **Gate 3 safe pass:** integration is ready for human PR review. No pull request is open; `main` remains untouched.
- **Current status:** all 10 organs are registered once: watchdog (health snapshot), notifier (notifications), radar (read-only market context), portfolio (read-only holdings), scanner (read-only market ranking), learner (read-only model status), briefing (in-memory summary), recipes (static catalog only), autotrade (dry-run plan only; cannot send), and maker (permanently disabled for placement; paper data read-only). Dry-run remains on. Live signing, live autotrade, and maker placement are not enabled.
- **Dashboard:** operator console UI from the platform pack, implemented in `base/src/app/dashboard.tsx`, polls the existing `/api/state` every three seconds and presents Market, Portfolio, Scanner, Learner, Briefing, Recipes, and text-only Execution status. The Display panel stores compact layout and section visibility in browser localStorage only. Autotrade remains a dry-run plan only; maker placement remains disabled; recipes remain catalog-only. Dry-run behavior is unchanged; no live execution controls were added. Ready for human PR review.
- **Files changed in the portfolio pass:** `base/src/lib/sentinel/organs/portfolio.ts`, `base/src/lib/sentinel/portfolio-math.ts`, `base/src/lib/sentinel/organs/registry.ts`, `base/src/lib/sentinel/settings.ts`, `base/src/lib/sentinel/types.ts`, `base/tests/registry.test.ts`, and `docs/INTEGRATION_CHECKPOINT.md`.
- **Gate 2 files changed:**
  - `base/.gitignore`
  - `base/src/lib/sentinel/audit-export.ts`
  - `base/src/lib/sentinel/hub.ts`
  - `base/src/lib/sentinel/log.ts`
  - `base/src/lib/sentinel/organs/deferred.ts`
  - `base/src/lib/sentinel/organs/registry.ts`
  - `base/src/lib/sentinel/organs/watchdog.ts`
  - `base/src/lib/sentinel/paths.ts`
  - `base/src/lib/sentinel/secrets/file-store.ts`
  - `base/src/lib/sentinel/secrets/index.ts`
  - `base/src/lib/sentinel/secrets/native-store.ts`
  - `base/src/lib/sentinel/secrets/types.ts`
  - `base/src/lib/sentinel/snapshot.ts`
  - `base/src/lib/sentinel/types.ts`
  - `base/src/lib/sentinel/watchdog-logic.ts`
  - `base/tests/audit-export.test.ts`
  - `base/tests/invariants.test.ts`
  - `base/tests/registry.test.ts`
  - `base/tests/watchdog.test.ts`
  - `docs/INTEGRATION_CHECKPOINT.md`
- Gate 1 previously changed `base/package.json` and `base/src/db/schema.ts`.
- **Policy:** dry-run only. Live signing, live autotrade, and live maker are forbidden and remain disabled.
- **Audit invariant:** `sentinel_trade_log` is append-only. Bootstrap/db-init must retain the database trigger that rejects UPDATE and DELETE; this schema declaration does not replace that trigger.

## Gate 2 delivered

- Canonical event bus import path remains `eventbus.ts`; no `bus.ts` or `event-bus.ts` aliases were introduced.
- Logging is centralized through the redacting logger, which writes bounded rotated local logs and process streams without direct `console.*` calls.
- Gateway retains `DryRunSigner` as its default. No live signer implementation or live execution path was enabled.
- Hub registers each of the 10 organs once: watchdog, notifier, radar, portfolio, scanner, learner, briefing, recipes (catalog only), autotrade (dry-run plan only), and maker (disabled/paper-read-only). No execution path is enabled.
- Group-d OS-native and encrypted-file secret-store provider patterns were added. Secret values are not logged or committed.
- Watchdog now checks data/log/backup disk space, log write stalls, backup marker age, and secret-store protection status.
- A read-only audit CSV serializer was added as a server-side library helper; no export route was created.
- Existing invariants were preserved and tightened; focused watchdog/export tests were added.
- **Tests status:** unknown for this docs-only pass; no tests were run. Gate 2 checkpoint noted tests were not run because dependency installation was blocked. Re-run after installing dependencies in `base/`.

## Gate 3 safe pass

- This prior checkpoint was documentation only: setup instructions, dry-run/live status, operational handoff, and checkpoint were clarified.
- At that point, organs remained deferred/disabled; portfolio has since been replaced with the read-only implementation below, followed by read-only scanner, learner, briefing, recipes, autotrade, and maker integrations.
- Future organ bodies are ready for human review before implementation.
- Existing dashboard continues to use the protected, read-only `/api/state` route.
- Dry-run only. Live signing, autotrade, and maker remain not enabled.
- `sentinel_trade_log` remains append-only; bootstrap/db-init must retain its UPDATE/DELETE-rejecting trigger.

## Portfolio read-only integration

- Portfolio now publishes watch-only account, trust-line, reserve, offer, AMM, aggregate, and drift snapshots using public read-only XRPL RPC methods.
- It uses the existing `sentinel_accounts` and `sentinel_portfolio_snapshots` tables; no new schema or secret is required.
- With no watched addresses, it publishes an empty snapshot with an explanatory note. Missing or unreadable watched accounts produce empty or stale snapshots with notes.
- Autotrade publishes a dry-run plan only from the current scanner snapshot and portfolio total XRP. The plan action is always `none`; it cannot be armed, sign, or send. Maker is permanently disabled and recipes is a static catalog only.

## Scanner read-only integration

- Scanner now reads public XRPL order-book, AMM, and issuer information and ranks configured candidates by spread, depth, AMM health, recency, and issuer verification.
- Observations use the existing `scanner_observations` table. Scanner flags may produce informational or warning alerts, but are never actionable.
- Missing or invalid candidates produce an empty snapshot; failed market reads stay in the snapshot as unavailable data rather than failing the organ.
- Scanner uses no keys or signing methods and adds no sign, submit, trade, order, execute, or swap route. PortfolioOrgan is unchanged.
- Autotrade publishes a dry-run plan only and still cannot send; maker is permanently disabled and recipes is a static catalog only.

## Learner read-only integration

- Learner now publishes summaries from existing model-version, feature-vector, and shadow-decision rows; it does not train models, mutate labels, process prediction events, or write shadow decisions.
- With no model or observation data it publishes an empty `insufficient_data` snapshot with a closed gate.
- The organ has no signer, gateway, submission, or trade path. Autotrade publishes a dry-run plan only and cannot send; maker is permanently disabled and recipes is catalog-only.

## Briefing read-only integration

- Briefing summarizes only current in-memory Hub snapshots from radar, portfolio, scanner, learner, and watchdog.
- It performs no network or database reads, does not ingest news or create reminders, and does not persist or mutate source data.
- With no source snapshots available, it publishes an empty briefing. Predictability remains quiet unless the current learner snapshot has an active, open-gate, recent passed call.
- The organ adds no signer, submission, or execution path. Autotrade publishes a dry-run plan only and cannot send; maker is permanently disabled and recipes is a static catalog only.

## Read-only dashboard

- The existing lowercase dashboard now displays the current `/api/state` watchdog, radar, portfolio, scanner, learner, and briefing snapshots.
- `/api/state` maps the existing Hub snapshot keys for portfolio, scanner, learner, and briefing; no additional backend or route was added.
- Recipes are shown as a static text catalog only. Autotrade shows its dry-run plan only and still cannot send; maker is permanently disabled for placement. No execution controls were added; dry-run remains on.

## Remaining for future gates

- Human review of the integration before any pull request. Autotrade remains dry-run plan only and cannot send; maker placement remains permanently disabled; recipes remains catalog-only.
- Any bootstrap/database integration beyond the existing append-only trigger.
- Scanner, learner, briefing, and portfolio tests should be run from `base/`.
- Keep `group-a`, `group-b`, `group-c`, and `group-d` present. Lockfiles remain untouched.

No live route or live execution path may be added. Preserve web isolation, single organ registration, and the prohibition on route names containing sign, submit, trade, order, execute, or swap.