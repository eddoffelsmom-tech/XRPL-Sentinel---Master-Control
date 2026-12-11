# BLOCK 01 — MASTER MERGE & VERIFICATION (GROUPS A + B + C + D -> BASE SPINE)

1. Confirm you are on a dedicated `pass/...` branch (NEVER `main`).
2. Merge `group-a` (Execution/Ladders/Recipes), `group-b` (Portfolio/Maker), `group-c` (Learner/Briefing/Scanner), and `group-d` (Ops/Secrets/Backup/CSV) onto `base` (`xrpl-sentinel-spine`) into a unified root project (or `merged/`).
3. Enforce all invariants in `tests/invariants.test.ts` and `tests/redact.test.ts`:
   - `src/app/**` never imports `gateway`, `signers`, or `xrpl`.
   - Only `ExecutionGateway` calls `Signer.execute`.
   - No `console.*` inside `src/lib/sentinel/**`.
   - Keep `src/app/dashboard.tsx` lowercase; normalize event bus to `eventbus.ts`.
   - Wire `src/lib/sentinel/secrets/index.ts` into `HotWalletSigner`.
4. Run `npx tsc --noEmit` and `npx vitest run`.
5. Run `node scripts/relay-checkpoint.mjs "<your-agent-name>" "Merged groups A-D onto base spine" "Block 02: End-to-end Windows .bat verification & smoke test" "<vitest pass count>"` and push your branch (`git push -u origin HEAD`).
