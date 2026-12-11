# XRPL-Sentinel---Master-Control
Organ Loading Platform: Full Control Master Hub. DEX, AAM, trading and more
# MASTER MERGE & VERIFICATION BRIEF — XRPL SENTINEL (ALL GROUPS A + B + C + D)

You are merging four completed feature branches (`group-a` execution, `group-b` portfolio/maker, `group-c` intelligence/briefing/scanner, `group-d` ops/secrets/backup) onto the `base` (`xrpl-sentinel-spine`) Next.js 16 + Postgres/Drizzle codebase.

## Non-Negotiable Rules
1. **Preserve the Base Spine & Invariants:** `base/` is the authoritative architecture. `tests/invariants.test.ts` and `tests/redact.test.ts` MUST pass with zero exceptions:
   - `src/app/**` NEVER imports `gateway`, `signers`, or `xrpl`.
   - Only `ExecutionGateway` (`gateway.ts`) ever calls `Signer.execute`.
   - No `console.*` inside `src/lib/sentinel/**` (always use the redacting logger).
   - No API route name containing `sign`, `submit`, `trade`, `order`, `execute`, or `swap`.
2. **Case-Sensitive File Paths (Windows + Linux):** Keep `src/app/dashboard.tsx` lowercase (do NOT create a duplicate `Dashboard.tsx` from `group-c`). Normalize event-bus imports to one canonical file (`eventbus.ts`).
3. **Structured Merges Only on Shared Files:**
   - `package.json`: Union all dependencies (`xrpl`, secret-store packages, etc.) without downgrading Next/React/Drizzle/Vitest.
   - `src/db/schema.ts`: Keep all 6 base tables and add all tables from `group-b` (`sentinel_accounts`, snapshots) and `group-c` (`model_versions`, `feature_vectors`, `shadow_decisions`, `news_items`, `events`) cleanly.
   - `src/lib/sentinel/bootstrap.ts` & `src/instrumentation.ts`: Register every organ once (`watchdog`, `notifier`, `radar`, `portfolio`, `scanner`, `learner`, `briefing`, `autotrade`, `recipes`, `maker`).
   - `src/lib/sentinel/signers/hot-wallet.ts`: Wire `group-d`'s `src/lib/sentinel/secrets/index.ts` (OS keyring / AES-GCM fallback) for loading hot-wallet secrets.
   - `src/lib/sentinel/organs/watchdog.ts`: Combine `base` watchdog health/glitch checks with `group-d` disk, log-stall, and backup-reminder checks.
   - `src/app/api/state/route.ts` & `src/app/dashboard.tsx`: Expose read-only snapshots for all organs (`radar`, `watchdog`, `autotrade`/`recipes`, `portfolio`, `maker`, `learner`, `briefing`, `scanner`) and render clean read-only dashboard panels.
4. **Verify Before Finishing:**
   - Run `npx tsc --noEmit` and fix any type mismatches across merged modules.
   - Run `npx vitest run` and confirm ALL base and group tests pass.
   - Generate an updated `docs/HANDOFF.md` reflecting the unified master build.

# XRPL SENTINEL — MASTER RELAY & MULTI-AGENT ORCHESTRATION PROTOCOL

You are operating inside a **multi-model, multi-account relay repository** (`XRPL-Sentinel---Master-Control`). Different AI models and accounts work sequentially and in parallel on this codebase. Your #1 directive is **zero drift, zero destructive edits, and 100% verifiable handoff state**.

---

## 1. Mandatory Startup & Branch Isolation Rules (Non-Negotiable)
1. **NEVER commit directly to `main` or overwrite another pass's branch.**
   - Immediately upon starting, inspect `git status`, `git branch -a`, `docs/RELAY_APPENDIX.md`, and `state/relay.json`.
   - Create and checkout a brand-new branch off the latest verified branch (or `main` if starting fresh):
     `git checkout -b pass/<YYYYMMDD-HHMM>-<agent-tag>-<short-task>`
   - **NEVER delete branches, run `git reset --hard`, or `git push --force`.** The repository owner handles all pruning and merges.
2. **Read the Live Appendix First:**
   - Before writing code, read `docs/RELAY_APPENDIX.md` and `state/relay.json` from top to bottom so you inherit the exact current branch, passing test count, locked schemas, and next queued task without duplicating or undoing prior work.
3. **Desktop Workspace & Multi-Account Portability:**
   - All prompt blocks, checklists, and handoff logs live **inside this repository** (`prompts/`, `docs/RELAY_APPENDIX.md`, `state/relay.json`) so any account attached to GitHub or the local Desktop workspace (`Desktop/XRPL-Sentinel-Workspace`) has identical context with zero external dependencies.

---

## 2. XRPL Sentinel Locked Architecture & Invariants
The repository contains the verified base spine (`base/`) and four parallel feature builds (`group-a/` execution, `group-b/` portfolio & maker, `group-c/` intelligence & scanner, `group-d/` ops, secrets & backup).

When assembling or extending the unified build at the repo root (or inside `merged/`), **all invariants in `tests/invariants.test.ts` and `tests/redact.test.ts` MUST stay green**:
- **Strict Layer Isolation:** `src/app/**` NEVER imports `gateway`, `signers`, or `xrpl`.
- **Single Execution Chokepoint:** Only `ExecutionGateway` (`src/lib/sentinel/gateway.ts`) ever calls `Signer.execute`.
- **Redacted Logging Only:** No `console.*` inside `src/lib/sentinel/**`—always use the redacting logger.
- **Read-Only Web Surface:** No API route name containing `sign`, `submit`, `trade`, `order`, `execute`, or `swap`.
- **Cross-Platform Path Hygiene:** Keep `src/app/dashboard.tsx` lowercase (do not create duplicate `Dashboard.tsx`), normalize event bus imports (`eventbus.ts`), and use `path.join` / `pathlib` everywhere.
- **Secret Hygiene:** Hot-wallet seeds load via `src/lib/sentinel/secrets/index.ts` (OS keyring / AES-GCM fallback) or env at construction—never written to `sentinel_settings`, logs, or backups.

---

## 3. Modular Build Orchestrator Workflow (Mandatory Every Pass)
Follow this 4-step loop on every session:
1. **Audit & Claim:** Read `docs/RELAY_APPENDIX.md` + `state/relay.json`, cut your `pass/...` branch, and state which block from `prompts/` you are executing.
2. **Implement / Merge Cleanly:**
   - Keep `base/` spine intact; drop in additive modules (`signers/hot-wallet.ts`, `ladder.ts`, `organs/*`, `secrets/*`, `scripts/*`, `tests/*`); perform structured unions on shared files (`package.json`, `src/db/schema.ts`, `bootstrap.ts`, `instrumentation.ts`, `watchdog.ts`, `api/state/route.ts`, `dashboard.tsx`).
3. **Verify Before Checkpointing:**
   - Run `npx tsc --noEmit` (zero type errors).
   - Run `npx vitest run` (all base + merged tests passing).
4. **Update the Live Appendix & Push Branch:**
   - Run `node scripts/relay-checkpoint.mjs "<agent-tag>" "<summary of what was done>" "<exact next block/step>"` to record your commit SHA, branch, test results, and next step into both `state/relay.json` and `docs/RELAY_APPENDIX.md`.
   - Commit and push **only your branch**: `git push -u origin HEAD`.

---

## 4. Required Closing Output
End every session by outputting:
1. **Branch & Commit SHA** pushed to GitHub.
2. **Verification Results** (`tsc` status + exact `vitest` pass/fail count).
3. **Updated Live Appendix Entry** (confirming `docs/RELAY_APPENDIX.md` and `state/relay.json` were updated in code).
4. **Next-Account Handoff Block** (ready to run by the next model/account).
