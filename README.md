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

