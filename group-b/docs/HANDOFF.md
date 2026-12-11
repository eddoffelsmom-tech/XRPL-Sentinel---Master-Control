# XRPL Sentinel — handoff (Group B delivered: Items 5 & 6)

## 0. Read this first: what was actually in the sandbox

The previous handoff described a built tree (`risk.ts`, `gateway.ts`, `organs/radar.ts`, `watchdog.ts`, 62 tests…).
**None of it existed in this sandbox** — only the bare Next.js + Postgres/Drizzle template. Group B depends on those
contracts, so this pass *reconstructed* the minimum needed, to the locked signatures, and then built Items 5 and 6.

| Reconstructed (contract-compatible, minimal) | Notes |
|---|---|
| `bus.ts`, `organ.ts`, `hub.ts` | Organ `every()` backoff 1s→60s, auto-unsubscribe, deep-frozen snapshots |
| `risk.ts` (`evaluate`), `gateway.ts`, `signers.ts` (DryRun only), `killswitch.ts`, `db-extras.ts` | Additive changes: `TradeIntent.limitPrice?`, maker limits (`maxMakerQuotesPerHour`, `makerModeEnabled`) |
| `radar-math.ts` | **Only** `mean`, `stddev`, `returnsBps`. No lag/beta/Wilson code |
| `organs/radar.ts` | CEX REST chain + XRPL top-of-book → `radar` snapshot. **No signals, never emits an actionable alert** |
| `organs/watchdog.ts` | feed status (`ok/unreachable/frozen/ledger_stalled/quiet`), organ health, retention. No GlitchFilter |
| `settings.ts`, `auth.ts`, `/api/state`, `/api/kill`, `/api/session`, UI | PIN/Bearer/`?token=`/HMAC cookie; **closed if `SENTINEL_TOKEN` unset** |

If you have the real versions of those files elsewhere, drop them in over the stand-ins — Group B only uses the
contracts listed in the original handoff (plus `limitPrice` and the two maker limits, which are additive).
Verify the snapshot shapes in `src/lib/sentinel/types.ts` match your real `radar`/`watchdog` snapshots.

## 1. Item 5 — Portfolio (watch-only)

* Tables: `sentinel_accounts (address, label, kind 'watch'|'slot', target_ratio, network default 'mainnet')`,
  `sentinel_portfolio_snapshots (scope: blended|slots|watch|<address>)`. `network` is an additive column.
* `organs/portfolio.ts` polls `server_info`, `account_info`, `account_lines`, `account_offers`, `amm_info`
  through `xrpl-rpc.ts`, which has an **allowlist of read-only methods** (`submit`/`sign*` throw). Zero keys.
* `portfolio-math.ts` (pure, tested): reserves (base + owner×inc), offer-committed XRP, free XRP, LP-share split of AMM
  pools, per-slot / watch / blended totals, by-asset allocation, concentration (top asset, HHI, effective assets, top account),
  drift vs normalized targets (`drift_xrp` = XRP to shed (+) or add (−)).
* Valuation honesty: XRP at par; only configured stable tokens (`portfolio.stable`, RLUSD mainnet issuer by default)
  are valued, via the CEX XRP/USD price. Everything else is **reported unpriced, never guessed**; totals flag
  `complete:false`, and drift is `reliable:false` if any targeted account is stale/errored/partly unpriced.
* Fetch failure → last good data is kept, revalued, and marked `stale` (never presented as live).
* Published with `hub.setState('portfolio', PortfolioSnapshot)`.

Add accounts (there is deliberately no write endpoint):
```sql
insert into sentinel_accounts (address,label,kind,target_ratio,network)
values ('rYourAddress…','Slot A','slot',0.5,'mainnet'), ('rOther…','Cold','watch',null,'mainnet');
```

## 2. Item 6 — Maker (paper only in this build)

* Every quote goes through `getGateway().submit()` with `origin:'maker'`, `recipe:'ladder'`, `rungs:1`, `limitPrice`.
* **Gate** (enforced in the organ *and* in `risk.evaluate`'s `maker_gate`): `settings.maker.enabled === true` (explicit mode,
  default **false**) OR a non-simulated actionable `radar` alert within `gateTtlS`. With the stand-in radar only explicit mode can open it.
* Mainnet needs `maker.confirmMainnet = true` (risk blocks otherwise). Default radar network is mainnet **for data**; flip
  `confirmMainnet` deliberately.
* **Anti-churn**: min re-quote interval per side, re-quote only on ≥ `requoteThresholdBps` move or TTL expiry,
  local + gateway hourly quote budget (`maxMakerQuotesPerHour`, counted from the audit table), resume cooldown after any pause.
  Maker quotes don't consume the daily trade volume/count limits (they aren't trades).
* **Volatility widening**: `half = clamp(base + volWidenK·σ_bps, min, max)`, σ = stdev of `radar-math.returnsBps` of recent mids;
  plus inventory skew and per-side inventory limits.
* **Pauses** (cancels paper quotes, shows reasons): watchdog missing/stale/`feed.status ≠ 'ok'` (note: `quiet` pauses too, per the brief),
  radar book stale/one-sided/crossed, toxic spread (`toxicSpreadBps`), toxic one-tick move, kill switch, and walk-forward
  "statistically worse than not quoting" (`autoPauseOnNegativeEdge`).
* **Fills are PAPER fills**, conservative: a quote fills only when the book trades strictly *through* it, on a snapshot newer
  than the quote. Stored in `sentinel_maker_fills` with `simulated=true`; marks in `sentinel_maker_marks`.
  Snapshot is typed `simulated:true, actionable:false`; alerts it emits are `simulated:true` (forced non-actionable).
* **P/L**: FIFO round trips (long & short, fee-aware) → realized P/L; `deltaVsHold` = maker equity − "hold the starting inventory" equity.
* **Walk-forward vs not quoting** (`maker-math.walkForward`): marks are bucketed into windows (default 30 min); the in-progress window is
  never scored; for window *k* a "quote only if the prior windows' one-sided 95% lower bound > 0" policy is evaluated using
  only windows < *k* (out-of-sample), reported as `gatedQuote` vs `alwaysQuote` vs 0 for not quoting. Needs ≥ `walkForwardMinWindows` (6).
  Verdicts: `beatsHold` (lower bound > 0), `worseThanHold` (upper bound < 0), else inconclusive.

Enable (operator-side only; no web write path exists):
```sql
insert into sentinel_settings(key,value) values ('settings','{"maker":{"enabled":true}}')
on conflict (key) do update set
  value = jsonb_set(sentinel_settings.value,'{maker}', coalesce(sentinel_settings.value->'maker','{}'::jsonb) || '{"enabled":true}'::jsonb),
  version = sentinel_settings.version + 1;
```
(Settings are cached 5 s. `updateSettings()` in `settings.ts` does the same deep-merge from code.)
Reset the paper session: `delete from sentinel_maker_fills; delete from sentinel_maker_marks; delete from sentinel_settings where key='maker_session';`

## 3. Limitations (be honest with the user)

* **No live execution**: only `DryRunSigner`. If a live signer is added, maker quotes would be marked `live:true` and are **never paper-filled**;
  real fill reconciliation (from `account_offers`/ledger) and **cancel** (not in the `Signer` contract) are not built → Group A prerequisite.
* Paper edge ≠ profit: no queue position, no latency, no partial fills, fee defaults to 0 bps (XRPL has no maker fee, tx fees ignored).
  DEX mid is CLOB-only (AMM pool not folded in).
* Portfolio: AMM valuation needs `amm_info` to succeed (else the position is flagged unpriced); only the listed stables are priced;
  history is snapshotted every `snapshotEveryS` (900 s); no CSV/tax export.
* Walk-forward needs hours of marks to say anything; the verdict is statistical evidence on simulated data, not a guarantee.
* Web login throttle is in-process memory; `TRUNCATE` bypasses the audit trigger — use a restricted DB role in production.
* Not done from Item 13: keyring/DPAPI, disk/log-stall checks, GlitchFilter in the stand-in watchdog.

## 4. Operating

* Required env: `DATABASE_URL`, `SENTINEL_TOKEN` (8+ chars; PIN for the web view). `SENTINEL_DISABLE=1` skips starting organs.
* Tests: `npx vitest run` (unit + invariants, 49). DB integration: `SENTINEL_INTEGRATION=1 npx vitest run tests/integration.test.ts`
  (writes append-only audit rows to the real DB — run on a scratch DB).
* Invariants (`tests/invariants.test.ts`): `src/app/**` never imports gateway/signers/xrpl/maker; only the gateway calls `Signer.execute`;
  no `console.*` in lib/sentinel; no route name with sign/submit/trade/order/execute/swap; only `session` (login) and `kill` (engage-only) are non-GET;
  portfolio/maker contain no key material; maker only trades via the gateway.
