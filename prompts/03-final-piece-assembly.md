# BLOCK 03 — FINAL PIECE ASSEMBLY & FULL SYSTEM COMPLETION

This block covers the final piece required to complete the system end-to-end.

1. **Branch Isolation:** Confirm you are on a dedicated `pass/...` branch (never commit directly to `main` or delete branches).
2. **Ingest the Final Piece:** Inspect the newly added files/notes/zips for this final piece and integrate them cleanly into the active build tree alongside earlier merged modules.
3. **Wire & Reconcile:** Connect any new routes, handlers, scripts, configuration, or state/UI surfaces without breaking existing invariants or duplicating/conflicting file names.
4. **Verify:** Run typechecking (`npx tsc --noEmit` or project equivalent) and the full test suite (`npx vitest run` or project equivalent). Resolve all errors until green.
5. **Checkpoint & Push:**
   - Run `node scripts/relay-checkpoint.mjs "<agent-tag>" "Completed final piece integration and verified system" "Final build ready for owner review/PR into main" "<test summary>"` (if `scripts/relay-checkpoint.mjs` is present).
   - Stage, commit, and push your branch: `git push -u origin HEAD`.
