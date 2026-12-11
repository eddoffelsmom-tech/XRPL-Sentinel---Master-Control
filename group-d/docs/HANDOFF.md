# HANDOFF — XRPL Sentinel (Group D: Ops)

## 0. Read this first: state of the tree

The previous handoff described Items 1, 2, 11 and part of 13 (`risk.ts`, `gateway.ts`, `signers.ts`,
`killswitch.ts`, `organs/radar.ts`, `radar-math.ts`, 62 tests). **None of that code was present in this
sandbox** — it contained only the bare Next.js + Drizzle template. This pass therefore:

1. Re-created the **spine** that Group D depends on, following the locked contracts
   (`Hub`, `EventBus`, `Organ` with `every()/subscribe()`, `logger()`+`redact`, versioned settings,
   `authorize()`, `GlitchFilter`, `Watchdog`, ntfy `Notifier`, read-only web UI, append-only
   `sentinel_trade_log`).
2. Implemented **Group D** on top of it.

**Still missing from this tree (not re-created, out of scope for Group D):** `risk.ts`, `gateway.ts`,
`signers.ts`, `killswitch.ts`, `organs/radar.ts` / `radar-math.ts`, the radar-driven *feed
classification* (unreachable / frozen / ledger-stalled / quiet) in the watchdog, the engage-only kill
endpoint, `sentinel_samples` / `sentinel_predictions` tables. If you have those files from the earlier
pass, drop them in — they only need `Organ`, `Hub.notify/setState` and the tables as specified; the
`invariants.test.ts` rules will then also police them.

## 1. What Group D delivers

| Requirement | Where | Tested |
|---|---|---|
| `backup.mjs` / `restore.mjs` (pg_dump/pg_restore on PATH, + plugin & log dirs) | `scripts/backup.mjs`, `restore.mjs`, `lib/common.mjs` | Run end-to-end against the live DB; unit tests for prune/verify/args |
| PowerShell + bash wrappers | `scripts/*.ps1`, `scripts/*.sh` | bash wrapper run; **PowerShell not run** (no pwsh here) |
| File-backed backup reminder via watchdog | `.last-backup.json` → `watchdog-logic.evaluateBackup` → alert + UI card | logic unit-tested; live in UI |
| Safe-update checklist | `docs/UPDATING.md` | — |
| OS-encrypted secret storage + AES-GCM fallback | `src/lib/sentinel/secrets/*`, `scripts/secrets.ts` | file store: real crypto tests; native adapters: fake-`exec` tests incl. "secret never on argv" |
| Low-disk + log-stall checks | `watchdog-logic.ts`, `organs/watchdog.ts` | pure logic unit-tested; running in the app |
| Log-capture redaction test | `tests/redact.test.ts` | yes |
| Per-slot CSV export, read-only, `authorize()` | `GET /api/export/records`, `GET /api/export/slots`, `records-csv.ts` | pure logic tested; route exercised with curl |

Run tests: `npx vitest run`.

### Decisions worth knowing

- **"Slot"** was not defined in the brief. I defined it as a **wallet/account label** stored on every
  `sentinel_trade_log` row (`slot`, default `"default"`), with `slot=*` for all. If you meant a time
  slot (e.g. tax year) it is already supported too: `year=2025`, `from=`, `to=` (bare `to` date is inclusive).
- `kind=tax` → only `executed` rows, **mainnet** by default (testnet/devnet XRP is worthless).
  `kind=audit` → every status, every network, with a `simulated` column. Amounts are exact decimal
  strings straight from Postgres `numeric` (no float rounding). Text cells are formula-neutralised
  (`=`, `+`, `-`, `@` → leading `'`) and the free-text note is run through the redactor.
- The CSV has **no gain/loss column.** Cost-basis method is a jurisdictional decision; it exports raw
  records for an accountant/tax tool. Do not present it as tax advice.
- Backups **never** include `.keyfile`; `restore.mjs` refuses archives that do. The encrypted
  `secrets.enc.json` is included, so a stolen backup alone reveals nothing.
- Restore is all-or-nothing (`--single-transaction`), verifies every sha256, rejects path traversal,
  takes a safety backup first, and needs the DB name typed (or `--yes` when non-interactive).
- The secrets web surface is **read-nothing / write-nothing**: secrets can only be set through the CLI.

## 2. Contracts added/extended (keep stable)

```ts
// paths.ts          dataDir/logDir/logFile/secretsDir/backupDir/pluginDir/lastBackupFile — mirrored in scripts/lib/common.mjs
// .last-backup.json { at:ISO, dir, bytes, files, database, format:1 }   // written by backup.mjs ONLY after a verified dump
interface SecretStore { backend:'dpapi'|'keychain'|'libsecret'|'encrypted-file'; strength:'os-account'|'passphrase'|'keyfile';
  get|set|delete|list }                       // secrets go on STDIN only, never argv
getSecret(name) -> store, then process.env     // auth uses it for SENTINEL_TOKEN / SENTINEL_PIN / NTFY_TOPIC
// WatchdogSnapshot (hub state 'watchdog') now has: disks[], logs, backup, secrets
GET /api/export/records?slot=<name|*>&kind=tax|audit&network=mainnet|testnet|devnet|any&year=YYYY&from=&to=
GET /api/export/slots
```
Invariants (`tests/invariants.test.ts`) additionally enforce: every non-health/login/logout route calls
`authorize()`; only login/logout may use mutating verbs; scripts never pass passwords on argv; backup
never copies the keyfile.

## 3. Known limitations (be honest with the user)

- **Windows DPAPI and macOS Keychain adapters were not run on those OSes.** They are covered only by
  fake-`exec` tests (argument shape, stdin-only secrets, verify-after-write). Run
  `npx tsx scripts/secrets.ts selftest` on each OS before trusting them. libsecret was probed here and
  reported unavailable (no D-Bus), so only the file fallback ran for real.
- Keyfile mode protects against **leaks** (backups, logs, git), not against someone with disk access.
  Set `SENTINEL_MASTER_KEY` or use a native backend for that. The UI shows a warning in keyfile mode.
- `fs.statfs` (Node ≥ 18.15) is used for disk space; network filesystems may report odd values.
- Log-stall detection relies on the watchdog's own periodic heartbeat line; if the log level is set above
  `info` the heartbeat is suppressed and the check will false-alarm. Keep `SENTINEL_LOG_LEVEL` ≤ info.
- Login throttle and the alert cooldown map are in-process memory (reset on restart).
- `TRUNCATE` is not blocked by the audit trigger — run the app under a restricted DB role in production.
- The backup copies logs and plugins as flat file lists; very large log dirs will slow backups
  (`--no-logs`). There is no encryption of the backup *archive* beyond the secrets blob — encrypt
  the folder yourself before uploading off-box.
- `pg_dump` must be the same or newer major version as the server.
- Backup restores the whole database including `sentinel_trade_log`; restoring an older backup
  **drops records written after it** (the safety backup is your only copy of them).

## 4. Remaining items & recommended groupings

| Group | Items | Why together |
|---|---|---|
| **0 — Recover** | Re-add Items 1, 2, 11 (risk/gateway/signers/killswitch/radar) | The tree this pass received did not have them |
| **A — Execution** | 3 → 4 → 12 | All share `Signer` |
| **B — Portfolio & Maker** | 5 → 6 | Maker needs inventory/reserve data |
| **C — Intelligence** | 7 → 8 → 9 | Learner → briefing → scanner |
| **D — Ops** | 10, 13 | **done in this pass** (except per-OS native-secret verification) |
