# User Guide — Multi-Agent Build & Final Piece Completion

Use this guide when running a build pass or handing off the final piece to a coding model.

## Before You Start
1. Open your repository folder in your terminal or coding agent workspace.
2. Check `git status` and `git branch -a`, and create a new `pass/...` branch before editing files.
3. Never commit directly to `main`, reset hard over prior work, or delete branches unless doing manual cleanup yourself.

## Completing the Final Piece (`prompts/03-final-piece-assembly.md`)
1. Give your coding agent `AGENTS.md`, `docs/USER_GUIDE.md`, and `prompts/03-final-piece-assembly.md`.
2. Have the agent integrate the final piece into the build, wire up all connections, and keep core invariants intact.
3. Run typechecking and the test suite until all checks pass.
4. Run `node scripts/relay-checkpoint.mjs` (when available) so `docs/USER_GUIDE.md` and `docs/RELAY_APPENDIX.md` record the final pass, commit, and test results.
5. Push the `pass/...` branch to GitHub and open a Pull Request or merge when ready.
