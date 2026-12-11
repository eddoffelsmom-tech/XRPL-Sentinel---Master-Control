# Multi-Agent Relay System & Build Guide

This repository coordinates multi-pass AI coding builds across branches, prompt blocks, and checkpoint logs so work stays organized and verifiable across sessions and accounts.

## Repository Layout
- `AGENTS.md` — Core rules for branch isolation, invariants, and session checkpoints.
- `README.md` — System overview, workflow sequence, and quick reference.
- `docs/USER_GUIDE.md` — Practical guide for running passes, attaching accounts, and completing the final build.
- `docs/RELAY_APPENDIX.md` — Chronological log of completed passes, branches, commits, and test results.
- `prompts/` — Step-by-step prompt blocks (`00` through `03`, including the final piece in `prompts/03-final-piece-assembly.md`).
- `scripts/relay-checkpoint.mjs` — Checkpoint script that records pass metadata and updates the guide/appendix.

## Execution Order
1. **Start on a Pass Branch:** Never commit directly to `main` or delete existing branches.
2. **Run Queued Prompt Blocks:** Execute the active block in `prompts/`, culminating in `prompts/03-final-piece-assembly.md` for the final piece.
3. **Verify & Checkpoint:** Run typechecks and tests, update the guide/appendix via `scripts/relay-checkpoint.mjs`, and push the branch to `origin`.
