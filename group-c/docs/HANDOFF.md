# HANDOFF — XRPL Sentinel (Group C pass)

## 0. Read this first: the spine had to be rebuilt
The previous handoff described `src/lib/sentinel/*` (hub, organ, radar, risk, gateway, signers, watchdog, 62 tests) and
`docs/HANDOFF.md`. **None of that existed in the sandbox** — only the bare Next.js + Drizzle template. Group C depends on the
spine (hub/organ/radar samples & predictions/`edgeReport`), so this pass rebuilt the spine parts Group C needs, to the
locked contracts, and then built Items 7/8/9 on top.

| Area | State |
|---|---|
| `Organ` (supervised `every()`, backoff 1s→60s, auto-unsubscribe), `Hub`, `EventBus`, versioned settings, redaction + `logger()` | **rebuilt** (same contracts) |
| Radar (CEX REST fallback + breaker, XRPL top-of-book, predictions, resolution after horizon, Wilson-gated alerts) | **rebuilt, leaner** (no GlitchFilter, no per-source tick-skew handling) |
| Read-only web UI + token/PIN auth + `/api/state` | **rebuilt**; no ntfy retry queue |
| Tables: settings, samples, alerts, predictions, trade_log (+append-only trigger), heartbeats | **recreated** |
| **Item 1 (`risk.ts`, `gateway.ts`, `signers.ts`, `killswitch.ts`) and watchdog (Item 13)** | **NOT present, NOT rebuilt.** Nothing in this repo can sign or trade. Re-implement before Group A |
| Items 7, 8, 9 | **built** (below) |

If you do have the original TS tree elsewhere, drop it over `src/lib/sentinel`; the Group C organs only touch the `Organ`/`HubApi` contracts, the bus topic `prediction`, and hub state key `radar`.

## 1. What was added
**Item 7 — `organs/learner.ts` + `learner-math.ts` + `features.ts`**
- Pure-TS L2 logistic regression; features are direction-adjusted (`absGapBps, dirBtcLeadBps, dirCexMomBps, dirDexMomBps, dexSpreadBps, dirDepthImbalance, volBps, hourSin/Cos`).
- `walkForward()`: strict expanding window. Training rows must have **resolved before the test block's first prediction** (no label leakage; tested).
- Stay-quiet gate = `edgeReport()` on the selected (p ≥ threshold) OOS subset vs `max(raw label rate, market baseline)`. A candidate that fails is stored as `rejected`, the gate closes, and **no probability is surfaced**.
- `model_versions` (params, metrics, parent, status `active|retired|rejected|rolled_back`); `rollback(version?)`; automatic rollback when the active model's live "passed" calls are degraded (Wilson upper < baseline, n ≥ `rollbackMinN`).
- `feature_vectors` (features, **cache ages**, venue metadata: latencies, bid/ask offer counts, depth, source; regime; time bucket; label) and `shadow_decisions` (`passed|quiet|blocked` + reason + later outcome). Simulated rows are stored but excluded from training/stats.
**Item 8 — `organs/briefing.ts` + `briefing-math.ts`**
- RSS/Atom parser (no deps); dedupe by normalized-URL hash **and** normalized-title hash (both unique); `events` table with retrain reminder (keyed to last model), weekly backup reminder, config calendar.
- Relevance re-ranked every 20 s against *current* context: holdings (`sentinel_holdings`, owned by Item 5) > recent alerts (radar → XRP/RLUSD, scanner → its symbol) = recent audit rows > watchlist; hype wording is discounted; topic keywords never create relevance on their own.
- `predictability` = probability (only when gate open **and** latest call passed), n, walk-forward hit rate, Wilson low, baseline, model version, signal age.
- Hub state `briefing`; UI card in `Dashboard.tsx`.
**Item 9 — `organs/scanner.ts` + `scanner-math.ts` + `feeds/xrpl.ts`**
- One candidate per `staggerS` (round-robin). Per candidate: `book_offers` both sides, `amm_info`, `account_info` (domain, global freeze; cached 6 h).
- Score = 0.30 spread + 0.30 depth near mid (two-sided, XRP) + 0.15 AMM (TVL, CLOB↔AMM deviation) + 0.10 recency + 0.15 issuer verification (allowlist + on-ledger domain; frozen ⇒ ×0.1). **No price-change/volume inputs exist** (test asserts extra fields are ignored).
- Flags need 8+ prior observations and 2-tick confirmation: blow-out (≥ max(3×median, median+30 bps)), tightening (≤ 0.5×median, baseline ≥ 10 bps, depth intact). Scanner alerts are never `actionable`.

## 2. Contracts (unchanged) + additions
`Organ`, `HubApi { bus, notify, setState, getState, organs, heartbeat }`, alert topic `alert`, state keys `radar | watchdog | learner | briefing | scanner`.
New bus topics: `prediction` (`PredictionEvent`: features, cache ages, venue, `blockedReason`), `prediction_resolved`.
Tables added: `model_versions, feature_vectors, shadow_decisions, news_items, events, scanner_observations, sentinel_holdings`.

## 3. Verified
`npx vitest run` → 50 tests (learner math/leakage/gate, briefing parse/dedupe/relevance/predictability, scanner scoring/flags/book parsing, spine invariants).
Live (sandbox, real feeds): scanner ranks RLUSD first with CLOB+AMM; briefing ingests CoinDesk/Cointelegraph/Google News; with thresholds temporarily lowered, radar → feature_vectors → shadow_decisions → labels → walk-forward model v1 ran end-to-end and the gate **correctly rejected it** (Wilson low 59% vs baseline 77%). That test data and settings override were deleted.
A real bug found only by live testing: rippled returns `TakerGets/TakerPays` (not `taker_gets`); both spellings are now parsed and tested.

## 4. Known limitations
- The learner will be quiet for a long time by design: at default thresholds (gap ≥ 12 bps) it needs ≥ 80 labelled live predictions before the first fit; the "baseline" is conservative (max of raw hit rate and constant-direction rate), and flat outcomes count as misses.
- `hit` is direction-only and ignores spread/fees: `edge` means *predictive*, not *profitable*.
- DEX mid is CLOB-only (RLUSD liquidity also lives in the AMM). Scanner reads AMM state but the radar does not.
- Web login throttle is in-memory. In open mode (no `SENTINEL_TOKEN`) non-local requests are refused unless `SENTINEL_ALLOW_OPEN_REMOTE=1`; `.env` sets it **only so the sandbox preview is viewable**. Set a token for anything real.
- Backup reminders are calendar-only until Item 10 exists; no one can mark events done (they roll weekly / on new model).
- Settings are read from `sentinel_settings` (latest version, deep-merged); there is deliberately no HTTP write path. A deleted override persists in memory until restart.
- News relevance is keyword-based (no NLP); Google News titles carry a " - Publisher" suffix so cross-publisher title dedupe is weaker for that feed.
- `TRUNCATE` is not blocked by the audit trigger; use a restricted DB role.

## 5. Next
Group A (Execution) is blocked on rebuilding Item 1 (risk/gateway/signers). Then B (Portfolio → writes `sentinel_holdings`, which the briefing already reads), then D (Ops: backup, keyring, watchdog).
