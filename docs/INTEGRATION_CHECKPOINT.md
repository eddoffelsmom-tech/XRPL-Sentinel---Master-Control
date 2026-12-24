# XRPL Integration Checkpoint — Gate 1

- **Branch:** `pass/xrpl-integration-20261222`
- **Gate 1:** this commit contains the package dependency and unified schema baseline; only the files listed below are in scope.
- **Files changed:** `base/package.json`, `base/src/db/schema.ts`, `docs/INTEGRATION_CHECKPOINT.md`.
- **Policy:** dry-run only. Live signing, live autotrade, and live maker are forbidden and remain disabled.
- **Audit invariant:** `sentinel_trade_log` is append-only. Bootstrap/db-init must retain the database trigger that rejects UPDATE and DELETE; this schema declaration does not replace that trigger.

## Not done

- Organs or organ registration.
- Bootstrap/db-init merge or database migration.
- Live signing or live trading of any kind.
- Pull request to `main` (none opened); `main` is not a target for this work.
- `group-a`, `group-b`, `group-c`, and `group-d` remain side-by-side and untouched.
- Lockfiles were not edited; run the selected package manager's install in `base/` to update the lockfile.

## Next: Gate 2

Plan and review bootstrap/db-init integration and migration strategy, then implement the agreed organ registration and server-side wiring in a separate gate. Preserve dry-run-only operation, the append-only audit trigger, web isolation, single organ registration, and the prohibition on live-signing/trading routes. Validate dependencies and schema before any console wiring.