# Safe-update checklist

Do these in order. Stop at the first failed step — nothing below is destructive until step 6.

## Before

1. **Check health.** Open the console: *Overall* must be green (or you must understand each warning). Never update a system that is already degraded.
2. **Flat first.** If any automation or armed recipe exists, disarm it. Updates must never race an in-flight trade. (Kill switch: engage it before you begin.)
3. **Take a backup and prove it.**
   ```bash
   node scripts/backup.mjs --label pre-update      # or scripts/backup.sh / scripts/backup.ps1
   node scripts/restore.mjs backups/<that-folder> --dry-run   # verifies every sha256, changes nothing
   ```
   The *Backup* card should now say "last backup 0.0 days ago". Copy the folder **off this machine** too.
4. **Record the current version.** `git rev-parse HEAD` (or note the release number) so you know what to roll back to.
5. **Secrets survive?** `npx tsx scripts/secrets.ts backend` — note the backend. If it is `encrypted-file (keyfile)`, make sure `data/secrets/.keyfile` is saved in your password manager / offline: backups deliberately do **not** include it.

## Update

6. Stop the app, then:
   ```bash
   git pull            # or unpack the new release over the tree
   npm ci
   npx drizzle-kit push     # review the proposed SQL; abort on any DROP / data-loss prompt
   npm run build
   ```
7. Start the app.

## After

8. **Verify**, in this order:
   - `/api/health` returns `{"ok":true}`.
   - Console *Overall* is green after two watchdog ticks (~1 min); *Logging* shows a recent write; *Secrets* shows the same backend as before.
   - The audit trigger is still present: `psql "$DATABASE_URL" -c "\d sentinel_trade_log"` lists `sentinel_trade_log_no_mutate` (the app re-installs it at boot).
   - Records export for one slot still produces a CSV (`Download CSV`).
   - Mainnet stays disarmed until you have watched at least one full radar cycle on testnet/dry-run.
9. Keep the pre-update backup until the new version has run cleanly for a few days (`--keep` pruning will not remove the last N).

## Rolling back

```bash
# stop the app
git checkout <previous commit>; npm ci; npm run build
node scripts/restore.mjs backups/<pre-update folder>      # asks you to type the DB name; takes its own safety backup first
```
`restore.mjs` replaces the DB in one transaction (all-or-nothing), verifies checksums first, and refuses archives with unsafe paths or a keyfile.

## Routine ops

| Task | Command |
|---|---|
| Nightly backup (cron) | `0 3 * * * /path/to/scripts/backup.sh --keep 14` |
| Nightly backup (Windows) | Task Scheduler → `powershell -File scripts\backup.ps1 --keep 14` |
| Set a secret (never as an argument) | `npx tsx scripts/secrets.ts set SENTINEL_TOKEN` |
| Test secret storage on this OS | `npx tsx scripts/secrets.ts selftest` |

Environment: `SENTINEL_DATA_DIR`, `SENTINEL_LOG_DIR`, `SENTINEL_SECRETS_DIR`, `SENTINEL_BACKUP_DIR`, `SENTINEL_PLUGIN_DIR`, `SENTINEL_MASTER_KEY`, `SENTINEL_SECRET_BACKEND=auto|file`, `PG_BIN_DIR`.
Backups need `pg_dump` and `pg_restore` of a major version **>=** the server's.
