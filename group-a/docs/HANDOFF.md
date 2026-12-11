# XRPL Sentinel — Handoff (Group A: Execution)

## 0. Read this first: what the sandbox actually contained

The previous handoff described Items 1, 2, 11 and part of 13 as built and tested (62 tests). **None of that code
existed in this sandbox** — it was a bare Next.js 16 + Drizzle template (empty schema, no `src/lib/sentinel`, no tests,
no `docs/`). Group A cannot run without the Item-1 spine, so this pass **re-created the spine from the locked contracts
in §2**, then built Group A on top.

| Item | State in this build |
|---|---|
| 1 — risk / gateway / signers / kill switch / audit | **Re-created** from the §2 contracts (not the original code). Tested. |
| 2 — radar organ + radar-math | **NOT present.** Nothing produces `alert` events yet (see §4). |
| 11 — web | **Minimal rebuild**: read-only dashboard, `/api/state`, engage-only `/api/kill`, token auth (Bearer / `?token=`). No cookie session, login throttle, tunnel refusal or ntfy. |
| 13 — watchdog / GlitchFilter | **NOT present.** Redaction (`redact.ts`) and the structured logger were rebuilt. |
| 3, 4, 12 (this pass) | **Built and tested** (below). |

## 1. Group A — what was built

- **Item 3** `signers/hot-wallet.ts` (`HotWalletSigner`), `ladder.ts`, `routing.ts`, `market.ts`
  - Key read from `SENTINEL_HOT_WALLET_SEED` once at construction; only `{address, sign}` is retained (the Wallet's own `seed` is deleted). Test asserts it is absent from any serialisation. The env var is read in exactly one file (invariant test).
  - Default network `testnet`. Mainnet needs **`SENTINEL_ALLOW_MAINNET=1`** (also refuses construction otherwise) **and** `intent.confirmMainnet` **and** `mainnet` in `limits.allowedNetworks`.
  - Ladder: 2–8 rungs, wrapped in an XRPL `Batch` (`allOrNothing` default; `onlyOne` = IOC rungs, best price first). Batch availability is verified by reading the Amendments ledger object (`ledger_entry`, public servers allow it; `feature` RPC as fallback — it is admin-only on public servers).
  - **The amendment to check is `BatchV1_1`, not `Batch`.** The original `Batch` amendment never activated on mainnet (authorization bug); `BatchV1_1` (XLS-56 redesign, rippled ≥ 3.3.0) replaces it. An enabled legacy `Batch` is deliberately *not* treated as sufficient. Verified enabled on testnet and devnet; mainnet must be checked at runtime (the code does).
  - If Batch is unavailable → sequential `OfferCreate` with an explicit `NOTICE: … NOT atomic` in the result/audit detail, and **rollback** (OfferCancel of already-placed rungs) if a rung fails.
  - `LastLedgerSequence` = *current* validated ledger + `execution.lastLedgerOffset` (default 20), refreshed immediately before signing (`signAndSubmit`). Fees: xrpl.js autofill (Batch = 2×base + inner).
  - Pre-flight summary (`buildLadderPlan` / `summarizePlan`): average price, slippage vs mid (signed: >0 worse than mid), reserve impact (rungs × owner reserve), fee estimate for batch vs sequential.
  - Panic/cancel: `cancelOffers` — independent `OfferCancel`s (one failure never blocks the rest; `tecNO_ENTRY` counts as done).
  - **Xaman:** current Xaman docs *do* document Batch (sign request with `TransactionType: "Batch"`; Xaman ≥ 5.4.0 for BatchV1_1; the Batch Account and `Sequence` must be fixed *before* any inner signer signs). Not implemented as a `Signer`: Xaman needs an API key plus an asynchronous human-approval webhook flow, which doesn't fit the synchronous `Signer.execute` contract. **Documented fallback:** `buildBatchTx(plan, account, quote, mode, sequence)` returns a valid Batch `txjson` you can pass to a Xaman payload.
- **Item 4** `organs/autotrade.ts`, `fire.ts`
  - Acts only on `alert.actionable === true && !simulated && signal`; builds `origin: "radar", signalActionable: true`; submits **only** via the gateway; serialized; cooldown; **off by default**.
  - Re-measures at fire time: edge-not-already-consumed, **`gap > spread + fees`** (strict; fees = tx fees for 1 tx or n+2 for a batch, + AMM pool fee when AMM is the chosen route), cheapest-route check, reserve impact.
  - Panic-cancel: the kill switch emits `kill` on the bus; autotrade then calls `gateway.panicCancel()` (cancel every open offer) if `autotrade.cancelOnKill` (default true). `gateway.panicCancel` is allowed while the kill switch is engaged (it only reduces exposure) and is audited.
  - `trade_log.jsonl` mirror: written by `appendAudit` (so *every* gateway outcome, not only autotrade's) to `data/trade_log.jsonl` (override `SENTINEL_TRADE_LOG_JSONL`), after redaction. The DB row is the source of truth.
- **Item 12** `organs/recipes.ts`
  - Armed recipes fire on actionable alerts if: `lead_bps ≤ max_lead_bps` (non-finite → refuse), quote age ≤ `maxQuoteAgeS` (else **auto-disarm** + notify), cheapest-route check (CLOB vs AMM vs `ripple_path_find`), `gap > spread + fees`, then the gateway.
  - A 5 s sweep also auto-disarms on expiry, stale radar DEX quote, or an unobtainable quote (fail closed).
  - **Interpretation to confirm:** `lead_bps` = the beta-adjusted BTC lead not yet reflected on the DEX; `max_lead_bps` is an *upper* cap (a huge "lead" usually means a stale/glitched feed). The *lower* bound is the `gap > spread + fees` gate.
  - Route check semantics: `OfferCreate` crosses CLOB + AMM automatically but cannot follow multi-hop paths, so a recipe is vetoed if `path_find` beats the best executable route by more than `execution.routeToleranceBps` (default 5), or if the best route is worse than mid by more than the slippage limit.
  - One-shot recipes disarm after the first non-blocked attempt; 60 s re-fire guard.
- **Dashboard** `src/app/dashboard.tsx`: read-only Execution panel (signer mode LIVE/DRY-RUN, auto-trade decisions, armed recipes, audit tail). Plus an engage-only kill button.

## 2. Locked contracts (unchanged except the additive items marked ➕)

```ts
// risk.ts  — evaluate(intent, usage, limits): { allow, reasons[], checks[] }   (pure; every check always runs)
// gateway.ts — the ONLY caller of Signer.execute / Signer.cancelAll
getGateway().preflight(intent) -> RiskDecision                 // read-only (kill + risk)
getGateway().submit(intent)    -> { status:'blocked'|'simulated'|'executed'|'failed', decision, auditId, detail, txHash? }
getGateway().panicCancel(reason) -> { status, cancelled, detail, auditId }   // ➕ risk-reducing, allowed under kill
// signers.ts — the ONLY place key material may live
interface Signer { kind; live; execute(intent); cancelAll?() }               // ➕ cancelAll optional
// organ.ts — Organ { id,name,description,requires,configSchema; onStart/onStop; every(); subscribe(); hub }
// Bus topics: 'alert' (AlertInput & {id, ts➕}), 'kill' ➕ (KillState).
// Hub state keys: 'radar' (RadarSnapshot), 'watchdog', 'autotrade' ➕, 'recipes' ➕
```

Radar → Sentinel alert shape this build expects (`types.ts`): `AlertInput.signal = { direction:'up'|'down', gapBps, leadBps, dexMid, spreadBps, quoteAgeS }`. If the original radar used different names, adapt in the radar organ, not here. The recipes organ reads `radar` state as `{ dex?: { ts: number } }` for quote age.

Invariants (`tests/invariants.test.ts`): `src/app/**` never imports gateway/signers/xrpl/engine internals; only the gateway calls `Signer.execute`/`cancelAll`; organs never import signers; no `console.*` in `lib/sentinel`; no route name containing sign/submit/trade/order/execute/swap; audit trigger present; the seed env var is read only in `hot-wallet.ts`; no web `releaseKill`.

## 3. Running it

```bash
npm install && npx drizzle-kit push          # schema (audit trigger is installed at boot)
npx vitest run                               # 106 tests, no network needed
npx vite-node scripts/testnet-smoke.ts       # LIVE testnet: faucet wallets, real Batch ladder, cancel (validated)
```

Env: `SENTINEL_SIGNER=hot_wallet`, `SENTINEL_HOT_WALLET_SEED`, `SENTINEL_NETWORK` (default testnet), `SENTINEL_ALLOW_MAINNET=1`, `SENTINEL_WATCH_ADDRESS` (read-only account for dry-run), `SENTINEL_WEB_TOKEN`, `SENTINEL_TRADE_LOG_JSONL`.
Anything wrong constructing the live signer falls back to **dry-run**, never to live.

Operator CLI (arming and kill release are *not* web-reachable): `node scripts/sentinel-ctl.mjs status|arm|disarm|release-kill|set-config`. A running server keeps an in-memory kill latch; restart to clear after `release-kill`.

Verified live on XRPL testnet: BatchV1_1 detection, a 4-rung `tfAllOrNothing` Batch (`tesSUCCESS`, offer sequences match `account_offers`), sequential fallback, OfferCancel, CLOB quoting, and graceful degradation of the AMM/path_find routes when they don't exist. **Not** verified live: IOC swap fills and AMM/path_find pricing against a populated pool (no liquidity on the throw-away issuer).

## 4. Known limitations / next steps

1. **No radar organ here → nothing produces actionable alerts.** Autotrade and recipes are correct against the contract and tested with synthetic alerts, but will stay idle until Item 2 is restored. Until then there is no live signal; do not enable on mainnet.
2. A "hit" in the radar is direction-only; `gap > spread + fees` here is the profitability guard, but `edge` ≠ profit.
3. Pool-fee double counting is avoided (AMM fee is counted once, via `routeFeeBps`); CLOB route has no venue fee.
4. `TRUNCATE` is not blocked by the audit trigger — use a restricted DB role in production.
5. Usage caps count `executed` + `simulated` rows for the UTC day (so dry-run exercises the limits).
6. `openOffers()` caps at 10 pages × 200 offers.
7. Web login throttle / cookie sessions / tunnel refusal / ntfy, watchdog, OS-keyring, CSV export: still open (Items 11-rest, 13).
8. Remaining groups: **B** (5 → 6), **C** (7 → 8 → 9), **D** (10 + rest of 13). Next prompt should start with "restore Item 2 (radar) so Group A has a live source".
