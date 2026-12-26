# XRPL Sentinel — User Guide

## Setup

1. Clone the repository and check out `pass/xrpl-integration-20261222`.
2. Keep the working application in `base/`; do not remove the side-by-side `group-*` reference trees.
3. Start PostgreSQL, create a database, and configure `DATABASE_URL` for the `base/` application. Keep credentials in your local environment; do not commit them.
4. From `base/`, run `npm install`, then push the schema with `npx drizzle-kit push` using the configured `DATABASE_URL`.
5. Start the app from `base/` with `npm run dev -- -p 3001`, then open `http://localhost:3001`.
6. For local practice, set `SENTINEL_FEED_MODE=sim`. The dashboard reads application state from `/api/state`.

Install dependencies before running the available checks: `npm run typecheck`, `npm run lint`, and the repository's Vitest test command. If a command cannot run, report it as not run rather than assuming it passed. Do not hand-edit lockfiles.

## Dry-Run vs. Live

**Dry-run is on and is the only supported execution mode in this integration pass.** The gateway defaults to `DryRunSigner`, which describes a proposed action but does not sign or submit a transaction. Autotrade publishes a dry-run plan only and cannot send; recipes is catalog-only; maker placement is permanently disabled, with any paper data read-only. The dashboard is a read-only view; `/api/state` does not execute actions. The kill switch can be engaged from the authenticated interface and is released only by the host operator.

**Live = not enabled.** Live signing, live autotrade, and maker placement are intentionally unavailable. Do not add credentials, hot-wallet execution, action routes, or live settings as part of setup. Future organ implementations require a separate review and must preserve the gateway, dry-run, web-isolation, and append-only audit invariants.

## Branch and handoff

Keep work on `pass/xrpl-integration-20261222`. Do not commit to `main` or open a pull request unless requested. Read `docs/INTEGRATION_CHECKPOINT.md` and `docs/HANDOFF.md` before continuing an integration gate.
