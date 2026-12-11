# HANDOFF — XRPL Sentinel

## 0. Architectural read (why this build looks different from the brief)

The sandbox contained **no Python/PySide6 code** (no `sentinel/core/hub.py`, no `xrp-ledger-dex-monitor`) —
only a Next.js 16 + Postgres/Drizzle template, and the platform only builds/serves that stack. Rather than
fabricate a Python tree that cannot run here, I ported the *spine* faithfully to TypeScript and kept the
brief's invariants:

| Python design | This build |
|---|---|
| `Hub` + asyncio thread + `EventBus` | `Hub` + `EventBus` inside the Next server process (`instrumentation.ts`); one event loop, so no asyncio⇄Qt thread bridge to get wrong |
| `Organ` w/ supervised tasks, backoff, auto-cleaned subscribe | `Organ.every()` (backoff 1s→60s, heartbeat), `Organ.subscribe()` auto-unsubscribes on stop |
| SQLite `Store` (WAL) | Postgres via Drizzle; UI never reads the DB — only immutable snapshots via `/api/state` |
| PySide6 GUI | Phone-first read-only web UI (this also *is* Item 11) |
| `settings.json` | `sentinel_settings` table, versioned, deep-merged over code defaults |

**Recommendation for the Python desktop app:** keep it, but make it a *client* of the same contracts below
(`/api/state` snapshot + the SQL tables) or port the pure modules (`risk.ts`, `radar-math.ts`, `glitch.ts`,
`watchdog-logic.ts`, `redact.ts`) 1:1 — they are I/O-free and test-vector-friendly.

## 1. Built and tested in this pass (62 tests, `npx vitest run`)

- **Item 1** — `risk.ts` (pure `evaluate()`), `gateway.ts` (`ExecutionGateway`: kill → risk → signer → audit; serialized; fails closed),
  `signers.ts` (`Signer` interface + `DryRunSigner`), `killswitch.ts`, append-only `sentinel_trade_log` (DB trigger).
- **Item 2** — `organs/radar.ts` + `radar-math.ts`: Kraken/Coinbase/Binance REST fallback with circuit breaker, XRPL `book_offers`
  top-of-book (RLUSD default), rolling windows, cross-correlation lag, beta-adjusted BTC lead, gap alerts, shared cooldown,
  predictions resolved strictly after the horizon, Wilson-bound edge gate vs. unconditional baseline.
- **Item 11** — read-only web view, PIN/token auth (Bearer / `?token=` / HMAC session cookie, login throttle), tunnel refusal in open mode,
  ntfy push (`organs/notifier.ts`), engage-only kill endpoint, **zero signing endpoints**.
- **Item 13 (partial)** — `organs/watchdog.ts`: unreachable vs frozen vs **ledger-stalled vs quiet** classification, organ heartbeat/restart
  monitoring, DB reachability, retention pruning, `GlitchFilter` (2-tick confirmation), redaction layer + tests.
- **Not done in 13:** OS-keyring/DPAPI secret storage, low-disk/log-stall checks, per-slot CSV tax export.

## 2. Locked contracts (do not change without updating tests)

```ts
// risk.ts
interface TradeIntent { id; recipe:'swap'|'ladder'; network:'testnet'|'devnet'|'mainnet'; side:'buy'|'sell';
  xrp:number; rungs?:number; slippageBps:number; quoteAgeS:number|null; freeReserveAfterXrp:number;
  origin:'manual'|'radar'|'maker'|'recipe'; signalActionable?:boolean; confirmMainnet?:boolean }
evaluate(intent, usage, limits): { allow:boolean; reasons:string[]; checks:{name,ok,detail}[] }

// gateway.ts — the ONLY caller of Signer.execute
getGateway().preflight(intent) -> RiskDecision          // read-only
getGateway().submit(intent)    -> { status:'blocked'|'simulated'|'executed'|'failed', decision, auditId, detail, txHash? }

// signers.ts — the ONLY place key material may live
interface Signer { kind:'dry_run'|'hot_wallet'|'xaman'; live:boolean; execute(intent): Promise<{txHash?:string; detail:string}> }

// organ.ts
abstract class Organ { id; name; description; requires:string[]; configSchema:Field[];
  protected onStart(); protected onStop(); every(name, ms|fn, fn); subscribe(topic, handler);
  hub: { bus, notify(AlertInput), setState(key, snapshot), getState(key), organs() } }

// Bus topics: 'alert' (AlertInput & {id}) ; Hub state keys: 'radar' (RadarSnapshot), 'watchdog' (WatchdogSnapshot)
// Gate for anything trade-related: radar alert.actionable === true  ⇒ intent.signalActionable = true
```

Tables (Drizzle, `src/db/schema.ts`): `sentinel_settings`, `sentinel_samples`, `sentinel_alerts`, `sentinel_predictions`
(has `simulated`), `sentinel_trade_log` (append-only), `sentinel_heartbeats`.

**Invariants (tests/invariants.test.ts):** `src/app/**` never imports `gateway`/`signers`/`xrpl`; only the gateway calls `Signer.execute`;
no `console.*` inside `lib/sentinel` (use `logger()` — it redacts); no route name containing sign/submit/trade/order/execute/swap;
audit table has the immutability trigger. Simulated data is never actionable and never enters live statistics.

## 3. Known limitations (be honest with the user)

- CEX feed is REST polling (~3 s). With a 3 s sample the lag measurement resolution is 3 s; a WebSocket CEX source behind the same
  `CexFeed.fetch` signature is the first upgrade.
- DEX mid is CLOB-only (AMM pool not folded in). A "hit" is direction-only over the horizon — it ignores spread/fees, so
  `edge` means *predictive*, not *profitable*. Item 4/12 must additionally require `gap > spread + fees`.
- Web login throttle is in-process memory (resets on restart). `NEXT_PUBLIC`-style secrets are never used.
- `TRUNCATE` is not blocked by the audit trigger; use a restricted DB role in production.

## 4. Remaining items & recommended groupings

| Group | Items | Why together |
|---|---|---|
| **A — Execution** | 3 → 4 → 12 | All share `Signer`; build real `HotWalletSigner` (xrpl.js, keys from OS keyring/env), Batch/ladder builder, then auto-trade + armed recipes |
| **B — Portfolio & Maker** | 5 → 6 | Maker needs inventory/reserve data from the portfolio console |
| **C — Intelligence** | 7 → 8 → 9 | Learner feeds predictability into the briefing; scanner reuses depth/liquidity features |
| **D — Ops** | 10 + rest of 13 | Backup/restore, keyring/DPAPI, disk/log-stall, CSV export |

### Prompt — Group A (Execution)
> You are continuing XRPL Sentinel (Next.js 16 + Drizzle/Postgres, TypeScript). Read `docs/HANDOFF.md` §2 first; the contracts there are locked.
> Implement Items 3, 4, 12. (1) `src/lib/sentinel/signers/hot-wallet.ts`: `HotWalletSigner implements Signer` using the `xrpl` npm package; key from env/OS keyring at construction, never stored in `sentinel_settings`, logs, or audit (all writes already pass `redactDeep`). Default network testnet; mainnet only via the existing `confirmMainnet` + `SENTINEL_ALLOW_MAINNET` gates. (2) `ladder.ts`: build 2–8 rung offers wrapped in an XRPL `Batch` (`tfAllOrNothing`/`tfOnlyOne`) after verifying the amendment is enabled on the target network via `server_info`/`feature` — if not, fall back to sequential OfferCreate with explicit user-visible notice; compute fees and `LastLedgerSequence`; provide a pre-flight summary (average price, slippage vs. mid, reserve impact) and OfferCancel support. Xaman: only add if current Xaman docs confirm Batch support; otherwise expose a documented fallback. (3) `organs/autotrade.ts`: subscribe to `alert`, only act when `actionable === true`, build a `TradeIntent` (origin `radar`, `signalActionable: true`) and call `getGateway().submit()` — never `Signer.execute` directly. Require `gap > spread + fees`. Add panic-cancel (cancel all open offers) and a `trade_log.jsonl` mirror. (4) Item 12: armed recipes with refreshed `LastLedgerSequence`, `lead_bps ≤ max_lead_bps`, cheapest-route check (CLOB vs AMM vs path_find) at fire time, auto-disarm on quote age > `maxQuoteAgeS`. Extend `tests/` (mock `xrpl` client; keep the invariants test green — web layer must still not import gateway/signers). Add a read-only status panel into `dashboard.tsx` only.

### Prompt — Group B (Portfolio & Maker)
> Continue XRPL Sentinel per `docs/HANDOFF.md`. Implement Items 5 and 6. Add tables `sentinel_accounts` (address, label, kind 'watch'|'slot', target_ratio) and snapshot table(s); a `portfolio` organ polling `account_info`, `account_lines`, `account_offers`, AMM positions for watch-only addresses (zero keys), computing per-slot/blended totals, drift vs targets, locked reserves, concentration. Then a `maker` organ that quotes two-sided via `getGateway().submit()` (origin `maker`, requires an actionable gate OR an explicit user-enabled maker mode), with anti-churn rate limits, volatility spread widening (reuse `radar-math.returnsBps`), pause on `watchdog` feed status ≠ ok or toxic spread, and round-trip P/L with a walk-forward comparison against not quoting. Publish snapshots via `hub.setState`; no new write endpoints in `src/app`.

### Prompt — Group C (Intelligence)
> Continue XRPL Sentinel per `docs/HANDOFF.md`. Implement Items 7, 8, 9. Item 7: `learner` organ training a small model (pure-TS logistic regression is fine) over `sentinel_samples`/`sentinel_predictions` with strict expanding-window walk-forward validation; reuse `edgeReport()` as the stay-quiet gate; tables for `model_versions` (with rollback), `feature_vectors` (structured features, cache snapshots with explicit age, venue metadata: latency, depth counts, regime/time bucket), and `shadow_decisions` for blocked/quiet predictions. Item 8: `briefing` organ — tables `news_items` (deduped by URL/title hash), `events` (calendar, retrain/backup reminders); derive relevance from held assets (portfolio), recent alerts/audit; attach predictability (probability, n, walk-forward hit rate) from the learner; publish `hub.setState('briefing', …)` and add a read-only card. Item 9: `scanner` organ polling configured currency+issuer candidates on a staggered schedule (reuse `feeds/xrpl.ts`), ranking by spread bps, depth near mid, AMM state, recency, issuer verification; flag spread blow-outs/tightening without hype-chasing.

### Prompt — Group D (Ops)
> Continue XRPL Sentinel per `docs/HANDOFF.md`. Implement Item 10 and the rest of Item 13. Provide cross-platform `scripts/backup.mjs` / `restore.mjs` (Node; use `pg_dump`/`psql` found on PATH, plus copy any plugin/log directories) and PowerShell + bash wrappers; a file-backed backup-reminder surfaced through the watchdog; a safe-update checklist in `docs/UPDATING.md`. Add OS-encrypted secret storage (Windows DPAPI / macOS Keychain / Linux libsecret via a small adapter with an encrypted-file fallback using `crypto` AES-GCM), low-disk and log-stall checks in `watchdog.ts`, extend `tests/redact.test.ts` with a log-capture test, and a per-slot CSV tax/records export endpoint that is read-only and authenticated by `authorize()`.
