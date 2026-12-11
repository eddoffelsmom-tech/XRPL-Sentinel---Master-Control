#!/usr/bin/env node
// XRPL Sentinel restore. DESTRUCTIVE for the database: replaces its contents with the backup.
// Usage: node scripts/restore.mjs <backup-dir> [--yes] [--dry-run] [--no-db] [--no-files] [--no-safety-backup] [--allow-absolute]
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { createBackup, dbConn, DUMP_NAME, loadDotEnv, parseArgs, readManifest, run, verifyBackup, dirs } from "./lib/common.mjs";

const HELP = `Usage: node scripts/restore.mjs <backup-dir> [options]
  --dry-run            verify checksums and print the plan; change nothing
  --yes                skip the typed confirmation (required when not on a terminal)
  --no-db              restore files only
  --no-files           restore the database only
  --no-safety-backup   do NOT snapshot the current state first (not recommended)
  --allow-absolute     allow restoring files that live outside the project folder
STOP THE APP FIRST. The database is restored in a single transaction (all or nothing).`;

try {
  const a = parseArgs(process.argv.slice(2), { bool: ["yes", "dry-run", "no-db", "no-files", "no-safety-backup", "allow-absolute", "help"] });
  if (a.help || a._.length !== 1) {
    console.log(HELP);
    process.exit(a.help ? 0 : 2);
  }
  loadDotEnv();
  const dir = path.resolve(a._[0]);
  const manifest = readManifest(dir);
  const conn = dbConn();

  console.log(`Backup:   ${dir}`);
  console.log(`Created:  ${manifest.createdAt}`);
  console.log(`Source DB: ${manifest.database.host}   Target DB: ${conn.label}`);

  const problems = await verifyBackup(dir, manifest, { allowAbsolute: !!a["allow-absolute"] });
  if (problems.length) {
    console.error("✗ backup failed verification:\n  - " + problems.join("\n  - "));
    process.exit(1);
  }
  console.log(`✓ ${manifest.files.length} file(s) verified (sha256)`);

  const dump = path.join(dir, manifest.database.dump || DUMP_NAME);
  const fileEntries = manifest.files.filter((f) => f.target !== undefined);
  if (!a["no-db"]) await run("pg_restore", ["--list", dump], { env: conn.env, capture: true });

  console.log(`\nPlan:\n  ${a["no-db"] ? "- skip database" : `- REPLACE database '${conn.name}' (single transaction)`}`);
  console.log(`  ${a["no-files"] ? "- skip files" : `- restore ${fileEntries.length} file(s)`}`);
  console.log(`  ${a["no-safety-backup"] ? "- NO safety backup" : "- take a safety backup of the current state first"}`);
  if (a["dry-run"]) {
    console.log("\n(dry run — nothing changed)");
    process.exit(0);
  }

  if (!a.yes) {
    if (!process.stdin.isTTY) {
      console.error("✗ not a terminal: pass --yes to confirm non-interactively");
      process.exit(2);
    }
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const ans = await rl.question(`\nType the database name (${conn.name}) to confirm: `);
    rl.close();
    if (ans.trim() !== conn.name) {
      console.error("✗ confirmation did not match; aborting");
      process.exit(2);
    }
  }

  if (!a["no-safety-backup"]) {
    console.log("\nTaking safety backup of the current state…");
    try {
      await createBackup({ label: "pre-restore", keep: 0 });
    } catch (e) {
      console.error(`✗ safety backup failed (${e.message}). Aborting; use --no-safety-backup to override.`);
      process.exit(1);
    }
  }

  if (!a["no-db"]) {
    console.log("\nRestoring database…");
    await run("pg_restore", ["--clean", "--if-exists", "--no-owner", "--no-privileges", "--single-transaction", "--dbname", conn.name, dump], { env: conn.env });
    console.log("✓ database restored");
  }

  if (!a["no-files"]) {
    for (const f of fileEntries) {
      const dest = path.resolve(f.target);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const tmp = `${dest}.restore-${process.pid}`;
      fs.copyFileSync(path.join(dir, f.path), tmp);
      fs.renameSync(tmp, dest);
    }
    console.log(`✓ ${fileEntries.length} file(s) restored`);
    const keyfile = path.join(dirs().secrets, ".keyfile");
    if (fileEntries.some((f) => f.target.endsWith("secrets.enc.json")) && !process.env.SENTINEL_MASTER_KEY && !fs.existsSync(keyfile)) {
      console.log("! secrets.enc.json was restored but no .keyfile / SENTINEL_MASTER_KEY is present: re-enter secrets with `npx tsx scripts/secrets.ts set NAME`.");
    }
  }
  console.log("\nDone. Start the app again and check the Watchdog card.");
} catch (e) {
  console.error(`✗ restore failed: ${e instanceof Error ? e.message : e}`);
  process.exit(1);
}
